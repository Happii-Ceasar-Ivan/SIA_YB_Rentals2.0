"""The gateway and customer services must not write uvicorn's access line, because it contains the
query string and name searches (`?q=<customer name>`) would land in the logs (RA 10173).
The app's own access log (path only) stays on."""
import pathlib
import re

COMPOSE = pathlib.Path(__file__).resolve().parents[2] / "docker-compose.yml"


def _command(module: str) -> str:
    m = re.search(rf"command: uvicorn {module}\.main:app[^\n]*", COMPOSE.read_text(encoding="utf-8"))
    assert m, module
    return m.group(0)


def test_services_that_receive_name_search_have_no_uvicorn_access_log():
    for module in ("gateway", "customer"):
        assert "--no-access-log" in _command(module), module


def test_access_line_drops_the_query_string():
    import logging
    from shared.logging import StripQueryFilter
    rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                            ("1.2.3.4:5", "GET", "/api/v1/x?q=Maria%20Santos", "1.1", 200), None)
    StripQueryFilter().filter(rec)
    assert "Maria" not in rec.getMessage() and "/api/v1/x" in rec.getMessage()
