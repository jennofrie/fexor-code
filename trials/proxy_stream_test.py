#!/usr/bin/env python3
import http.client
import io
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
import socket
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

MODULE_PATH = Path(__file__).resolve().parents[1] / "refuseless-anthropic-proxy.py"
SPEC = importlib.util.spec_from_file_location("fexor_proxy", MODULE_PATH)
assert SPEC and SPEC.loader
proxy = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(proxy)


def event(name, data):
    return proxy._sse(name, data).splitlines(keepends=True)


def messages(*groups):
    return [line for group in groups for line in group]


def decode(chunks):
    return list(proxy._parse_sse_lines(b"".join(chunks).splitlines(keepends=True)))


def tool_group(index=0, name="Read", tool_input=None):
    tool_input = {"file_path": "/tmp/x"} if tool_input is None else tool_input
    return messages(
        event("content_block_start", {
            "type": "content_block_start", "index": index,
            "content_block": {"type": "tool_use", "id": "toolu_native", "name": name, "input": {}},
        }),
        event("content_block_delta", {
            "type": "content_block_delta", "index": index,
            "delta": {"type": "input_json_delta", "partial_json": json.dumps(tool_input)},
        }),
        event("content_block_stop", {"type": "content_block_stop", "index": index}),
    )


DSML = '<|DSML| invoke name="Read"><|DSML| parameter name="file_path" string="true">/tmp/x</|DSML| parameter></|DSML| invoke>'


def text_group(text, index=0):
    return messages(
        event("content_block_start", {
            "type": "content_block_start", "index": index,
            "content_block": {"type": "text", "text": ""},
        }),
        event("content_block_delta", {
            "type": "content_block_delta", "index": index,
            "delta": {"type": "text_delta", "text": text},
        }),
        event("content_block_stop", {"type": "content_block_stop", "index": index}),
    )


class FakeResponse:
    def __init__(self, lines):
        self.status = 200
        self.headers = {"content-type": "text/event-stream"}
        self.lines = lines
        self.closed = False

    def __iter__(self):
        return iter(self.lines)

    def close(self):
        self.closed = True


class StreamingRepairTest(unittest.TestCase):
    def test_local_request_reference(self):
        self.assertEqual(proxy._request_trace({"x-request-id":"req_12345678"}), {"x-fexor-request-id":"req_12345678"})
        for value in ("unrelated", "req_invalid\nheader", ""):
            self.assertEqual(proxy._request_trace({"request-id":value}), {})

    def setUp(self):
        proxy._FLIGHTS.clear()
        proxy.CONFIG.dedup = True
        proxy.CONFIG.log_path = None

    def test_orphan_tail_every_split_and_native_neighbor(self):
        prose = "Let me check the report."
        text = prose + "</｜DSML｜ parameter>   \n  </｜DSML｜ invoke>  \n  </｜DSML｜ calls>"
        for split in range(1, len(text)):
            blocks = [dict(type="text", text=t) for t in (text[:split], text[split:])]
            repair = proxy.Repair()
            msg = proxy.process_message(dict(content=blocks, stop_reason="tool_use"),
                                        {"Read"}, None, repair=repair)
            self.assertTrue(repair.incomplete)
            self.assertEqual(msg, dict(content=[dict(type="text", text=prose)], stop_reason="end_turn"))
            stream = messages(text_group(text[:split]), text_group(text[split:], 1), tool_group(2),
                              event("message_delta", {"delta": {"stop_reason": "end_turn"}}))
            out = decode(proxy.transform_anthropic_stream(stream, {"Read"}))
            self.assertEqual(out[1]["data"]["delta"]["text"], prose)
            self.assertEqual(out[3]["data"]["content_block"]["id"], "toolu_native")
            self.assertEqual(out[-1]["data"]["delta"]["stop_reason"], "tool_use")

    def test_complete_envelope_every_split(self):
        for pipe in ("|", "｜"):
            text = ("<|DSML| tool_calls>" + DSML + "</|DSML| tool_calls>").replace("|", pipe)
            for split in range(1, len(text)):
                stream = messages(text_group(text[:split]), text_group(text[split:], 1))
                repair = proxy.Repair()
                out = decode(proxy.transform_anthropic_stream(stream, {"Read"}, repair=repair))
                self.assertFalse(repair.incomplete)
                self.assertEqual([x["data"]["index"] for x in out], [0, 0, 0])
                self.assertEqual(out[0]["data"]["content_block"]["name"], "Read")
                self.assertEqual(json.loads(out[1]["data"]["delta"]["partial_json"]), {"file_path": "/tmp/x"})

    def test_examples_do_not_turn_into_calls(self):
        for literal in ("`%s`", "```xml\n%s\n```", "~~~\n%s\n~~~", '"%s"', "‘%s’", "> %s"):
            text = literal % DSML
            self.assertEqual(proxy.parse_dsml(text, {"Read"}), (text, []))
            prose, calls = proxy.parse_dsml(text + "\n" + DSML, {"Read"})
            self.assertEqual((prose, len(calls)), (text, 1))
        self.assertEqual(proxy.parse_dsml("```xml\n"+DSML), ("```xml\n"+DSML, []))
        self.assertEqual(proxy.parse_dsml("`</｜DSML｜ calls>`"), ("`</｜DSML｜ calls>`", []))

    def test_no_argument_or_name_inference(self):
        tools = proxy.ToolCatalog([{"name":"Read", "input_schema":{"required":["file_path"]}}])
        param = DSML[DSML.index("<|DSML| parameter"):DSML.index("</|DSML| invoke")]
        for bad in (param, DSML[:-1], "<|DSML| calls>" + DSML, DSML.replace("Read", "Other"), DSML.replace(param, ""),
                    DSML.replace("true", "false"), DSML.replace(param, param * 2),
                    DSML.replace("</|DSML| parameter>", ""), DSML[:DSML.index("/tmp")] + "private"):
            repair = proxy.Repair()
            self.assertEqual(proxy.parse_dsml("Ready. " + bad, tools, repair=repair), ("Ready.", []))
            self.assertTrue(repair.incomplete)
        self.assertEqual(proxy.parse_dsml(DSML, set())[1], [])
        self.assertEqual(len(proxy.parse_dsml(DSML, tools)[1]), 1)

    def test_native_survives_incomplete_json_and_max_tokens(self):
        native = dict(type="tool_use", name="Read", id="native", input=dict(file_path="/tmp/x"))
        for blocks in ([native, dict(type="text", text=DSML[:-2])],
                       [dict(type="text", text=DSML + DSML), native]):
            msg = proxy.process_message(dict(content=blocks, stop_reason="max_tokens"), {"Read"}, None)
            self.assertEqual(msg, dict(content=[native], stop_reason="max_tokens"))

    def test_malformed_no_replay_all_transports_and_counters(self):
        for kind in ("sse", "json", "json_to_sse"):
            proxy._FLIGHTS.clear()
            before = proxy._COUNTS.copy()
            def response(text):
                if kind == "sse":
                    return FakeResponse(messages(event("message_start", {"message": {}}),
                        text_group(text), event("message_delta", {"delta": {"stop_reason": "end_turn"}}),
                        event("message_stop", {})))
                raw = json.dumps(dict(content=[dict(type="text", text=text)], stop_reason="end_turn")).encode()
                if kind == "json":
                    return 200, raw, "application/json", {}
                resp = FakeResponse([])
                resp.headers["content-type"] = "application/json"
                resp.read = lambda: raw
                return resp
            def read():
                if kind == "json":
                    return proxy._forward_once("/v1/messages", b"{}", {}, {"Read"})[1]
                return b"".join(self.request()[3])
            with patch.object(proxy, "_forward" if kind == "json" else "_open_upstream",
                              side_effect=[response("Ready.</|DSML| invoke>"), response(DSML)]) as sent:
                first = read()
                self.assertIn(b"Ready.", first)
                self.assertNotIn(b"DSML", first)
                self.assertEqual(sent.call_count, 1)
                self.assertFalse(proxy._FLIGHTS)
                second = read()
                self.assertIn(b"tool_use", second)
                self.assertEqual(second, read())
                self.assertEqual(sent.call_count, 2)
                for key in before:
                    self.assertEqual(proxy._COUNTS[key], before[key]+1)

    def test_incomplete_owner_wakes_waiter_without_retaining_replay(self):
        lines = messages(event("message_start", {"message": {}}), text_group("</|DSML| calls>"),
                         event("message_delta", {"delta": {"stop_reason": "tool_use"}}),
                         event("message_stop", {}))
        with patch.object(proxy, "_open_upstream", return_value=FakeResponse(lines)) as opened:
            owner = self.request()[3]
            flight = next(iter(proxy._FLIGHTS.values()))
            waiting = threading.Event()
            wait = flight.done.wait
            def observe_wait(timeout):
                waiting.set()
                return wait(2)
            with patch.object(flight.done, "wait", side_effect=observe_wait), ThreadPoolExecutor(1) as pool:
                follower = pool.submit(self.request)
                self.assertTrue(waiting.wait(1))
                result = b"".join(owner)
                self.assertEqual(result, b"".join(follower.result(timeout=1)[3]))
                self.assertIn(b"Incomplete tool markup discarded", result)
                self.assertNotIn(b"tool_use", result)
                self.assertFalse(proxy._FLIGHTS)
                self.assertEqual(opened.call_count, 1)

    def test_launcher_rejects_old_parser_without_terminating_it(self):
        spec = importlib.util.spec_from_file_location("ensure", MODULE_PATH.parent / "scripts/ensure-proxy.py")
        ensure = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ensure)
        status = dict(ok=True, upstream="http://localhost", fexor_protocol=2, dedup=True,
                      request_reference=True)
        with patch.object(ensure.http.client, "HTTPConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps(status).encode()
            with self.assertRaisesRegex(SystemExit, "Older proxy"):
                ensure.ready(18788, status["upstream"])
            response.read.return_value = json.dumps(dict(status, dsml_repair_version=2)).encode()
            self.assertTrue(ensure.ready(18788, status["upstream"]))

    def test_only_verified_legacy_default_can_select_alternate(self):
        spec = importlib.util.spec_from_file_location("ensure", MODULE_PATH.parent / "scripts/ensure-proxy.py")
        ensure = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ensure)
        for port, alternate, key in (("18788", "18790", "REFUSELESS_PROXY_PORT"),
                                     ("18789", "18791", "DEEPSEEK_PROXY_PORT")):
            args = ["ensure", port, "http://localhost", "unused", "unused", "--select-port"]
            with patch.object(ensure.sys, "argv", args), patch.dict(ensure.os.environ, {}, clear=True):
                with patch.object(ensure, "ensure", side_effect=[ensure.OlderProxy(), None]) as start, \
                        patch.object(ensure.sys, "stdout", io.StringIO()) as out:
                    ensure.main()
                    self.assertEqual([item.args[0] for item in start.call_args_list], [port, alternate])
                    self.assertEqual(out.getvalue().strip(), alternate)
                with patch.object(ensure, "ensure", side_effect=SystemExit("different proxy")) as start:
                    with self.assertRaisesRegex(SystemExit, "different proxy"):
                        ensure.main()
                    self.assertEqual(start.call_count, 1)
                ensure.os.environ[key] = port
                with patch.object(ensure, "ensure", side_effect=ensure.OlderProxy()) as start:
                    with self.assertRaises(ensure.OlderProxy):
                        ensure.main()
                    self.assertEqual(start.call_count, 1)

    def test_native_tool_starts_before_stream_finishes(self):
        lines = messages(
            event("message_start", {"type": "message_start", "message": {"id": "msg"}}),
            tool_group(),
            event("message_stop", {"type": "message_stop"}),
        )
        stream = proxy.transform_anthropic_stream(iter(lines), {"Read"})
        self.assertEqual(json.loads(next(stream).split(b"data: ", 1)[1])["type"], "message_start")
        self.assertEqual(json.loads(next(stream).split(b"data: ", 1)[1])["type"], "content_block_start")
        self.assertFalse(hasattr(stream, "complete"))

    def test_plain_text_is_preserved(self):
        output = decode(proxy.transform_anthropic_stream(iter(text_group("ordinary prose")), {"Read"}))
        self.assertEqual(output[1]["data"]["delta"]["text"], "ordinary prose")

    def test_dsml_becomes_tool_and_fixes_stop_reason(self):
        lines = messages(
            text_group(DSML),
            event("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn"}}),
        )
        output = decode(proxy.transform_anthropic_stream(iter(lines), {"Read"}))
        starts = [x["data"]["content_block"] for x in output if x["event"] == "content_block_start"]
        self.assertEqual([x["type"] for x in starts], ["tool_use"])
        self.assertEqual(starts[0]["name"], "Read")
        self.assertEqual(output[-1]["data"]["delta"]["stop_reason"], "tool_use")

    def test_duplicate_is_removed_regardless_of_block_order(self):
        for groups in ((tool_group(0), text_group(DSML, 1)), (text_group(DSML, 0), tool_group(1))):
            output = decode(proxy.transform_anthropic_stream(iter(messages(*groups)), {"Read"}))
            tools = [x for x in output if x["event"] == "content_block_start" and x["data"]["content_block"].get("type") == "tool_use"]
            self.assertEqual(len(tools), 1)
            self.assertEqual(tools[0]["data"]["index"], 0)

    def test_identical_resend_reuses_completed_stream(self):
        lines = messages(event("message_start", {"type": "message_start", "message": {"id": "msg"}}),
                         event("message_delta", {"delta": {"stop_reason": "end_turn"}}),
                         event("message_stop", {"type": "message_stop"}))
        with patch.object(proxy, "_open_upstream", return_value=FakeResponse(lines)) as opened:
            first = proxy._stream_forward_once("/v1/messages", b'{"stream":true}', {}, {"Read"})
            expected = b"".join(first[3])
            self.assertEqual(expected, b"".join(lines))
            second = proxy._stream_forward_once("/v1/messages", b'{"stream":true}', {}, {"Read"})
            self.assertEqual(second[2]["x-fexor-replay"], "1")
            self.assertEqual(b"".join(second[3]), expected)
            self.assertEqual(opened.call_count, 1)


    def test_incomplete_and_error_streams_cannot_be_replayed(self):
        start = event("message_start", {"type": "message_start", "message": {}})
        stop = event("message_stop", {"type": "message_stop"})
        complete = event("message_delta", {"delta": {"stop_reason": "end_turn"}}) + stop
        for tail in [stop, tool_group(), event("error", {"type": "error"}),
                     tool_group()[:3] + stop, [b"data: {bad}\n", b"\n"] + stop]:
            proxy._FLIGHTS.clear()
            with patch.object(proxy, "_open_upstream", side_effect=[
                    FakeResponse(start + tail), FakeResponse(start + complete)]) as opened:
                self.assertIn(b"event: error", b"".join(self.request()[3]))
                self.assertIn(b"event: message_stop", b"".join(self.request()[3]))
                self.assertEqual(opened.call_count, 2)

    def request(self):
        return proxy._stream_forward_once("/v1/messages", b'{"stream":true}', {}, {"Read"})

    def test_disconnect_closes_before_and_after_first_chunk(self):
        for started in [False, True]:
            response = FakeResponse(event("message_start", {"type": "message_start", "message": {}}))
            with patch.object(proxy, "_open_upstream", return_value=response):
                chunks = self.request()[3]
                flight = next(iter(proxy._FLIGHTS.values()))
                if started:
                    next(chunks)
                chunks.close()
                self.assertTrue(response.closed)
                self.assertTrue(flight.done.is_set())
                self.assertFalse(proxy._FLIGHTS)

    def test_invalid_non_sse_message_is_not_cached(self):
        for body in (b"null", b"not json", b"{}"):
            response = FakeResponse([])
            response.headers = {"content-type": "application/json"}
            response.read = lambda: body
            with patch.object(proxy, "_open_upstream", return_value=response):
                self.assertEqual(self.request()[0], 502)
                self.assertTrue(response.closed)
                self.assertFalse(proxy._FLIGHTS)

    def test_bad_native_arguments_are_never_changed_to_empty_input(self):
        broken = tool_group(1)
        broken[3:6] = event("content_block_delta", {"index": 1, "delta": {
            "type": "input_json_delta", "partial_json": "{"}})
        for prefix in ([], text_group(DSML)):
            with self.assertRaises(ValueError):
                list(proxy.transform_anthropic_stream(prefix + broken, {"Read"}))

    def test_stop_reason_independent_of_duplicate_order(self):
        for groups in [(tool_group(), text_group(DSML, 1)), (text_group(DSML), tool_group(1))]:
            for reason in ("end_turn", "max_tokens"):
                lines = messages(*groups, event("message_delta", {"delta": {"stop_reason": reason}}))
                output = decode(proxy.transform_anthropic_stream(lines, {"Read"}))
                self.assertEqual(output[-1]["data"]["delta"]["stop_reason"],
                                 "tool_use" if reason == "end_turn" else reason)

    def test_split_dsml_prose_and_distinct_calls(self):
        lines = text_group("before " + DSML[:35])
        lines[6:6] = text_group(DSML[35:] + DSML.replace("/tmp/x", "/tmp/y") + " after")[3:6]
        output = decode(proxy.transform_anthropic_stream(lines, {"Read"}))
        self.assertEqual([x["data"]["index"] for x in output if x["event"] == "content_block_start"], [0,1,2])
        self.assertEqual(output[1]["data"]["delta"]["text"], "before after")

    def test_duplicate_waits_for_owner_and_reuses_result(self):
        lines = (event("message_start", {"message": {}}) + text_group("reply")
                 + event("message_delta", {"delta": {"stop_reason": "end_turn"}})
                 + event("message_stop", {"type": "message_stop"}))
        with patch.object(proxy, "_open_upstream", return_value=FakeResponse(lines)) as opened:
            owner = self.request()[3]
            first = next(owner)
            flight = next(iter(proxy._FLIGHTS.values()))
            waiting = threading.Event()
            wait = flight.done.wait

            def observe_wait(timeout):
                waiting.set()
                return wait(2)

            with patch.object(flight.done, "wait", side_effect=observe_wait), ThreadPoolExecutor(1) as pool:
                follower = pool.submit(self.request)
                self.assertTrue(waiting.wait(1))
                self.assertFalse(follower.done())
                result = first + b"".join(owner)
                self.assertEqual(result, b"".join(follower.result(timeout=1)[3]))
                self.assertEqual(opened.call_count, 1)

    def test_errors_before_headers_are_not_cached(self):
        for exc, status in [(TimeoutError(), 504), (ConnectionResetError(), 502),
                            (proxy.HTTPError("http://localhost", 429, "busy", {}, io.BytesIO(b"busy")), 429)]:
            with patch.object(proxy, "_open_upstream", side_effect=exc):
                self.assertEqual(self.request()[0], status)
                self.assertFalse(proxy._FLIGHTS)

    def test_json_fallback_preserves_text_and_drops_empty_neighbor(self):
        response = FakeResponse([])
        response.headers = {"content-type": "application/json"}
        response.read = lambda: json.dumps({"content": [
            {"type": "text", "text": ""}, {"type": "text", "text": "answer"}]}).encode()
        with patch.object(proxy, "_open_upstream", return_value=response):
            status, content_type, _, chunks = self.request()
            self.assertEqual((status, content_type), (200, "text/event-stream"))
            output = decode(chunks)
            self.assertEqual([x["data"]["delta"]["text"] for x in output
                              if x["event"] == "content_block_delta"], ["answer"])
            self.assertEqual(output[-1]["event"], "message_stop")

    def test_nonstream_validation_precedes_publication(self):
        ok = b'{"type":"message","content":[{"type":"text","text":"ok"}]}'
        for body in [b'null', b'{', b'{}', b'{"content":[]}', b'{"content":[{}]}',
                     b'{"content":[{"type":"text","text":12}]}',
                     b'{"content":[{"type":"tool_use","input":{}}]}']:
            proxy._FLIGHTS.clear()
            with patch.object(proxy, "_forward", side_effect=[
                    (200, data, "application/json", {}) for data in (body, ok)]) as sent:
                for expected in (502, 200, 200):
                    result = proxy._forward_once("/v1/messages", b'{}', {})
                    self.assertEqual(result[0], expected)
                    if expected == 502:
                        self.assertEqual(result[3]["x-should-retry"], "false")
                        self.assertFalse(proxy._FLIGHTS)
                    else:
                        self.assertEqual(json.loads(result[1]), json.loads(ok))
                self.assertEqual(result[3]["x-fexor-replay"], "1")
                self.assertEqual(sent.call_count, 2)

    def test_nonstream_bad_owner_wakes_waiter_without_poisoning_next_call(self):
        entered, release = threading.Event(), threading.Event()
        def invalid(*args):
            entered.set()
            release.wait(3)
            return 200, b'{', "application/json", {}
        def request():
            return proxy._forward_once("/v1/messages", b'{}', {})
        with patch.object(proxy, "_forward", side_effect=invalid) as sent, ThreadPoolExecutor(2) as pool:
            owner = pool.submit(request)
            self.assertTrue(entered.wait(2))
            flight = next(iter(proxy._FLIGHTS.values()))
            waiting = threading.Event()
            wait = flight.done.wait
            def observer(timeout):
                waiting.set()
                return wait(2)
            with patch.object(flight.done, "wait", side_effect=observer):
                follower = pool.submit(request)
                self.assertTrue(waiting.wait(1))
                release.set()
                self.assertEqual(owner.result(timeout=2)[0], 502)
                self.assertEqual(follower.result(timeout=2)[0], 502)
                self.assertEqual(sent.call_count, 1)
                self.assertFalse(proxy._FLIGHTS)

    def test_network_reset_wakes_waiters(self):
        def stream():
            yield from event("message_start", {"type": "message_start", "message": {}})
            raise ConnectionResetError()
        with patch.object(proxy, "_open_upstream", return_value=FakeResponse(stream())):
            chunks = self.request()[3]
            flight = next(iter(proxy._FLIGHTS.values()))
            self.assertIn(b"event: error", b"".join(chunks))
            self.assertTrue(flight.done.is_set())
            self.assertEqual(flight.result[0], 502)
            self.assertFalse(proxy._FLIGHTS)

    def _pair_opener(self, sockets):
        class PairConnection(http.client.HTTPConnection):
            def connect(self):
                self.sock = sockets.pop(0)

        class PairHandler(proxy._RecoveringHTTPHandler):
            def http_open(self, req):
                return self.do_open(PairConnection, req)

        return proxy.build_opener(PairHandler)

    def test_early_http_error_recovered_during_broken_pipe_upload(self):
        body = b"x" * (4 * 1024 * 1024)
        for code, reply, expect_headers in (
            (
                429,
                b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 4\r\nContent-Type: application/json\r\nContent-Length: 16\r\nConnection: close\r\n\r\n{\"error\":\"slow\"}",
                {"retry-after": "4"},
            ),
            (
                504,
                b"HTTP/1.1 504 Gateway Timeout\r\nContent-Type: application/json\r\nContent-Length: 19\r\nConnection: close\r\n\r\n{\"error\":\"timeout\"}",
                {"x-should-retry": "false"},
            ),
        ):
            proxy._FLIGHTS.clear()
            c, s = socket.socketpair()
            sockets = [c]
            opener = self._pair_opener(sockets)

            def server(sock=s, payload=reply):
                try:
                    sock.recv(1024)
                    sock.sendall(payload)
                finally:
                    sock.close()

            t = threading.Thread(target=server)
            t.start()
            old_upstream = proxy.CONFIG.upstream
            proxy.CONFIG.upstream = "http://example.invalid"
            try:
                with patch.object(proxy, "_OPENER", opener):
                    status, ctype, extra, chunks = proxy._stream_forward_once(
                        "/v1/messages", body, {}, {"Read"}
                    )
                self.assertEqual(status, code)
                self.assertEqual(ctype, "application/json")
                self.assertEqual(extra, expect_headers)
                self.assertIn(b"error", b"".join(chunks))
                self.assertFalse(sockets)
                self.assertFalse(proxy._FLIGHTS)
            finally:
                proxy.CONFIG.upstream = old_upstream
                t.join(timeout=2)

    def test_pre_delivery_broken_pipe_retries_once_then_succeeds(self):
        body = b"x" * (4 * 1024 * 1024)
        sse_ok = b"".join(messages(
            event("message_start", {"type": "message_start", "message": {"id": "msg"}}),
            text_group("ok"),
            event("message_delta", {"delta": {"stop_reason": "end_turn"}}),
            event("message_stop", {"type": "message_stop"}),
        ))
        c1, s1 = socket.socketpair()
        c2, s2 = socket.socketpair()
        sockets = [c1, c2]
        opener = self._pair_opener(sockets)

        def drop_mid_upload():
            try:
                s1.recv(1024)
            finally:
                s1.close()

        def serve_ok():
            try:
                buf = b""
                while b"\r\n\r\n" not in buf:
                    chunk = s2.recv(65536)
                    if not chunk:
                        break
                    buf += chunk
                head, rest = buf.split(b"\r\n\r\n", 1)
                expected = 0
                for line in head.split(b"\r\n"):
                    if line.lower().startswith(b"content-length:"):
                        expected = int(line.split(b":", 1)[1].strip())
                remaining = expected - len(rest)
                while remaining > 0:
                    chunk = s2.recv(min(65536, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                s2.sendall(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
                    + sse_ok
                )
            finally:
                s2.close()

        t1 = threading.Thread(target=drop_mid_upload)
        t2 = threading.Thread(target=serve_ok)
        t1.start()
        t2.start()
        old_upstream = proxy.CONFIG.upstream
        proxy.CONFIG.upstream = "http://example.invalid"
        try:
            with patch.object(proxy, "_OPENER", opener), \
                    patch.object(proxy, "PRE_DELIVERY_RETRY_DELAY", 0.0):
                status, ctype, _, chunks = proxy._stream_forward_once(
                    "/v1/messages", body, {}, {"Read"}
                )
            self.assertEqual((status, ctype), (200, "text/event-stream"))
            out = decode(chunks)
            self.assertEqual(out[2]["data"]["delta"]["text"], "ok")
            self.assertFalse(sockets)
        finally:
            proxy.CONFIG.upstream = old_upstream
            t1.join(timeout=2)
            t2.join(timeout=2)

    def test_persistent_pre_delivery_and_preconnect_errors_mark_retryable(self):
        body = b"x" * (4 * 1024 * 1024)
        pairs = [socket.socketpair(), socket.socketpair()]
        sockets = [c for c, _ in pairs]
        opener = self._pair_opener(sockets)

        def drop(sock):
            try:
                sock.recv(1024)
            finally:
                sock.close()

        threads = [threading.Thread(target=drop, args=(s,)) for _, s in pairs]
        for t in threads:
            t.start()
        old_upstream = proxy.CONFIG.upstream
        proxy.CONFIG.upstream = "http://example.invalid"
        try:
            with patch.object(proxy, "_OPENER", opener), \
                    patch.object(proxy, "PRE_DELIVERY_RETRY_DELAY", 0.0):
                status, _, extra, _ = proxy._stream_forward_once(
                    "/v1/messages", body, {}, {"Read"}
                )
            self.assertEqual(status, 502)
            self.assertEqual(extra, {"x-should-retry": "true"})
            self.assertFalse(sockets)
            self.assertFalse(proxy._FLIGHTS)
        finally:
            proxy.CONFIG.upstream = old_upstream
            for t in threads:
                t.join(timeout=2)

        for exc in (
            proxy.URLError(ConnectionRefusedError(61, "refused")),
            proxy.URLError(socket.gaierror(8, "dns")),
            proxy._PreDeliveryError(BrokenPipeError(32, "Broken pipe")),
        ):
            with patch.object(proxy, "_open_upstream", side_effect=exc):
                status, _, _, extra = proxy._forward("/v1/messages", b"{}", {})
                self.assertEqual((status, extra), (502, {"x-should-retry": "true"}))
                s_status, _, s_extra, _ = self.request()
                self.assertEqual((s_status, s_extra), (502, {"x-should-retry": "true"}))

    def test_post_send_reset_and_timeout_never_retry(self):
        c, s = socket.socketpair()
        sockets = [c]
        opener = self._pair_opener(sockets)

        def close_after_full_request():
            try:
                buf = b""
                while b"{}" not in buf:
                    chunk = s.recv(4096)
                    if not chunk:
                        break
                    buf += chunk
            finally:
                s.close()

        t = threading.Thread(target=close_after_full_request)
        t.start()
        old_upstream = proxy.CONFIG.upstream
        proxy.CONFIG.upstream = "http://example.invalid"
        try:
            with patch.object(proxy, "_OPENER", opener) as mock_opener:
                status, _, extra, _ = proxy._stream_forward_once(
                    "/v1/messages", b"{}", {}, {"Read"}
                )
            self.assertEqual((status, extra), (502, {"x-should-retry": "false"}))
            self.assertFalse(sockets)
            self.assertFalse(proxy._FLIGHTS)
        finally:
            proxy.CONFIG.upstream = old_upstream
            t.join(timeout=2)

        for exc, expected_status in (
            (TimeoutError("timed out"), 504),
            (proxy.URLError(TimeoutError("timed out")), 504),
            (ConnectionResetError(54, "reset"), 502),
            (http.client.RemoteDisconnected("closed"), 502),
        ):
            with patch.object(proxy, "_OPENER") as mock_opener:
                mock_opener.open.side_effect = exc
                status, _, _, extra = proxy._forward("/v1/messages", b"{}", {})
                self.assertEqual((status, extra), (expected_status, {"x-should-retry": "false"}))
                self.assertEqual(mock_opener.open.call_count, 1)


class LoopbackIntegrationTest(unittest.TestCase):
    def test_proxy_streams_before_upstream_finishes(self):
        release_tool = threading.Event()
        upstream_requests = []
        start = b"".join(event("message_start", {"type": "message_start", "message": {"id": "msg"}}))
        finish = b"".join(messages(
            tool_group(),
            event("message_delta", {"type": "message_delta", "delta": {"stop_reason": "tool_use"}}),
            event("message_stop", {"type": "message_stop"}),
        ))

        class Upstream(proxy.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                upstream_requests.append(json.loads(self.rfile.read(int(self.headers.get("content-length", 0)))))
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("connection", "close")
                self.end_headers()
                self.close_connection = True
                self.wfile.write(start)
                self.wfile.flush()
                self.assert_release = release_tool.wait(2)
                self.wfile.write(finish)
                self.wfile.flush()

        upstream = proxy.ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        upstream_thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        upstream_thread.start()
        old_upstream = proxy.CONFIG.upstream
        old_dedup = proxy.CONFIG.dedup
        old_nudge = proxy.CONFIG.nudge
        proxy.CONFIG.upstream = f"http://127.0.0.1:{upstream.server_port}"
        proxy.CONFIG.dedup = False
        proxy.CONFIG.nudge = False
        proxy_server = proxy.ThreadingHTTPServer(("127.0.0.1", 0), proxy.Handler)
        proxy_thread = threading.Thread(target=proxy_server.serve_forever, daemon=True)
        proxy_thread.start()
        try:
            connection = http.client.HTTPConnection("127.0.0.1", proxy_server.server_port, timeout=3)
            connection.request("GET", "/health")
            health = json.loads(connection.getresponse().read())
            self.assertTrue(health["upload_recovery"])
            self.assertEqual(health["dsml_repair_version"], 2)
            connection.close()

            connection = http.client.HTTPConnection("127.0.0.1", proxy_server.server_port, timeout=3)
            connection.request("POST", "/v1/messages", json.dumps({
                "stream": True,
                "tools": [{"name": "Read", "input_schema": {"type": "object"}}],
            }))
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.read(len(start)), start)
            self.assertFalse(release_tool.is_set())
            release_tool.set()
            remaining = response.read()
            self.assertIn(b'"type": "tool_use"', remaining)
            self.assertTrue(upstream_requests[0]["stream"])
            connection.close()
        finally:
            release_tool.set()
            proxy_server.shutdown()
            proxy_server.server_close()
            upstream.shutdown()
            upstream.server_close()
            proxy.CONFIG.upstream = old_upstream
            proxy.CONFIG.dedup = old_dedup
            proxy.CONFIG.nudge = old_nudge


if __name__ == "__main__":
    unittest.main()
