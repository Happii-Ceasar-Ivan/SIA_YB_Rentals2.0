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
