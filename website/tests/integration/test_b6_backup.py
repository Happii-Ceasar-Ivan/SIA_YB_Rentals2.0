"""B6-2b: tools/backup.ps1 and tools/restore-test.ps1 against the running TEST stack.

Takes about 30 s on the current demo data (~4.5 MB of dumps). Backs up into a temp folder under
.cache/ (never D:/yb-backups), checks the manifest, files and SHA-256, then restores that backup
into the scratch database yb_restore and expects PASS for every schema. Uses `-NoLog`, so the
restore log in docs/ only holds the real recorded runs. Skipped (with a reason) where
powershell.exe is not available: the scripts are Windows PowerShell."""
import hashlib
import shutil
import subprocess
import uuid
from pathlib import Path

import pytest

from helpers import POC

POWERSHELL = shutil.which("powershell")
pytestmark = pytest.mark.skipif(POWERSHELL is None, reason="Windows PowerShell not available")
SCRATCH_DB = "yb_restore"


def ps(*args: str, timeout: int = 170) -> subprocess.CompletedProcess:
    return subprocess.run([POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", *args],
                          cwd=POC, capture_output=True, text=True, timeout=timeout)


def scratch_db_exists() -> bool:
    r = subprocess.run(
        ["docker", "compose", "-f", str(Path(POC) / "docker-compose.yml"), "exec", "-T", "postgres", "sh", "-c",
         f"psql -X -At -U $POSTGRES_USER -d $POSTGRES_DB -c \"SELECT 1 FROM pg_database WHERE datname='{SCRATCH_DB}'\""],
        cwd=POC, capture_output=True, text=True)
    assert r.returncode == 0
    return r.stdout.strip() == "1"


def test_backup_then_restore_passes_for_every_schema():
    out = Path(POC) / ".cache" / f"backup-test-{uuid.uuid4().hex[:8]}"
    try:
        b = ps("tools/backup.ps1", "-OutDir", str(out))
        assert b.returncode == 0, f"backup.ps1 failed:\n{b.stdout[-800:]}\n{b.stderr[-800:]}"
        dirs = [d for d in out.iterdir() if d.is_dir()]
        assert len(dirs) == 1
        dest = dirs[0]

        files, rows, schemas = {}, {}, []
        for line in (dest / "MANIFEST.txt").read_text(encoding="utf-8").splitlines():
            p = line.split("\t")
            if p[0] == "SCHEMAS":
                schemas = p[1].split(",")
            elif p[0] == "FILE":
                files[p[1]] = (int(p[2]), p[3])
            elif p[0] == "ROWS":
                rows[p[1]] = int(p[2])
        # the application schemas, as in db/migrate.py ORDER (+ public holds schema_migrations)
        assert {"booking", "billing", "fleet", "rental", "customer", "notification", "reporting"} <= set(schemas)
        for s in schemas:
            assert f"{s}.dump" in files, f"no dump for schema {s}"
            assert any(t.startswith(s + ".") for t in rows), f"no row counts for schema {s}"
        assert "minio-data.tar.gz" in files
        for name, (size, sha) in files.items():
            f = dest / name
            assert f.stat().st_size == size > 0, name
            assert hashlib.sha256(f.read_bytes()).hexdigest() == sha, f"SHA-256 mismatch: {name}"

        r = ps("tools/restore-test.ps1", "-BackupDir", str(dest), "-NoLog")
        assert r.returncode == 0, f"restore-test.ps1 failed:\n{r.stdout[-1500:]}"
        for s in schemas:
            assert any(l.startswith("PASS schema " + s + " ") for l in r.stdout.splitlines()), f"no PASS for {s}"
        assert "FAIL" not in r.stdout
        assert "RESULT PASS" in r.stdout
        assert not scratch_db_exists(), "scratch database yb_restore was not dropped"
    finally:
        shutil.rmtree(out, ignore_errors=True)
