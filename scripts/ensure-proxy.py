"""Start a matching local proxy without disrupting older Fexor sessions."""
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import time


class OlderProxy(SystemExit):
    """Matching provider and protocol, but an incompatible response parser."""


def ready(port: int, upstream: str) -> bool:
    # Windows can take about two seconds to report WSAECONNREFUSED for
    # an unused port. A one-second timeout incorrectly rejects a cold launch.
    local = http.client.HTTPConnection("127.0.0.1", port, timeout=4 if os.name == "nt" else 1)
    try:
        local.request("GET", "/health")
        response = local.getresponse()
        status = json.loads(response.read(8192))
        if not (response.status == 200 and isinstance(status, dict)
                and status.get("fexor_protocol") == 2 and status.get("ok")
                and status.get("dedup") and status.get("upstream") == upstream.rstrip("/")):
            raise SystemExit(f"Port {port} has a different proxy. Choose another profile port.")
        if status.get("dsml_repair_version", 0) != 2 or not status.get("request_reference"):
            raise OlderProxy(f"Older proxy on port {port}. Restart it after active requests finish or choose a free profile port.")
        return True
    except ConnectionRefusedError:
        return False
    except (OSError, ValueError, http.client.HTTPException):
        raise SystemExit(f"Cannot verify the proxy on port {port}.")
    finally:
        local.close()


def ensure(port: str, upstream: str, key_path: str, config: str) -> None:
    if ready(int(port), upstream):
        return
    script = Path(__file__).resolve().parents[1] / "refuseless-anthropic-proxy.py"
    directory = Path(config)
    directory.mkdir(parents=True, exist_ok=True)
    args = [sys.executable, str(script), "--port", port, "--upstream", upstream,
            "--key-file", key_path, "--log", str(directory / "dsml-proxy.log")]
    # Only inherit runtime settings. Provider authentication comes from the
    # Messages request, or the existing profile file when appropriate.
    keep = {"PATH", "HOME", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE",
            "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTPS_PROXY", "NO_PROXY",
            "REFUSELESS_PROXY_DEDUP_TTL", "REFUSELESS_UPSTREAM_TIMEOUT"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    flags = (subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
             if os.name == "nt" else 0)
    with (directory / "dsml-proxy.out").open("ab") as log:
        child = subprocess.Popen(args, env=env, cwd=directory, stdin=subprocess.DEVNULL,
                                 stdout=log, stderr=log, start_new_session=os.name != "nt",
                                 creationflags=flags)
    for _ in range(80):
        time.sleep(0.1)
        if ready(int(port), upstream):
            return
        if child.poll() is not None:
            break
    raise SystemExit(f"Proxy did not start on port {port}.")


def main() -> None:
    port, upstream, key_path, config, *options = sys.argv[1:]
    select = options == ["--select-port"]
    try:
        ensure(port, upstream, key_path, config)
    except OlderProxy:
        # Keep the same alternate across launches, so concurrent clients share
        # one replay window. Never redirect a custom port or another service.
        alternate = {"18788": "18790", "18789": "18791"}.get(port)
        if not select or not alternate or os.environ.get("REFUSELESS_PROXY_PORT" if port == "18788" else "DEEPSEEK_PROXY_PORT"):
            raise
        ensure(alternate, upstream, key_path, config)
        print(f"Older Fexor proxy on {port} left running. Using {alternate} with a separate replay cache.", file=sys.stderr)
        port = alternate
    if select:
        print(int(port))


if __name__ == "__main__":
    main()
