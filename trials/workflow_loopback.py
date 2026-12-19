"""Exercise the installed launcher, proxy and compiled workers with dummy credentials."""
import http.server
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
SANDBOX = ["sandbox-exec", "-p", '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))'] if sys.platform == "darwin" else []


def event(name, **data):
    return ("event: " + name + "\ndata: " + json.dumps(dict(type=name, **data)) + "\n\n").encode()


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        calls.append(req)
        seq = len(calls)
        base = dict(type="message", id="msg_test"+str(seq), role="assistant", content=[],
                    model=req["model"], stop_reason=None, stop_sequence=None,
                    usage=dict(input_tokens=100, output_tokens=0))
        code, mime = 200, "text/event-stream"
        if scenario in ("500", "twice", "blocked") and (seq == 1 or scenario == "twice"):
            code, mime = 500, "application/json"
            data = b'{"type":"error","error":{"type":"api_error","message":"fixture"}}'
        elif not req.get("stream"):
            base.update(stop_reason="end_turn", content=[dict(type="text", text="done")],
                        usage=dict(input_tokens=123, cache_read_input_tokens=50, output_tokens=2))
            data, mime = json.dumps(base).encode(), "application/json"
        else:
            data = event("message_start", message=base)
            if scenario != "reset" or seq > 1:
                data += event("content_block_start", index=0, content_block=dict(type="text", text=""))
                text = "done"
                if scenario == "dsml":
                    text += "</｜DSML｜ parameter></｜DSML｜ invoke></｜DSML｜ calls>"
                if scenario == "empty_dsml":
                    text = '</|DSML| invoke>'
                data += event("content_block_delta", index=0, delta=dict(type="text_delta", text=text))
                if scenario != "partial":
                    data += event("content_block_stop", index=0)
                    data += event("message_delta", delta=dict(stop_reason="end_turn", stop_sequence=None),
                                  usage=dict(input_tokens=0, cache_read_input_tokens=100, output_tokens=2))
                    data += event("message_stop")
        self.send_response(code)
        if scenario == "blocked":
            self.send_header("x-should-retry", "false")
        self.send_header("content-type", mime)
        self.send_header("content-length", str(len(data)))
        self.send_header("x-request-id", "req_fixture_12345678")
        self.end_headers()
        self.wfile.write(data)


def invoke(*args, error=False, compatibility=False):
    child = subprocess.run(SANDBOX + [str(ROOT / "fexor-c0de"), profile, *args], cwd=tmp,
                           env=dict(env, FEXOR_RECOVERY_MODE="compatibility" if compatibility else "conservative"),
                           capture_output=True, text=True, timeout=45)
    assert bool(child.returncode) == error, (profile, scenario, child.returncode, child.stderr[-300:])
    return {} if error else json.loads(child.stdout)


if __name__ == "__main__":
    for profile in ("refuseless", "deepseek"):
        with tempfile.TemporaryDirectory() as tmp, http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = str(sock.getsockname()[1])
            upstream = "http://127.0.0.1:" + str(server.server_port)
            env = dict(HOME=tmp, TMPDIR=tmp, PATH=os.environ["PATH"], DISABLE_TELEMETRY="1",
                       DISABLE_AUTOUPDATER="1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
                       CLAUDE_CODE_DISABLE_SESSION_MEMORY="1")
            for name, value in (("BASE_URL", upstream), ("PROXY_PORT", port), ("API_KEY", "offline-only")):
                env[profile.upper() + "_" + name] = value
            proxy = subprocess.Popen(SANDBOX + [sys.executable, str(ROOT/"refuseless-anthropic-proxy.py"),
                                    "--port", port, "--upstream", upstream, "--key-file", tmp+"/absent"],
                                    cwd=tmp, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                for _ in range(100):
                    try:
                        with socket.create_connection(("127.0.0.1", int(port)), timeout=.2):
                            break
                    except OSError:
                        time.sleep(.05)
                else:
                    raise AssertionError("Fixture proxy did not start")
                assert proxy.poll() is None
                calls, scenario = [], "workflow"
                plan = dict(version=1, id="demo", revision="test", maxAttempts=4, items=["red", "blue"],
                            steps=[dict(op="map", prompt="Return done"), dict(op="unique")])
                Path(tmp, "plan.json").write_text(json.dumps(plan))
                run = invoke("workflow", "run", "plan.json")
                assert run["items"] == ["done"] and run["started"] == 2 and len(calls) == 2
                assert run["estimatedUSD"] > 0
                assert calls[0]["system"] == calls[1]["system"]
                assert all(not r.get("tools") for r in calls)
                resumed = invoke("workflow", "resume", "plan.json")
                assert resumed["reused"] == 2 and resumed["estimatedUSD"] == 0 and len(calls) == 2
                assert invoke("workflow", "status", "plan.json")["run"]["state"] == "done"
                print(profile, "2 workers, 2 reused, zero tools", flush=True)
                scenario, calls = "history", []
                with subprocess.Popen(SANDBOX + [str(ROOT/"fexor-c0de"), profile, "-p", "--tools", "",
                                     "--strict-mcp-config", "--input-format", "stream-json",
                                     "--output-format", "stream-json", "--verbose", "--no-session-persistence"],
                                     env=dict(env, FEXOR_EARLIER_RESULTS="1"), cwd=tmp, text=True,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
                    def turn(i):
                        return json.dumps(dict(type="user", message=dict(role="user", content="test "+str(i))))+"\n"
                    proc.stdin.write(turn(1))
                    proc.stdin.flush()
                    for _ in range(150):
                        if calls:
                            break
                        time.sleep(.05)
                    time.sleep(.5)
                    out, err = proc.communicate(turn(2), timeout=20)
                    assert proc.returncode == 0, (proc.returncode, err[-200:])
                    results = [row for row in map(json.loads, out.splitlines()) if row["type"] == "result"]
                    assert [row["result"] for row in results] == ["done", "done"]
                    assert all("earlier_results" not in row for row in results)
                    assert len(calls)==2 and calls[0]["system"]==calls[1]["system"]
                    assert calls[0]["messages"]==calls[1]["messages"][:len(calls[0]["messages"])]
                    print(profile, "stream JSON unchanged, prefix stable", flush=True)
                env["FEXOR_EARLIER_RESULTS"]="1"
                answer=invoke("-p", "one answer", "--tools", "", "--strict-mcp-config", "--output-format", "json",
                              "--no-session-persistence")
                assert answer["result"]=="done" and answer["earlier_results"]==[]
                del env["FEXOR_EARLIER_RESULTS"]
                for scenario, compat, expected, error in [
                    ("reset", False, [True], True), ("500", False, [True], True),
                    ("500", True, [True, True], False), ("reset", True, [True, False], False),
                    ("dsml", False, [True], False), ("dsml", True, [True], False),
                    ("empty_dsml", True, [True], False),
                    ("partial", True, [True], True), ("blocked", True, [True], True),
                    ("twice", True, [True, True], True)]:
                    calls = []
                    result = invoke("-p", scenario+str(compat), "--tools", "", "--strict-mcp-config",
                                    "--output-format", "json", "--no-session-persistence",
                                    error=error, compatibility=compat)
                    assert [bool(r.get("stream")) for r in calls] == expected, (scenario,len(calls))
                    if not error:
                        if scenario == "dsml":
                            assert result["result"] == "done"
                        if scenario == "empty_dsml":
                            assert "Incomplete tool markup discarded" in result["result"]
                        assert "earlier_results" not in result
                        u = result["usage"]
                        assert (u["input_tokens"], u["cache_read_input_tokens"]) == (
                            (123, 50) if scenario == "reset" else (0, 100)), (scenario, u)
                    print(profile, scenario, compat, expected, "PASS", flush=True)
            finally:
                proxy.terminate()
                proxy.wait(timeout=5)
                server.shutdown()
