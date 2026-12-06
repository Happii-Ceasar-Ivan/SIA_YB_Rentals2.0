# YB Rentals website: B6 results (2026-12-06)

All numbers below come from files in this repo. Nothing is estimated.

## Environment
- Windows 11 Home 10.0.22631, AMD Ryzen 5 5500U (12 logical CPUs), Docker Desktop with Docker server 29.9.3, host Python 3.14.5 (load script), services in Python 3.12 containers.
- Stack: `docker-compose.yml` + `docker-compose.test.yml` (`tools/test-stack.ps1 -Build`), local Docker Compose (D-10), plain HTTP. All 15 containers healthy before the runs (rental-scheduler and minio have no healthcheck).
- Base commit `3ba17d9`, B6 work uncommitted.

## Tests
| Run | Result | File |
|---|---|---|
| Full suite (unit + integration), after all B6 changes | **636 passed, 0 failed**, 49 min 42 s | `.cache/b6_final_full_run1.txt` |
| Earlier baseline (before the later B6 changes) | 423 passed, 1 failed, 43 min 50 s | `.cache/b6_full_run1.txt` |

- The baseline failure was `test_tracing`: Docker 29.9.3 has a bug where `docker compose logs --since` returns nothing here. The test now uses `--tail 300`. It passes in the final run.
- An earlier start of the final run was stopped on purpose (rate-limit work); it is kept as `.cache/b6_final_run1_interrupted_for_ratelimit_work.txt` and is not counted.
- **Deviation from sprint row B6-3:** the row asks for three full runs. By the user's decision there was ONE full run plus THREE load runs. A second full run was not needed because the first had no failure.

## Load and latency (3 runs, `tests/load/run_load.py --runs 3`)
Method: the script calls the booking service directly on `http://127.0.0.1:8001` (test stack publishes it), not through the gateway and not through `localhost`. The test hook adds `X-Internal-Key`. Raw files: `results/load_run_{1,2,3}.json`, `results/load_summary.json`.

| Check | Target (SRS) | Run 1 | Run 2 | Run 3 | Median of runs | Verdict |
|---|---|---|---|---|---|---|
| NFR-PERF-001 availability p95, 20 concurrent, 200 requests (TC-05) | < 500 ms | 1396.37 ms | 1019.54 ms | 1116.28 ms | **1116.28 ms** | **FAIL** |
| NFR-PERF-002 internal call booking->billing p95 (TC-11) | < 50 ms | 6.45 ms | 6.99 ms | 9.30 ms | **6.99 ms** | PASS |
| TC-02 50 concurrent bookings, one vehicle/window | exactly 1x201, 49x409, 1 DB row | 1/49/0, 1 row | 1/49/0, 1 row | 1/49/0, 1 row | | PASS (3 of 3) |
| NFR-PERF-003 webhook processed within 60 s | 99% | not measured as a latency distribution in B6 | | | | functional webhook tests pass (TC-06 and B3 tests in the full run) |

TC-05 detail (p50 / p95 / p99 / max, ms): run 1 322.94 / 1396.37 / 2134.38 / 3464.68; run 2 335.05 / 1019.54 / 1995.04 / 3052.98; run 3 325.89 / 1116.28 / 1484.64 / 2044.20. Errors: 0 in every run.

**NFR-PERF-001 stays a FAIL.** The median is about 325 ms but the tail is long, so p95 is over 1 s. The POC measured 686 ms on the same kind of machine; the website is slower than the POC, probably because every call now checks the internal key and each service logs and traces more. This was not investigated further in B6 (no profiling done), so the cause is a guess. Windows/Docker Desktop networking is a known contributor but is not proven here. D-30 already accepts this FAIL for the course (B2 measured 843 ms; no availability cache, no Linux re-measure), but the B6 figure is higher than the B2 one (1116 ms vs 843 ms), so the stack got slower. Whether to tune it in B7 is the owner's call.

## Restore
Real restore test (`tools/restore-test.ps1`): 9.4 s for the restore, 14.0 s total. Log: `docs/website/security/backup-restore-log.md`. `D:\yb-backups` holds personal data: delete or encrypt it when done.

## Dependencies
pip-audit: 0 findings after the pins (PyJWT 2.15.0, cryptography 50.0.0, fastapi 0.133.0, starlette 1.10.0). The CI workflow `.github/workflows/ci.yml` has never run on GitHub; it needs a push.

## Open items
- NFR-PERF-001 FAIL (above); NFR-PERF-003 latency distribution not measured.
- Proxy peer address needs a trusted-proxy setting before any shared deployment; rate limits are fixed windows; staff sessions depend on one Redis (gateway fails closed with 503).
- Data export and deletion requests (B7); retention figures are PROPOSED.
- `mask_error` also masks dates; rows written before B6 are not masked.
- `docker compose logs --since` is broken in Docker 29.9.3 (tests use `--tail`).
