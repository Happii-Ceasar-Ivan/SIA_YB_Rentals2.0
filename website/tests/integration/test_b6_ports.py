"""B6-1: only the gateway is reachable from the host in the base compose file; the test
override republishes the rest on 127.0.0.1 and turns the test drivers on.

These tests read `docker compose config` only (no running stack needed, live ports are
not checked). `config` output holds interpolated secrets, so it is parsed and only the
port / driver fields are asserted on; stdout is never put into an assert message."""
import json
import os
import subprocess

from helpers import POC

DRIVERS = ("RENTAL_TEST_DRIVER", "MOCK_GATEWAY_TEST_DRIVER")
# (service, host port, host_ip) allowed in the base file
# B6-1b: mock-gateway :8003 stays published on 127.0.0.1 (the browser opens its TEST checkout page).
ALLOWED_BASE = {("gateway", "8080", None), ("mock-gateway", "8003", "127.0.0.1"), ("mailpit", "8025", "127.0.0.1"),
                ("minio", "9000", "127.0.0.1")}


def clean_env() -> dict:
    """No COMPOSE_FILE (conftest sets it) and no driver overrides from the shell."""
    return {k: v for k, v in os.environ.items() if k not in ("COMPOSE_FILE", *DRIVERS)}


def config(*files: str, interpolate: bool = True) -> dict:
    cmd = ["docker", "compose"]
    for f in files:
        cmd += ["-f", f]
    cmd += ["config", "--format", "json"] + ([] if interpolate else ["--no-interpolate"])
    r = subprocess.run(cmd, cwd=POC, env=clean_env(), capture_output=True, text=True)
    assert r.returncode == 0, f"docker compose config failed (exit {r.returncode})"
    return json.loads(r.stdout)


def published(cfg: dict) -> set:
    return {(name, str(p.get("published")), p.get("host_ip"))
            for name, svc in cfg["services"].items() for p in (svc.get("ports") or [])}


def drivers(cfg: dict) -> dict:
    out = {}
    for svc in cfg["services"].values():
        env = svc.get("environment") or {}
        out.update({k: env[k] for k in DRIVERS if k in env})
    return out


def test_base_publishes_only_gateway_and_browser_ports():
    ports = published(config("docker-compose.yml", interpolate=False))
    assert ports == ALLOWED_BASE
    host_ports = {p for _, p, _ in ports}
    for closed in ("5432", "6379", "5672", "15672", "9001", *(f"80{n:02d}" for n in range(1, 10) if n != 3)):
        assert closed not in host_ports, closed
    # only the gateway listens on all interfaces
    assert {(s, ip) for s, _, ip in ports if ip is None} == {("gateway", None)}


def test_base_test_drivers_default_off():
    assert drivers(config("docker-compose.yml")) == {"RENTAL_TEST_DRIVER": "0", "MOCK_GATEWAY_TEST_DRIVER": "0"}


def test_test_override_republishes_ports_and_turns_drivers_on():
    cfg = config("docker-compose.yml", "docker-compose.test.yml")
    assert drivers(cfg) == {"RENTAL_TEST_DRIVER": "1", "MOCK_GATEWAY_TEST_DRIVER": "1"}
    ports = published(cfg)
    expected = {("postgres", "5432"), ("redis", "6379"), ("rabbitmq", "5672"), ("rabbitmq", "15672"),
                ("booking", "8001"), ("billing", "8002"), ("mock-gateway", "8003"), ("notification", "8004"),
                ("customer", "8005"), ("fleet", "8006"), ("rental", "8007"), ("reporting", "8008"),
                ("minio", "9000"), ("minio", "9001")}
    for svc, port in expected:
        assert (svc, port, "127.0.0.1") in ports, (svc, port)
    # nothing besides the gateway is bound to all interfaces, and no host port is published twice
    assert {(s, ip) for s, _, ip in ports if ip is None} == {("gateway", None)}
    host_ports = [p for _, p, _ in ports]
    assert len(host_ports) == len(set(host_ports))
