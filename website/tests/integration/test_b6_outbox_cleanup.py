"""B6-7b: the running relays clean their outbox. Retention is the real default (7 days); the test stack only
shortens the cleanup INTERVAL (OUTBOX_CLEANUP_INTERVAL_SECONDS=3 in docker-compose.test.yml), and these rows
are backdated by the admin, so no other test's outbox evidence is touched.

Published 8 days ago -> deleted; published 6 days ago -> kept. An unpublished row cannot be kept unpublished
next to a live relay (it would be published), so "never deleted while unpublished" is proven as the service
role in test_db_security.py::test_role_can_delete_only_published_outbox_rows."""
import time
import uuid

import pytest

from helpers import psql

RELAYED = ("booking", "billing", "fleet", "rental", "customer")


def _count(schema, mid) -> int:
    return int(psql(f"SELECT count(*) FROM {schema}.outbox WHERE message_id = '{mid}'"))


@pytest.mark.parametrize("schema", RELAYED)
def test_relay_deletes_published_rows_older_than_the_retention_and_keeps_younger_ones(schema):
    tag = uuid.uuid4().hex
    old, young = f"cleanup-old-{tag}", f"cleanup-young-{tag}"
    psql(f"""INSERT INTO {schema}.outbox (routing_key, payload, message_id, created_at, published_at) VALUES
             ('test.cleanup', '{{}}', '{old}', now() - interval '9 days', now() - interval '8 days'),
             ('test.cleanup', '{{}}', '{young}', now() - interval '7 days', now() - interval '6 days')""")
    deadline = time.monotonic() + 30
    while _count(schema, old) and time.monotonic() < deadline:
        time.sleep(0.5)
    try:
        assert _count(schema, old) == 0, f"{schema}: the 8-day-old published row was not cleaned up"
        time.sleep(4)                                    # at least one more cleanup pass
        assert _count(schema, young) == 1, f"{schema}: a row inside the retention was deleted"
    finally:
        psql(f"DELETE FROM {schema}.outbox WHERE message_id = '{young}'")   # admin tidy-up
