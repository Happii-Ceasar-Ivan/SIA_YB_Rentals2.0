"""B0-3: a fresh DB and a DB upgraded from the POC schema (poc/db/init.sql) reach the
same schema after the migrations. Uses two throwaway databases in the stack's Postgres
(yb_fresh, yb_upgraded); the main `yb` database is not touched."""
import os
import re
import subprocess

from helpers import ENV, POC

POC_INIT = POC / "db" / "baseline" / "poc_init.sql"   # frozen copy of poc/db/init.sql
DBS = ("yb_fresh", "yb_upgraded")


def compose(*args, input_text=None, env=None):
    return subprocess.run(["docker", "compose", *args], cwd=POC, input=input_text,
                          capture_output=True, text=True, env=env)


def admin_psql(db: str, sql: str | None = None, input_text: str | None = None):
    cmd = ["exec", "-T", "postgres", "psql", "-U", ENV["POSTGRES_USER"], "-d", db, "-v", "ON_ERROR_STOP=1", "-q"]
    if sql:
        cmd += ["-c", sql]
    r = compose(*cmd, input_text=input_text)
    assert r.returncode == 0, r.stderr
    return r.stdout


def migrate(db: str) -> str:
    env = {**os.environ, "POSTGRES_DB": db}       # shell env overrides .env for interpolation
    r = compose("run", "--rm", "--no-deps", "migrate", env=env)
    assert r.returncode == 0, r.stderr + r.stdout
    return r.stdout


def schema(db: str) -> str:
    r = compose("exec", "-T", "postgres", "pg_dump", "-U", ENV["POSTGRES_USER"], "--schema-only", db)
    assert r.returncode == 0, r.stderr
    lines = [l for l in r.stdout.splitlines()
             if l.strip() and not l.startswith("--") and not re.match(r"^\\(un)?restrict ", l)]
    return "\n".join(lines)


def test_fresh_and_upgraded_reach_same_schema():
    for db in DBS:
        admin_psql(ENV["POSTGRES_DB"], f"DROP DATABASE IF EXISTS {db} WITH (FORCE)")
        admin_psql(ENV["POSTGRES_DB"], f"CREATE DATABASE {db}")
    try:
        admin_psql("yb_upgraded", input_text=POC_INIT.read_text(encoding="utf-8"))
        out_fresh = migrate("yb_fresh")
        out_up = migrate("yb_upgraded")
        assert "migrate: done" in out_fresh and "migrate: done" in out_up
        fresh, upgraded = schema("yb_fresh"), schema("yb_upgraded")
        assert "no_double_booking" in fresh and "gateway_ref" in fresh
        assert "ROW LEVEL SECURITY" in fresh
        assert fresh == upgraded
        # Re-running is a no-op (every file already applied, checksums match).
        again = migrate("yb_fresh")
        assert "applied" not in again and "migrate: done" in again
        # The upgraded DB kept the POC fleet and was not seeded twice.
        n = admin_psql("yb_upgraded", "SELECT count(*) FROM booking.vehicles")
        assert "90" in n   # POC fleet 60 + 30 sample cars (booking/010), not seeded twice
    finally:
        for db in DBS:
            admin_psql(ENV["POSTGRES_DB"], f"DROP DATABASE IF EXISTS {db} WITH (FORCE)")
