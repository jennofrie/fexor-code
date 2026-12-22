#!/usr/bin/env python3
"""Anthropic Messages proxy that repairs leaked DSML tool calls for Fexor Code.

Problem observed:
  The Refuseless gateway occasionally returns a model tool call as a *text*
  block containing DeepSeek DSML markup, e.g.:

      Schema applied. Verifying the PHP app actually boots against the DB.

      <Bash">
      <｜DSML｜ parameter name="command" string="true">timeout 40 ssh ...</｜DSML｜ parameter>
      <｜DSML｜ parameter name="description" string="true">Lint config</｜DSML｜ parameter>
      </｜DSML｜ invoke>
      </｜DSML｜ calls>

  stop_reason is "end_turn", so Claude Code/Fexor has no tool_use block to
  execute. It prints the markup as prose and the agent loops.

This proxy sits between Fexor and api.refuseless.com. It converts DSML text
into proper Anthropic tool_use blocks and fixes stop_reason. Streaming requests
forward native blocks incrementally, buffer text for DSML repair, and retain
request deduplication. Non-streaming requests return a repaired JSON message.
It binds to 127.0.0.1 only. It never logs bodies or credentials.

Usage:
  python3 refuseless-anthropic-proxy.py --port 8788 \
      --upstream https://api.refuseless.com \
      --key-file ~/.config/fexor-code/refuseless_api_key \
      --log ~/.fexor-code-refuseless/dsml-proxy.log
  python3 refuseless-anthropic-proxy.py --selftest /tmp/dsml_cases.json
"""

from __future__ import annotations

import argparse
import hashlib
import html
import http.client
import json
import os
import re
import socket
import ssl
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import HTTPHandler, HTTPSHandler, Request, build_opener

BAR = r"[｜|]"  # U+FF5C fullwidth bar or ASCII pipe
MARKER = rf"</?{BAR}DSML{BAR}"
TAG = re.compile(MARKER + r"[^<>]*(?:>|(?=<|\Z))", re.I)
PARAM = re.compile(rf'<{BAR}DSML{BAR}\s*parameter\s+name="([^"<>]+)"'
                   r'(?:\s+string="(true|false)")?\s*>', re.I)
INVOKE = re.compile(rf'<{BAR}DSML{BAR}\s*invoke\s+name="([^"<>]+)"\s*>', re.I)
LEGACY = re.compile(r'^[ \t]*<([A-Za-z_][\w.\-]*)"\s*>[ \t]*$', re.M)
CLOSE_PARAM = re.compile(rf"</{BAR}DSML{BAR}\s*parameter\s*>", re.I)
CLOSE_INVOKE = re.compile(rf"</{BAR}DSML{BAR}\s*invoke\s*>", re.I)
ENVELOPE = re.compile(rf"<(/?){BAR}DSML{BAR}\s*(calls|tool_calls)\s*>", re.I)
SPACE = re.compile(r"\s*")
# Consume literal examples before looking for protocol tokens inside them.
TOKEN = re.compile(
    rf'(?P<literal>^(?:[ \t]*>[^\n]*$)|(?P<fence>```|~~~).*?(?:(?P=fence)|\Z)|(?P<ticks>``?).*?(?P=ticks)'
    rf'|["“‘\']\s*{MARKER}.*?>\s*["”’\']|\\{MARKER}[^<>]*>)'
    rf'|(?P<legacy>{LEGACY.pattern})|{TAG.pattern}', re.I | re.M | re.S,
)

NUDGE = (
    "Tool protocol (mandatory): when you call a tool, emit a native tool_use "
    "block through the API. Never write DSML/XML tool-call markup such as "
    "<|DSML|> or a bare <Bash\"> line in the text response. If a tool is "
    "needed, call it; do not describe the call."
)


def log_line(log_path: str | None, message: str) -> None:
    line = f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {message}"
    print(line, file=sys.stderr, flush=True)
    if log_path:
        try:
            with open(log_path, "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
        except OSError:
            pass


class ToolCatalog(set):
    def __init__(self, tools):
        self.required = {}
        for tool in tools:
            if not isinstance(tool, dict) or not isinstance(tool.get("name"), str):
                continue
            schema = tool.get("input_schema")
            required = schema.get("required") if isinstance(schema, dict) else None
            self.required[tool["name"]] = set(required or ())
        super().__init__(self.required)


_COUNTS_LOCK = threading.Lock()
_COUNTS = {"incomplete_runs": 0, "repaired_calls": 0}


class Repair:
    """One upstream response. Never retain request data in the counters."""
    def __init__(self):
        self.incomplete = False

    def reject(self):
        self.incomplete = True
        with _COUNTS_LOCK:
            _COUNTS["incomplete_runs"] += 1

    def converted(self):
        with _COUNTS_LOCK:
            _COUNTS["repaired_calls"] += 1


def _resolve_name(name, tools):
    if tools is None or name in tools:
        return name
    matches = [t for t in tools if t.lower() == name.lower()]
    if len(matches) == 1:
        return matches[0]
    if name.lower() == "task" and "Agent" in tools:
        return "Agent"
    return None


def _invocation(text, opening, tools):
    """Only consume contiguous, closed parameters of an explicit invocation."""
    name = _resolve_name(opening[1], tools)
    args = {}
    pos = SPACE.match(text, opening.end()).end()
    while (param := PARAM.match(text, pos)):
        end = TAG.search(text, param.end())
        if not end or not CLOSE_PARAM.fullmatch(end[0]) or param[1] in args:
            return None
        raw = html.unescape(text[param.end():end.start()])
        flag = (param[2] or "").lower()
        if flag != "true":
            try:
                raw = json.loads(raw)
                json.dumps(raw, allow_nan=False)
            except ValueError:
                if flag == "false" or not isinstance(raw, str):
                    return None
        args[param[1]] = raw
        pos = SPACE.match(text, end.end()).end()
    closing = CLOSE_INVOKE.match(text, pos)
    if not name or not closing or (opening.re is LEGACY and not args):
        return None
    if isinstance(tools, ToolCatalog) and not tools.required[name].issubset(args):
        return None
    return closing.end(), dict(type="tool_use", id="toolu_" + uuid.uuid4().hex,
                               name=name, input=args)


def parse_dsml(text, tool_names=None, log_path=None, *, repair=None):
    if "dsml" not in text.lower() and not LEGACY.search(text):
        return text, []
    repair = repair or Repair()
    parts, calls, enclosed = [], [], []
    pos = 0
    invalid = False
    wrapper = None
    while (token := TOKEN.search(text, pos)):
        if parts and parts[-1].endswith(" ") and text.startswith(" ", pos):
            pos += 1
        if pos < token.start():
            parts.append(text[pos:token.start()])
        pos = token.end()
        if token["literal"]:
            parts.append(token[0])
            continue
        envelope = ENVELOPE.fullmatch(token[0])
        if envelope:
            if envelope[1]:
                if wrapper == envelope[2].lower() and enclosed:
                    calls.extend(enclosed)
                else:
                    invalid = True
                wrapper = None
            else:
                invalid |= wrapper is not None
                wrapper = envelope[2].lower()
            enclosed.clear()
            continue
        opening = INVOKE.match(text, token.start()) or LEGACY.match(text, token.start())
        if opening:
            parsed = _invocation(text, opening, tool_names)
            if parsed:
                pos, call = parsed
                (enclosed if wrapper else calls).append(call)
                continue
        invalid = True
        # Never guess a tool from an orphan parameter or echo its argument.
        if PARAM.fullmatch(token[0]):
            following = TAG.search(text, pos)
            pos = following.start() if following else len(text)
    if invalid or wrapper:
        repair.reject()
    elif not calls:
        return text, []
    if parts and parts[-1].endswith(" ") and text.startswith(" ", pos):
        pos += 1
    parts.append(text[pos:])
    return re.sub(r'\n{3,}', '\n\n', "".join(parts)).strip(), calls


def _text_runs(blocks):
    """Only join adjacent plain text. Never cross tool, thinking or metadata boundaries."""
    pending = []

    def flush():
        if pending:
            text = "".join(b["text"] for b in pending)
            if "dsml" in text.lower() or LEGACY.search(text):
                yield {"type": "text", "text": text}
            else:
                yield from pending
            pending.clear()

    for block in blocks:
        if block.get("type") == "text" and set(block) == {"type", "text"}:
            pending.append(block)
        else:
            yield from flush()
            yield block
    yield from flush()


INCOMPLETE_NOTICE = "[Fexor] Incomplete tool markup discarded. No tool was recovered."


def _reason(reason, emitted_tool, repair):
    if emitted_tool and reason in (None, "end_turn"):
        return "tool_use"
    if repair.incomplete and not emitted_tool and reason == "tool_use":
        return "end_turn"
    return reason


def process_message(msg, tool_names, log_path, *, repair=None):
    repair = repair or Repair()
    content = msg["content"]
    seen = {_tool_signature(b, "") for b in content if b.get("type") == "tool_use"}
    result = []
    for block in _text_runs(content):
        if block["type"] != "text":
            result.append(block)
            continue
        cleaned, calls = parse_dsml(block["text"], tool_names, repair=repair)
        if cleaned or cleaned == block["text"]:
            result.append({**block, "text": cleaned})
        for call in calls:
            signature = _tool_signature(call, "")
            if signature not in seen:
                seen.add(signature)
                result.append(call)
                repair.converted()
    if repair.incomplete and not seen and not any(b.get("text", "").strip() for b in result):
        result.append({"type": "text", "text": INCOMPLETE_NOTICE})
    reason = _reason(msg.get("stop_reason"), bool(seen), repair)
    if reason != msg.get("stop_reason"):
        msg = {**msg, "stop_reason": reason}
    return {**msg, "content": result}

def _sse(event: str, data: dict[str, Any]) -> bytes:
    return (
        f"event: {event}\n"
        f"data: {json.dumps(data, ensure_ascii=False)}\n\n"
    ).encode("utf-8")


def message_to_sse(msg: dict[str, Any]) -> bytes:
    """Convert a complete Anthropic message object into a standard SSE stream."""
    out = bytearray()
    msg_id = msg.get("id") or ("msg_" + uuid.uuid4().hex)
    model = msg.get("model") or "unknown"
    usage = msg.get("usage") or {}
    start_msg = {
        "id": msg_id,
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [],
        "stop_reason": None,
        "stop_sequence": None,
        "usage": {
            "input_tokens": usage.get("input_tokens", 0),
            "output_tokens": 0,
            "cache_read_input_tokens": usage.get("cache_read_input_tokens") or 0,
            "cache_creation_input_tokens": usage.get("cache_creation_input_tokens") or 0,
        },
    }
    out += _sse("message_start", {"type": "message_start", "message": start_msg})

    blocks = [b for b in (msg.get("content") or []) if isinstance(b, dict)]
    # Empty text blocks are rejected when the harness echoes them back next turn.
    non_empty = [b for b in blocks if not (b.get("type") == "text" and not b.get("text"))]
    if non_empty:
        blocks = non_empty

    for index, block in enumerate(blocks):
        btype = block.get("type")
        if btype == "thinking":
            out += _sse(
                "content_block_start",
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {"type": "thinking", "thinking": ""},
                },
            )
            thinking = block.get("thinking", "")
            if thinking:
                out += _sse(
                    "content_block_delta",
                    {
                        "type": "content_block_delta",
                        "index": index,
                        "delta": {"type": "thinking_delta", "thinking": thinking},
                    },
                )
            signature = block.get("signature") or ""
            if signature:
                out += _sse(
                    "content_block_delta",
                    {
                        "type": "content_block_delta",
                        "index": index,
                        "delta": {
                            "type": "signature_delta",
                            "signature": signature,
                        },
                    },
                )
            out += _sse(
                "content_block_stop", {"type": "content_block_stop", "index": index}
            )
        elif btype == "tool_use":
            out += _sse(
                "content_block_start",
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {
                        "type": "tool_use",
                        "id": block.get("id"),
                        "name": block.get("name"),
                        "input": {},
                    },
                },
            )
            out += _sse(
                "content_block_delta",
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {
                        "type": "input_json_delta",
                        "partial_json": json.dumps(
                            block.get("input") or {}, ensure_ascii=False
                        ),
                    },
                },
            )
            out += _sse(
                "content_block_stop", {"type": "content_block_stop", "index": index}
            )
        elif btype != "text":  # redacted_thinking etc.: whole block in the start event
            out += _sse(
                "content_block_start",
                {"type": "content_block_start", "index": index, "content_block": block},
            )
            out += _sse(
                "content_block_stop", {"type": "content_block_stop", "index": index}
            )
        else:
            out += _sse(
                "content_block_start",
                {
                    "type": "content_block_start",
                    "index": index,
                    "content_block": {"type": "text", "text": ""},
                },
            )
            text = block.get("text", "") if isinstance(block, dict) else ""
            if text:
                out += _sse(
                    "content_block_delta",
                    {
                        "type": "content_block_delta",
                        "index": index,
                        "delta": {"type": "text_delta", "text": text},
                    },
                )
            out += _sse(
                "content_block_stop", {"type": "content_block_stop", "index": index}
            )

    out += _sse(
        "message_delta",
        {
            "type": "message_delta",
            "delta": {
                "stop_reason": msg.get("stop_reason") or "end_turn",
                "stop_sequence": None,
            },
            "usage": {
                "input_tokens": usage.get("input_tokens", 0),
                "output_tokens": usage.get("output_tokens", 0),
                "cache_read_input_tokens": usage.get("cache_read_input_tokens") or 0,
                "cache_creation_input_tokens": usage.get("cache_creation_input_tokens") or 0,
            },
        },
    )
    out += _sse("message_stop", {"type": "message_stop"})
    return bytes(out)


def _event_with_index(data: dict[str, Any], index: int) -> dict[str, Any]:
    return {**data, "index": index}


def _block_to_sse(block: dict[str, Any], index: int) -> bytes:
    out = bytearray()
    btype = block.get("type")
    if btype == "text":
        out += _sse(
            "content_block_start",
            {
                "type": "content_block_start",
                "index": index,
                "content_block": {**block, "text": ""},
            },
        )
        text = block.get("text", "")
        if text:
            out += _sse(
                "content_block_delta",
                {
                    "type": "content_block_delta",
                    "index": index,
                    "delta": {"type": "text_delta", "text": text},
                },
            )
    elif btype == "tool_use":
        out += _sse(
            "content_block_start",
            {
                "type": "content_block_start",
                "index": index,
                "content_block": {**block, "input": {}},
            },
        )
        out += _sse(
            "content_block_delta",
            {
                "type": "content_block_delta",
                "index": index,
                "delta": {
                    "type": "input_json_delta",
                    "partial_json": json.dumps(
                        block.get("input") or {}, ensure_ascii=False
                    ),
                },
            },
        )
    else:
        out += _sse(
            "content_block_start",
            {
                "type": "content_block_start",
                "index": index,
                "content_block": block,
            },
        )
    out += _sse("content_block_stop", {"type": "content_block_stop", "index": index})
    return bytes(out)


def _tool_signature(block: dict[str, Any], partial_json: str) -> tuple[str, str] | None:
    try:
        tool_input = json.loads(partial_json) if partial_json else block.get("input") or {}
        return block.get("name", ""), json.dumps(tool_input, sort_keys=True)
    except (TypeError, json.JSONDecodeError):
        return None


def _parse_sse_lines(lines: Any) -> Any:
    event = "message"
    data_lines: list[str] = []

    def finish() -> dict[str, Any] | None:
        if not data_lines:
            return None
        try:
            return {"event": event, "data": json.loads("\n".join(data_lines))}
        except json.JSONDecodeError as exc:
            raise ValueError("invalid SSE JSON") from exc

    for raw in lines:
        line = raw.decode("utf-8").rstrip("\r\n") if isinstance(raw, bytes) else raw.rstrip("\r\n")
        if line == "":
            parsed = finish()
            if parsed is not None:
                yield parsed
            event = "message"
            data_lines = []
        elif line.startswith(":"):
            continue
        elif line.startswith("event:"):
            event = line[6:].strip()
        elif line.startswith("data:"):
            data_lines.append(line[5:].lstrip())
    parsed = finish()
    if parsed is not None:
        yield parsed


class EarlyStreamEnd(ValueError):
    """Valid message_start followed by EOF, without any content or delta."""


def transform_anthropic_stream(lines: Any, tool_names: set[str], *, require_complete: bool = False, repair=None) -> Any:
    """Forward native blocks incrementally and repair buffered DSML text blocks."""
    next_index = 0
    states: dict[int, dict[str, Any]] = {}
    native_signatures: set[tuple[str, str]] = set()
    dsml_signatures: set[tuple[str, str]] = set()
    emitted_tool = False
    started = False
    changed = False
    terminal_delta = False
    seen_indices: set[int] = set()

    repair = repair or Repair()
    pending = []
    has_text = False

    def flush_text():
        nonlocal next_index, emitted_tool, has_text
        for block in _text_runs(pending):
            cleaned, calls = parse_dsml(block["text"], tool_names, repair=repair)
            if cleaned:
                has_text |= bool(cleaned.strip())
                yield _block_to_sse({**block, "text": cleaned}, next_index)
                next_index += 1
            for call in calls:
                signature = _tool_signature(call, "")
                if signature in native_signatures or signature in dsml_signatures:
                    continue
                dsml_signatures.add(signature)
                emitted_tool = True
                repair.converted()
                yield _block_to_sse(call, next_index)
                next_index += 1
        pending.clear()

    for item in _parse_sse_lines(lines):
        event = item["event"]
        data = item["data"]
        if not isinstance(data, dict):
            raise ValueError("invalid SSE envelope")
        if event == "message":
            event = data.get("type", event)
        if event == "error" or "error" in data:
            raise ValueError("upstream stream error")
        if event not in ("ping", "message_start"):
            changed = True
        if event == "message_start":
            if started or not isinstance(data.get("message"), dict):
                raise ValueError("invalid message start")
            started = True
            if data["message"].get("content") or data["message"].get("stop_reason"):
                changed = True
        elif require_complete and not started and event != "ping":
            raise ValueError("missing message start")
        if event in ("message_delta", "message_stop"):
            yield from flush_text()
            if repair.incomplete and not has_text and not emitted_tool:
                yield _block_to_sse({"type": "text", "text": INCOMPLETE_NOTICE}, next_index)
                has_text = True
                next_index += 1
        if event == "message_delta" and (data.get("delta") or {}).get("stop_reason"):
            terminal_delta = True
        if event == "message_stop":
            if require_complete and not terminal_delta:
                raise ValueError("incomplete stream without a final stop reason")
            if states:
                raise ValueError("unclosed content block")
            yield _sse(event, data)
            return
        index = data.get("index")
        if event.startswith("content_block_") and (type(index) is not int or index < 0):
            raise ValueError("invalid block index")
        if event == "content_block_start":
            if index in seen_indices:
                raise ValueError("duplicate block index")
            seen_indices.add(index)
            block = data.get("content_block") or {}
            btype = block.get("type")
            if btype == "text":
                states[index] = {"kind": "text", "block": block, "text": block.get("text", "")}
                continue
            yield from flush_text()
            if btype == "tool_use" and dsml_signatures:
                states[index] = {
                    "kind": "buffered_tool",
                    "block": block,
                    "partial_json": "",
                }
                continue
            if btype == "tool_use":
                emitted_tool = True
            downstream = next_index
            next_index += 1
            states[index] = {
                "kind": "tool" if btype == "tool_use" else "direct",
                "index": downstream,
                "block": block,
                "partial_json": "",
            }
            yield _sse(
                event,
                _event_with_index(data, downstream),
            )
            continue

        state = states.get(index) if isinstance(index, int) else None
        if event in ("content_block_delta", "content_block_stop") and state is None:
            raise ValueError("block not open")
        if event == "content_block_delta" and state is not None:
            delta = data.get("delta") or {}
            if state["kind"] == "text":
                if delta.get("type") == "text_delta":
                    state["text"] += delta.get("text", "")
                continue
            if state["kind"] in {"tool", "buffered_tool"} and delta.get("type") == "input_json_delta":
                state["partial_json"] += delta.get("partial_json", "")
            if state["kind"] == "buffered_tool":
                continue
            yield _sse(event, _event_with_index(data, state["index"]))
            continue

        if event == "content_block_stop" and state is not None:
            del states[index]
            if state["kind"] in {"tool", "buffered_tool"}:
                partial = state["partial_json"]
                tool_input = json.loads(partial) if partial else state["block"].get("input", {})
                if not isinstance(tool_input, dict):
                    raise ValueError("invalid native tool input")
            if state["kind"] == "text":
                pending.append({**state["block"], "text": state["text"]})
                continue
            if state["kind"] == "tool":
                signature = _tool_signature(state["block"], state["partial_json"])
                if signature is not None:
                    native_signatures.add(signature)
                yield _sse(event, _event_with_index(data, state["index"]))
                continue
            if state["kind"] == "buffered_tool":
                signature = _tool_signature(state["block"], state["partial_json"])
                if signature is not None and signature in dsml_signatures:
                    continue
                emitted_tool = True
                block = {**state["block"], "input": tool_input}
                yield _block_to_sse(block, next_index)
                next_index += 1
                if signature is not None:
                    native_signatures.add(signature)
                continue
            yield _sse(event, _event_with_index(data, state["index"]))
            continue

        if event == "message_delta":
            delta = data.get("delta") or {}
            reason = _reason(delta.get("stop_reason"), emitted_tool, repair)
            if reason != delta.get("stop_reason"):
                data = {**data, "delta": {**delta, "stop_reason": reason}}
        yield _sse(event, data)
    yield from flush_text()
    if require_complete:
        if started and not changed:
            raise EarlyStreamEnd("upstream closed after message_start")
        raise ValueError("upstream closed without message_stop")


class ProxyConfig:
    upstream: str = "https://api.refuseless.com"
    key_file: str | None = None
    log_path: str | None = None
    nudge: bool = True
    # Longer than the harness's API_TIMEOUT_MS (50 min), so the proxy never
    # abandons a provider call that is still running and billing.
    upstream_timeout: float = 7200.0
    dedup: bool = True
    dedup_ttl: float = 600.0


CONFIG = ProxyConfig()

# Upstream failures where the provider may already have run (and billed) the
# request. The harness obeys x-should-retry: false, so it does not resend.
NO_RETRY_UPSTREAM_STATUSES = {504, 524}
# Failures before the request reached the provider: nothing billed, retry is safe.
SAFE_TO_RETRY_ERRORS = (ConnectionRefusedError, socket.gaierror)
# Errors raised while writing the request (before all Content-Length bytes are
# queued to the socket): either the upstream rejected the upload early with an
# HTTP error or dropped the connection before receiving the complete request.
PRE_DELIVERY_WRITE_ERRORS = (
    BrokenPipeError,
    ConnectionResetError,
    ConnectionAbortedError,
    ssl.SSLEOFError,
)
EARLY_RESPONSE_TIMEOUT = 2.0
PRE_DELIVERY_RETRIES = 1
PRE_DELIVERY_RETRY_DELAY = 0.25
DEDUP_MAX_COMPLETED = 32

Result = tuple[int, bytes, str, dict[str, str]]


class _PreDeliveryError(URLError):
    """Transport failure before the complete HTTP request could be delivered."""


class _EarlyResponseMixin:
    """Recover early HTTP error responses when an upstream closes mid-upload."""

    def do_open(self, http_class: Any, req: Request, **http_conn_args: Any) -> Any:
        host = req.host
        if not host:
            raise URLError("no host given")

        h = http_class(host, timeout=req.timeout, **http_conn_args)
        h.set_debuglevel(self._debuglevel)

        headers = dict(req.unredirected_hdrs)
        headers.update(req.headers)
        headers["Connection"] = "close"
        headers = {name.title(): val for name, val in headers.items()}

        if req._tunnel_host:
            tunnel_headers = {}
            proxy_auth_hdr = "Proxy-Authorization"
            if proxy_auth_hdr in headers:
                tunnel_headers[proxy_auth_hdr] = headers[proxy_auth_hdr]
                del headers[proxy_auth_hdr]
            h.set_tunnel(req._tunnel_host, headers=tunnel_headers)

        try:
            r = None
            try:
                h.request(
                    req.get_method(),
                    req.selector,
                    req.data,
                    headers,
                    encode_chunked=req.has_header("Transfer-encoding"),
                )
            except OSError as err:
                sock = h.sock
                tls_ready = not isinstance(
                    h, http.client.HTTPSConnection
                ) or isinstance(sock, ssl.SSLSocket)
                if (
                    isinstance(err, PRE_DELIVERY_WRITE_ERRORS)
                    and sock is not None
                    and tls_ready
                ):
                    try:
                        sock.settimeout(EARLY_RESPONSE_TIMEOUT)
                        r = h.getresponse()
                    except (OSError, http.client.HTTPException):
                        r = None
                if r is None:
                    if isinstance(err, PRE_DELIVERY_WRITE_ERRORS):
                        raise _PreDeliveryError(err) from err
                    raise URLError(err) from err
            if r is None:
                r = h.getresponse()
            elif isinstance(req.timeout, (int, float)):
                fp_sock = getattr(getattr(getattr(r, "fp", None), "raw", None), "_sock", None)
                if fp_sock is not None:
                    try:
                        fp_sock.settimeout(req.timeout)
                    except OSError:
                        pass
        except BaseException:
            h.close()
            raise

        if h.sock:
            h.sock.close()
            h.sock = None

        r.url = req.get_full_url()
        r.msg = r.reason
        return r


class _RecoveringHTTPHandler(_EarlyResponseMixin, HTTPHandler):
    pass


class _RecoveringHTTPSHandler(_EarlyResponseMixin, HTTPSHandler):
    pass


_OPENER = build_opener(_RecoveringHTTPHandler, _RecoveringHTTPSHandler)


def _error_body(message: str) -> bytes:
    return json.dumps({"type": "error", "error": {"type": "api_error", "message": message}}).encode()


def _read_key() -> str:
    if CONFIG.key_file:
        try:
            return Path(CONFIG.key_file).read_text(encoding="utf-8").strip()
        except OSError:
            return ""
    return ""


def _upstream_url(path: str) -> str:
    return CONFIG.upstream.rstrip("/") + path


def _upstream_headers(headers: dict[str, str]) -> dict[str, str]:
    fwd = {
        k: v
        for k, v in headers.items()
        if k.lower()
        in {
            "authorization",
            "x-api-key",
            "anthropic-version",
            "anthropic-beta",
            "content-type",
            "accept",
        }
    }
    if not any(k.lower() in ("authorization", "x-api-key") for k in fwd):
        key = _read_key()
        if key:
            fwd["x-api-key"] = key
    fwd.setdefault("content-type", "application/json")
    return fwd


def _open_upstream(path: str, body: bytes, headers: dict[str, str]) -> Any:
    req = Request(
        _upstream_url(path), data=body, headers=_upstream_headers(headers), method="POST"
    )
    for attempt in range(PRE_DELIVERY_RETRIES + 1):
        try:
            return _OPENER.open(req, timeout=CONFIG.upstream_timeout)
        except _PreDeliveryError as exc:
            if attempt >= PRE_DELIVERY_RETRIES:
                raise
            log_line(
                CONFIG.log_path,
                f"upstream send interrupted before delivery ({exc.reason}); retrying once",
            )
            time.sleep(PRE_DELIVERY_RETRY_DELAY)


def _request_trace(headers: Any) -> dict[str, str]:
    # Allow only public request references. Never echo arbitrary headers.
    rid = headers.get("x-request-id") or headers.get("request-id") or ""
    if re.fullmatch(r"req_[a-zA-Z0-9_-]{8,96}", rid):
        return {"x-fexor-request-id": rid}
    return {}


def _http_error_result(exc: HTTPError) -> Result:
    hdrs = exc.headers
    extra = {k: hdrs[k] for k in ("retry-after", "x-should-retry") if hdrs and hdrs.get(k)}
    if exc.code in NO_RETRY_UPSTREAM_STATUSES:
        extra["x-should-retry"] = "false"
    ctype = hdrs.get("content-type", "application/json") if hdrs else "application/json"
    try:
        raw = exc.read()
    except (OSError, http.client.HTTPException):
        raw = _error_body(f"proxy: upstream HTTP {exc.code}")
        ctype = "application/json"
    finally:
        exc.close()
    return exc.code, raw, ctype, extra


def _transport_error_result(exc: Exception) -> Result:
    if isinstance(exc, HTTPError):
        return _http_error_result(exc)
    reason = exc.reason if isinstance(exc, URLError) else exc
    if isinstance(exc, _PreDeliveryError) or isinstance(reason, SAFE_TO_RETRY_ERRORS):
        return (
            502,
            _error_body(f"proxy: upstream unreachable: {reason}"),
            "application/json",
            {"x-should-retry": "true"},
        )
    # Timeout or reset after the request was sent: the provider may still
    # be running it, so tell the harness not to resend.
    status = 504 if isinstance(reason, TimeoutError) else 502
    return status, _error_body(f"proxy: {exc}"), "application/json", {"x-should-retry": "false"}


def _forward(path: str, body: bytes, headers: dict[str, str]) -> Result:
    try:
        with _open_upstream(path, body, headers) as resp:
            return resp.status, resp.read(), resp.headers.get("content-type", "application/json"), _request_trace(resp.headers)
    except (URLError, OSError, http.client.HTTPException) as exc:
        return _transport_error_result(exc)


class _Flight:
    __slots__ = ("done", "result", "finished_at")

    def __init__(self) -> None:
        self.done = threading.Event()
        self.result: Result | None = None
        self.finished_at = 0.0


_FLIGHTS: dict[str, _Flight] = {}
_FLIGHTS_LOCK = threading.Lock()


def _flight_key(path: str, body: bytes, headers: dict[str, str]) -> str:
    h = hashlib.sha256(path.encode())
    lowered = {k.lower(): v for k, v in headers.items()}
    for name in ("authorization", "x-api-key", "anthropic-version", "anthropic-beta"):
        h.update(b"\0" + name.encode() + b"=" + lowered.get(name, "").encode())
    h.update(b"\0" + body)
    return h.hexdigest()


def _prune_flights(now: float) -> None:
    done = sorted((f.finished_at, k) for k, f in _FLIGHTS.items() if f.done.is_set())
    expired = [k for t, k in done if now - t > CONFIG.dedup_ttl]
    overflow = [k for _, k in done[: max(0, len(done) - DEDUP_MAX_COMPLETED)]]
    for k in expired + overflow:
        _FLIGHTS.pop(k, None)


def _validated_message(raw: bytes, tool_names: set[str] | None, repair=None) -> dict[str, Any]:
    message = json.loads(raw)
    if (not isinstance(message, dict) or message.get("error") is not None
            or message.get("type", "message") != "message"
            or not isinstance(message.get("content"), list)):
        raise ValueError("invalid Messages response")
    for block in message["content"]:
        if not isinstance(block, dict) or not isinstance(block.get("type"), str) or not block["type"]:
            raise ValueError("invalid content block")
        if block["type"] == "text" and not isinstance(block.get("text"), str):
            raise ValueError("invalid text block")
        if block["type"] == "tool_use" and (
                not isinstance(block.get("input"), dict)
                or not all(isinstance(block.get(k), str) and block[k] for k in ("name", "id"))):
            raise ValueError("invalid tool block")
    if not message["content"] and not message.get("stop_reason"):
        raise ValueError("missing completion")
    return process_message(message, tool_names, CONFIG.log_path, repair=repair)


def _forward_message(path: str, body: bytes, headers: dict[str, str], tool_names: set[str] | None) -> Result:
    try:
        status, raw, ctype, extra = _forward(path, body, headers)
        if status != 200:
            return status, raw, ctype, extra
        # Validate and repair before publication. Followers receive the same
        # repaired IDs, even when DSML conversion generated them locally.
        repair = Repair()
        message = _validated_message(raw, tool_names, repair)
        if repair.incomplete:
            extra = {**extra, "x-fexor-dsml-incomplete": "1"}
        return 200, json.dumps(message, ensure_ascii=False, allow_nan=False).encode(), "application/json", extra
    except Exception:
        return 502, _error_body("proxy: invalid or incomplete upstream message"), "application/json", {"x-should-retry": "false"}


def _forward_once(path: str, body: bytes, headers: dict[str, str], tool_names: set[str] | None = None) -> Result:
    """Send each distinct request upstream at most once.

    A resend of a request that is still in flight waits for that call; a
    resend of one that succeeded in the last dedup_ttl seconds gets its
    answer. Expiry, eviction or a failed owner can require a new request.
    """
    if not CONFIG.dedup:
        return _forward_message(path, body, headers, tool_names)
    key = _flight_key(path, body, headers)
    with _FLIGHTS_LOCK:
        _prune_flights(time.monotonic())
        flight = _FLIGHTS.get(key)
        leader = flight is None
        if leader:
            flight = _FLIGHTS[key] = _Flight()
    if not leader:
        state = "completed" if flight.done.is_set() else "in flight"
        log_line(CONFIG.log_path, f"dedup: resend of a request already sent upstream ({state}); reusing it")
        if not flight.done.wait(CONFIG.upstream_timeout + 60) or flight.result is None:
            return 504, _error_body("proxy: duplicate request timed out"), "application/json", {"x-should-retry": "false"}
        status, raw, ctype, extra = flight.result
        return status, raw, ctype, {**extra, "x-fexor-replay": "1"}
    result = _forward_message(path, body, headers, tool_names)
    with _FLIGHTS_LOCK:
        flight.result = result
        flight.finished_at = time.monotonic()
        if result[0] != 200 or result[3].get("x-fexor-dsml-incomplete"):
            _FLIGHTS.pop(key, None)
    flight.done.set()
    return result


def _stream_failure(exc: Exception) -> Result:
    return _transport_error_result(exc)


def _stream_forward_once(
    path: str, body: bytes, headers: dict[str, str], tool_names: set[str]
) -> tuple[int, str, dict[str, str], Any]:
    key = _flight_key(path, body, headers)
    with _FLIGHTS_LOCK:
        _prune_flights(time.monotonic())
        flight = _FLIGHTS.get(key) if CONFIG.dedup else None
        leader = flight is None
        if leader:
            flight = _Flight()
            if CONFIG.dedup:
                _FLIGHTS[key] = flight
    if not leader:
        assert flight is not None
        if not flight.done.wait(CONFIG.upstream_timeout + 60) or flight.result is None:
            return 504, "application/json", {"x-should-retry": "false"}, iter((
                _error_body("proxy: duplicate stream timed out"),
            ))
        status, cached, ctype, extra = flight.result
        return status, ctype, {**extra, "x-fexor-replay": "1"}, iter((cached,))

    assert flight is not None
    resp = None

    repair = Repair()

    def finish(result: Result) -> None:
        if flight.done.is_set():
            return
        try:
            if resp is not None:
                resp.close()
        finally:
            with _FLIGHTS_LOCK:
                flight.result = result
                flight.finished_at = time.monotonic()
                if (result[0] != 200 or repair.incomplete) and _FLIGHTS.get(key) is flight:
                    del _FLIGHTS[key]
                flight.done.set()

    failure: Result = (
        502, _error_body("proxy: incomplete upstream stream"),
        "application/json", {"x-should-retry": "false"},
    )
    try:
        resp = _open_upstream(path, body, headers)
        status = resp.status
        ctype = resp.headers.get("content-type", "application/json")
        trace = _request_trace(resp.headers)
        if status == 200 and "text/event-stream" in ctype.lower():
            # Prime the owner before sending headers. Even a disconnect before
            # the first byte can now close it and wake all waiting requests.
            def chunks() -> Any:
                output = bytearray()
                result = failure
                try:
                    yield b""
                    for chunk in transform_anthropic_stream(resp, tool_names, require_complete=True, repair=repair):
                        if CONFIG.dedup:
                            output.extend(chunk)
                        yield chunk
                    result = (200, bytes(output), "text/event-stream", trace)
                except Exception as exc:
                    finish(failure)
                    detail = json.loads(failure[1])
                    if isinstance(exc, EarlyStreamEnd) and resp.headers.get("x-should-retry") != "false":
                        detail["fexor_early_eof"] = True
                    yield _sse("error", detail)
                finally:
                    finish(result)

            stream = chunks()
            next(stream)
            return 200, "text/event-stream", trace, stream

        raw = resp.read()
        if status == 200:
            raw = message_to_sse(_validated_message(raw, tool_names, repair))
            ctype = "text/event-stream"
        result = (status, raw, ctype, trace)
    except Exception as exc:
        result = failure
        if isinstance(exc, (URLError, OSError, http.client.HTTPException)):
            try:
                result = _stream_failure(exc)
            except (OSError, http.client.HTTPException):
                pass
    finish(result)
    status, raw, ctype, extra = result
    return status, ctype, extra, iter((raw,))


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:  # quiet default logging
        pass

    def _send(self, status: int, body: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
        try:  # the client may have aborted (Esc) while upstream was working
            self.send_response(status)
            self.send_header("content-type", content_type)
            for name, value in (extra or {}).items():
                self.send_header(name, value)
            self.send_header("content-length", str(len(body)))
            self.send_header("connection", "close")
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_stream(
        self, status: int, chunks: Any, content_type: str, extra: dict[str, str]
    ) -> None:
        try:
            self.send_response(status)
            self.send_header("content-type", content_type)
            for name, value in extra.items():
                self.send_header(name, value)
            self.send_header("connection", "close")
            self.end_headers()
            self.close_connection = True
            for chunk in chunks:
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            close = getattr(chunks, "close", None)
            if close:
                close()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            with _COUNTS_LOCK:
                counts = _COUNTS.copy()
            self._send(
                200,
                json.dumps(
                    {
                        "ok": True,
                        "upstream": CONFIG.upstream,
                        "fexor_protocol": 2,
                        "dsml_repair": True,
                        "dsml_repair_version": 2,
                        "dsml_counts": counts,
                        "early_eof_marker": True,
                        "request_reference": True,
                        "upload_recovery": True,
                        "dedup": CONFIG.dedup,
                        "upstream_timeout_s": CONFIG.upstream_timeout,
                    }
                ).encode(),
                "application/json",
            )
            return
        self._send(404, b'{"error":"not found"}', "application/json")

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        length = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(length) if length else b""
        if parsed.path.rstrip("/") == "/v1/messages":
            try:
                payload = json.loads(body or b"{}")
            except json.JSONDecodeError:
                self._send(400, b'{"error":"invalid json"}', "application/json")
                return
            stream_requested = bool(payload.get("stream"))
            upstream_payload = dict(payload)
            upstream_payload["stream"] = stream_requested
            upstream_payload.pop("stream_options", None)
            if CONFIG.nudge:
                system = upstream_payload.get("system")
                if isinstance(system, str):
                    upstream_payload["system"] = system + "\n\n" + NUDGE
                elif isinstance(system, list):
                    upstream_payload["system"] = system + [{"type": "text", "text": NUDGE}]
                elif system is None:
                    upstream_payload["system"] = NUDGE
            tool_names = ToolCatalog(payload.get("tools") or [])

            upstream_path = parsed.path + (("?" + parsed.query) if parsed.query else "")
            upstream_body = json.dumps(upstream_payload).encode("utf-8")
            if stream_requested:
                status, ctype, extra, chunks = _stream_forward_once(
                    upstream_path, upstream_body, dict(self.headers), tool_names
                )
                self._send_stream(status, chunks, ctype, extra)
                return
            status, raw, ctype, extra = _forward_once(
                upstream_path, upstream_body, dict(self.headers), tool_names
            )
            self._send(status, raw, ctype, extra)
            return

        # count_tokens and any other endpoint: transparent forward
        status, raw, ctype, extra = _forward(
            parsed.path + (("?" + parsed.query) if parsed.query else ""),
            body,
            dict(self.headers),
        )
        self._send(status, raw, ctype, extra)


def selftest(cases_path: str) -> int:
    cases = json.loads(Path(cases_path).read_text(encoding="utf-8"))
    tool_names = {
        "Bash", "Read", "Write", "Edit", "Glob", "Grep",
        "WebFetch", "WebSearch", "Task", "TodoWrite",
    }
    failures = 0
    for i, case in enumerate(cases):
        text = case["text"] if isinstance(case, dict) else case
        cleaned, calls = parse_dsml(text, tool_names, None)
        ok = (
            len(calls) == 1
            and calls[0]["name"] == "Bash"
            and isinstance(calls[0]["input"].get("command"), str)
            and "DSML" not in cleaned
            and '<Bash">' not in cleaned
        )
        print(f"case {i}: {'PASS' if ok else 'FAIL'} calls={len(calls)}"
              f" name={calls[0]['name'] if calls else None}"
              f" cleaned_len={len(cleaned)} cmd_len={len(calls[0]['input'].get('command','')) if calls else 0}")
        if not ok:
            failures += 1
            print("  cleaned repr:", repr(cleaned[:300]))
            print("  calls:", repr(calls)[:600])
        else:
            print("  prose:", repr(cleaned[:140]))
            print("  cmd head:", repr(calls[0]["input"]["command"][:160]))
    print(f"selftest: {len(cases)-failures}/{len(cases)} passed")
    return 0 if failures == 0 else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=int(os.environ.get("REFUSELESS_PROXY_PORT", "8788")))
    ap.add_argument("--upstream", default=os.environ.get("REFUSELESS_UPSTREAM", "https://api.refuseless.com"))
    ap.add_argument("--key-file", default=os.environ.get("REFUSELESS_API_KEY_FILE", str(Path.home() / ".config" / "fexor-code" / "refuseless_api_key")))
    ap.add_argument("--log", default=os.environ.get("REFUSELESS_PROXY_LOG", ""))
    ap.add_argument("--no-nudge", action="store_true")
    ap.add_argument("--upstream-timeout", type=float, default=float(os.environ.get("REFUSELESS_UPSTREAM_TIMEOUT", "7200")),
                    help="seconds to wait for the provider; keep above the harness API_TIMEOUT_MS")
    ap.add_argument("--no-dedup", action="store_true",
                    default=os.environ.get("REFUSELESS_PROXY_DEDUP", "1") == "0",
                    help="send identical resends upstream again (may bill twice)")
    ap.add_argument("--dedup-ttl", type=float, default=float(os.environ.get("REFUSELESS_PROXY_DEDUP_TTL", "600")),
                    help="seconds a successful answer is reused for an identical resend")
    ap.add_argument("--selftest", metavar="CASES_JSON")
    args = ap.parse_args()
    if args.selftest:
        return selftest(args.selftest)
    CONFIG.upstream = args.upstream.rstrip("/")
    CONFIG.key_file = args.key_file
    CONFIG.log_path = args.log or None
    CONFIG.nudge = not args.no_nudge
    CONFIG.upstream_timeout = args.upstream_timeout
    CONFIG.dedup = not args.no_dedup
    CONFIG.dedup_ttl = args.dedup_ttl
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.daemon_threads = True
    log_line(
        CONFIG.log_path,
        f"dsml-proxy listening on 127.0.0.1:{args.port} upstream={CONFIG.upstream}"
        f" upstream_timeout={CONFIG.upstream_timeout:g}s dedup={'on' if CONFIG.dedup else 'off'}",
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
