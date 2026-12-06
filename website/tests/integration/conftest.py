# B6-1b: importing helpers installs the httpx hook that adds X-Internal-Key to direct
# service-port calls (see helpers.py), so every integration test file gets it, even run alone.
import helpers  # noqa: F401
