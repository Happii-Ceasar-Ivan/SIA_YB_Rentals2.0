import os
import sys
from pathlib import Path

POC_DIR = str(Path(__file__).resolve().parent.parent)
if POC_DIR not in sys.path:
    sys.path.insert(0, POC_DIR)

# B6: every `docker compose ...` the tests run uses base + the test-only override
# (service/DB/broker ports on 127.0.0.1, test drivers on). os.pathsep is ';' on Windows.
os.environ.setdefault("COMPOSE_FILE", os.pathsep.join(
    str(Path(POC_DIR) / f) for f in ("docker-compose.yml", "docker-compose.test.yml")))


def _unhealthy_services() -> list[str]:
    """Compose services that are not running, or whose healthcheck is failing. `migrate` runs once and exits."""
    import subprocess
    out = subprocess.run(["docker", "compose", "ps", "-a", "--format", "{{.Service}}|{{.State}}|{{.Health}}"],
                         cwd=POC_DIR, capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        return [f"docker compose ps failed: {out.stderr.strip()[:200]}"]
    bad = []
    for line in out.stdout.splitlines():
        service, _, rest = line.partition("|")
        state, _, health = rest.partition("|")
        if service == "migrate":
            continue
        if state != "running" or health in ("unhealthy", "starting"):
            bad.append(f"{service}: {state} {health}".strip())
    return bad


def pytest_collection_finish(session):
    """Fail fast when the Docker stack is down, instead of 100+ 'Server disconnected' errors (B7 debugging).
    Only when integration tests were collected; unit-test runs on the host need no stack."""
    if not any("integration" in Path(str(i.fspath)).parts for i in session.items):
        return
    import time
    import pytest
    bad = _unhealthy_services()
    for _ in range(12):                       # a stack that was just started may still be settling: wait up to ~60 s
        if not bad:
            return
        time.sleep(5)
        bad = _unhealthy_services()
    pytest.exit("Docker stack is not healthy (run tools/test-stack.ps1): " + "; ".join(bad), returncode=3)
