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
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

BAR = r"[｜|]"  # U+FF5C fullwidth bar or ASCII pipe
PARAM_RE = re.compile(
    rf"<{BAR}DSML{BAR}\s*parameter\s+name=\"([^\"]+)\""
    rf"(?:\s+string=\"(true|false)\")?\s*>(.*?)</{BAR}DSML{BAR}\s*parameter>",
    re.S | re.I,
)
INVOKE_RE = re.compile(
    rf"<{BAR}DSML{BAR}\s*invoke\s+name=\"([^\"]+)\"\s*>", re.I
)
MANGLED_OPEN_RE = re.compile(
    r'(?m)^[ \t]*<([A-Za-z_][A-Za-z0-9_.\-]*)"\s*>[ \t]*$'
)
CLOSE_TAIL_RE = re.compile(
    rf"\s*(?:</{BAR}DSML{BAR}\s*(?:invoke|calls|tool_calls)\s*>\s*)*", re.I
)
ANY_DSML_TAG_RE = re.compile(rf"</?{BAR}DSML{BAR}[^>]*>", re.I)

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


def _param_value(raw: str, is_string: bool) -> Any:
    value = html.unescape(raw).strip()
    if is_string:
        return value
    try:
        return json.loads(value)
    except Exception:
        return value


def _tool_name_ok(name: str, tool_names: set[str] | None) -> bool:
    if not tool_names:
        return True
    return name in tool_names


def _infer_name(params: dict[str, Any]) -> str | None:
    keys = set(params)
    if "command" in keys:
        return "Bash"
    if {"file_path", "old_string", "new_string"} <= keys:
        return "Edit"
    if {"file_path", "content"} <= keys:
        return "Write"
    if "file_path" in keys:
        return "Read"
    if "todos" in keys:
        return "TodoWrite"
    if "prompt" in keys:
        return "Agent"
    if "query" in keys:
        return "WebSearch"
    if "url" in keys:
        return "WebFetch"
    if "pattern" in keys:
        # Glob takes only pattern(+path); Grep has output_mode/glob/type/-i...
        return "Glob" if keys <= {"pattern", "path"} and "*" in str(params["pattern"]) else "Grep"
    return None


# Names the model was trained on that the harness now spells differently.
TOOL_ALIASES = {"task": "Agent"}


def _resolve_name(
    name: str, params: dict[str, Any], tool_names: set[str] | None
) -> str | None:
    """Map a DSML tool name onto a real tool: exact, case-insensitive, alias, inferred."""
    if _tool_name_ok(name, tool_names):
        return name
    by_lower = {t.lower(): t for t in tool_names or ()}
    for candidate in (by_lower.get(name.lower()), TOOL_ALIASES.get(name.lower()), _infer_name(params)):
        if candidate and _tool_name_ok(candidate, tool_names):
            return candidate
    return None


def _recover_partial(
    text: str, tool_names: set[str] | None, log_path: str | None
) -> tuple[str, list[dict[str, Any]]] | None:
    """Recover a DSML call whose opening invoke tag is missing.

    DeepSeek occasionally emits the parameter block only, e.g.
    ``prose</｜DSML｜ parameter>
    <｜DSML｜ parameter name="command" ...>...</...>``
    with no ``<｜DSML｜ invoke>``/``<Bash">`` opener. If the parameters infer a
    known tool, build the call and strip the block; otherwise leave it alone.
    """
    matches = list(PARAM_RE.finditer(text))
    if not matches:
        return None
    params: dict[str, Any] = {}
    for match in matches:
        pname = match.group(1)
        is_string = (match.group(2) or "true").lower() == "true"
        params[pname] = _param_value(match.group(3), is_string)
    if not params:
        return None
    name = _infer_name(params)
    if not name or not _tool_name_ok(name, tool_names):
        log_line(log_path, f"dsml: partial block, no usable tool (keys={sorted(params)})")
        return None
    cleaned = text
    for match in reversed(matches):
        cleaned = cleaned[:match.start()] + cleaned[match.end():]
    cleaned = ANY_DSML_TAG_RE.sub("", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    log_line(
        log_path,
        f"dsml: recovered partial {name}({','.join(sorted(params))})",
    )
    return cleaned, [{
        "type": "tool_use",
        "id": "toolu_" + uuid.uuid4().hex,
        "name": name,
        "input": params,
    }]


def parse_dsml(
    text: str, tool_names: set[str] | None = None, log_path: str | None = None
) -> tuple[str, list[dict[str, Any]]]:
    """Return (cleaned_text, tool_use_blocks)."""
    if "DSML" not in text and not MANGLED_OPEN_RE.search(text):
        return text, []

    # Collect openers, both intact invoke tags and the mangled <Bash"> form.
    candidates: list[tuple[int, int, str]] = []
    for m in INVOKE_RE.finditer(text):
        candidates.append((m.start(), m.end(), m.group(1)))
    for m in MANGLED_OPEN_RE.finditer(text):
        # Only accept if a parameter block follows within this candidate span.
        nxt = len(text)
        for start, _end, _name in candidates:
            if start > m.start():
                nxt = min(nxt, start)
        if PARAM_RE.search(text, m.end(), nxt):
            candidates.append((m.start(), m.end(), m.group(1)))
    candidates.sort()
    # De-duplicate overlapping openers (intact tag wins over mangled line).
    dedup: list[tuple[int, int, str]] = []
    for c in candidates:
        if dedup and c[0] < dedup[-1][1]:
            continue
        dedup.append(c)
    candidates = dedup

    calls: list[dict[str, Any]] = []
    removals: list[tuple[int, int]] = []

    for idx, (start, end, opener_name) in enumerate(candidates):
        span_end = candidates[idx + 1][0] if idx + 1 < len(candidates) else len(text)
        span = text[end:span_end]
        params: dict[str, Any] = {}
        last_param_end = end
        for pm in PARAM_RE.finditer(text, end, span_end):
            pname = pm.group(1)
            is_string = (pm.group(2) or "true").lower() == "true"
            params[pname] = _param_value(pm.group(3), is_string)
            last_param_end = max(last_param_end, pm.end())
        if not params:
            continue  # false positive; leave text untouched

        name = _resolve_name(opener_name, params, tool_names)
        if not name:
            log_line(log_path, f"dsml: unknown tool '{opener_name}', leaving as text")
            continue

        tail = CLOSE_TAIL_RE.match(text, last_param_end)
        removal_end = tail.end() if tail else last_param_end
        removals.append((start, removal_end))
        calls.append(
            {
                "type": "tool_use",
                "id": "toolu_" + uuid.uuid4().hex,
                "name": name,
                "input": params,
            }
        )

    if not calls:
        recovered = _recover_partial(text, tool_names, log_path)
        if recovered:
            return recovered
        # No usable calls; leave the text untouched rather than corrupting it.
        return text, []

    cleaned = text
    for start, removal_end in reversed(removals):
        cleaned = cleaned[:start] + cleaned[removal_end:]
    cleaned = ANY_DSML_TAG_RE.sub("", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    log_line(
        log_path,
        "dsml: converted "
        + ", ".join(f"{c['name']}({','.join(c['input'])})" for c in calls),
    )
    return cleaned, calls


def process_message(
    msg: dict[str, Any],
    tool_names: set[str] | None,
    log_path: str | None,
) -> dict[str, Any]:
    content = msg.get("content")
    if not isinstance(content, list):
        return msg
    new_content: list[dict[str, Any]] = []
    added_tool = False
    # A DSML copy of a call the model also made natively must not run twice.
    native = {
        (b.get("name"), json.dumps(b.get("input"), sort_keys=True))
        for b in content
        if isinstance(b, dict) and b.get("type") == "tool_use"
    }
    for block in content:
        if not isinstance(block, dict):
            new_content.append(block)
            continue
        if block.get("type") == "text":
            cleaned, calls = parse_dsml(block.get("text", ""), tool_names, log_path)
            calls = [
                c for c in calls
                if (c["name"], json.dumps(c["input"], sort_keys=True)) not in native
            ]
            if calls or cleaned != block.get("text", ""):
                added_tool = added_tool or bool(calls)
                if cleaned:
                    new_content.append({**block, "text": cleaned})
                new_content.extend(calls)
            else:
                new_content.append(block)
        else:
            new_content.append(block)
    if added_tool:
        msg = {**msg, "content": new_content, "stop_reason": "tool_use"}
    else:
        msg = {**msg, "content": new_content}
    return msg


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


def transform_anthropic_stream(lines: Any, tool_names: set[str], *, require_complete: bool = False) -> Any:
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
                cleaned, calls = parse_dsml(state["text"], tool_names, CONFIG.log_path)
                filtered = []
                for call in calls:
                    signature = _tool_signature(call, json.dumps(call.get("input") or {}))
                    if signature is not None and signature in native_signatures | dsml_signatures:
                        continue
                    filtered.append(call)
                    if signature is not None:
                        dsml_signatures.add(signature)
                if cleaned:
                    yield _block_to_sse({**state["block"], "text": cleaned}, next_index)
                    next_index += 1
                for call in filtered:
                    emitted_tool = True
                    yield _block_to_sse(call, next_index)
                    next_index += 1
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

        if event == "message_delta" and emitted_tool and (data.get("delta") or {}).get("stop_reason") in (None, "end_turn"):
            data = {
                **data,
                "delta": {**(data.get("delta") or {}), "stop_reason": "tool_use"},
            }
        yield _sse(event, data)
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
DEDUP_MAX_COMPLETED = 32

Result = tuple[int, bytes, str, dict[str, str]]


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
    return urlopen(req, timeout=CONFIG.upstream_timeout)


def _request_trace(headers: Any) -> dict[str, str]:
    # Allow only public request references. Never echo arbitrary headers.
    rid = headers.get("x-request-id") or headers.get("request-id") or ""
    if re.fullmatch(r"req_[a-zA-Z0-9_-]{8,96}", rid):
        return {"x-fexor-request-id": rid}
    return {}


def _forward(path: str, body: bytes, headers: dict[str, str]) -> Result:
    try:
        with _open_upstream(path, body, headers) as resp:
            return resp.status, resp.read(), resp.headers.get("content-type", "application/json"), _request_trace(resp.headers)
    except HTTPError as exc:
        hdrs = exc.headers
        extra = {k: hdrs[k] for k in ("retry-after", "x-should-retry") if hdrs and hdrs.get(k)}
        if exc.code in NO_RETRY_UPSTREAM_STATUSES:
            extra["x-should-retry"] = "false"
        ctype = hdrs.get("content-type", "application/json") if hdrs else "application/json"
        return exc.code, exc.read(), ctype, extra
    except (URLError, OSError, http.client.HTTPException) as exc:
        reason = exc.reason if isinstance(exc, URLError) else exc
        if isinstance(reason, SAFE_TO_RETRY_ERRORS):
            return 502, _error_body(f"proxy: upstream unreachable: {reason}"), "application/json", {}
        # Timeout or reset after the request was sent: the provider may still
        # be running it, so tell the harness not to resend.
        status = 504 if isinstance(reason, TimeoutError) else 502
        return status, _error_body(f"proxy: {exc}"), "application/json", {"x-should-retry": "false"}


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


def _validated_message(raw: bytes, tool_names: set[str] | None) -> dict[str, Any]:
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
    return process_message(message, tool_names, CONFIG.log_path)


def _forward_message(path: str, body: bytes, headers: dict[str, str], tool_names: set[str] | None) -> Result:
    try:
        status, raw, ctype, extra = _forward(path, body, headers)
        if status != 200:
            return status, raw, ctype, extra
        # Validate and repair before publication. Followers receive the same
        # repaired IDs, even when DSML conversion generated them locally.
        message = _validated_message(raw, tool_names)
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
        if result[0] != 200:  # only successful answers are reused later
            _FLIGHTS.pop(key, None)
    flight.done.set()
    return result


def _stream_failure(exc: Exception) -> Result:
    if isinstance(exc, HTTPError):
        hdrs = exc.headers
        extra = {k: hdrs[k] for k in ("retry-after", "x-should-retry") if hdrs and hdrs.get(k)}
        if exc.code in NO_RETRY_UPSTREAM_STATUSES:
            extra["x-should-retry"] = "false"
        ctype = hdrs.get("content-type", "application/json") if hdrs else "application/json"
        return exc.code, exc.read(), ctype, extra
    reason = exc.reason if isinstance(exc, URLError) else exc
    if isinstance(reason, SAFE_TO_RETRY_ERRORS):
        return 502, _error_body(f"proxy: upstream unreachable: {reason}"), "application/json", {}
    status = 504 if isinstance(reason, TimeoutError) else 502
    return status, _error_body(f"proxy: {exc}"), "application/json", {"x-should-retry": "false"}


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
                if result[0] != 200 and _FLIGHTS.get(key) is flight:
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
                    for chunk in transform_anthropic_stream(resp, tool_names, require_complete=True):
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
            raw = message_to_sse(_validated_message(raw, tool_names))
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
            self._send(
                200,
                json.dumps(
                    {
                        "ok": True,
                        "upstream": CONFIG.upstream,
                        "fexor_protocol": 2,
                        "dsml_repair": True,
                        "early_eof_marker": True,
                        "request_reference": True,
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
            tool_names = {
                t.get("name")
                for t in (payload.get("tools") or [])
                if isinstance(t, dict) and t.get("name")
            }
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
