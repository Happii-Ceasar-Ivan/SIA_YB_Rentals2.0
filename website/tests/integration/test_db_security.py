"""B0-3 database security: per-service least-privilege roles, forced RLS on every table,
customer-scoped reservations policy, POC integrity constraints intact.
Runs psql inside the postgres container as each service role (password from .env)."""
import subprocess
import uuid

import pytest
from helpers import ENV, POC, psql

SCHEMAS = ("booking", "billing", "notification")
ROLE_ENV = {"booking_svc": "BOOKING_DB_PASSWORD", "billing_svc": "BILLING_DB_PASSWORD",
            "notification_svc": "NOTIFICATION_DB_PASSWORD", "customer_svc": "CUSTOMER_DB_PASSWORD",
            "fleet_svc": "FLEET_DB_PASSWORD", "rental_svc": "RENTAL_DB_PASSWORD",
            "reporting_svc": "REPORTING_DB_PASSWORD"}


def as_role(role: str, sql: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["docker", "compose", "exec", "-T", "-e", f"PGPASSWORD={ENV[ROLE_ENV[role]]}", "postgres",
         "psql", "-h", "localhost", "-U", role, "-d", ENV["POSTGRES_DB"], "-v", "ON_ERROR_STOP=1",
         "-tAc", sql],
        cwd=POC, capture_output=True, text=True)


def ok(role, sql) -> str:
    r = as_role(role, sql)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def denied(role, sql):
    r = as_role(role, sql)
    assert r.returncode != 0 and "permission denied" in r.stderr, (r.stdout, r.stderr)


def test_rls_enabled_and_forced_on_every_table():
    rows = psql("""SELECT n.nspname || '.' || c.relname || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity
                   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE c.relkind = 'r' AND n.nspname IN ('booking','billing','notification')
                   ORDER BY 1""").splitlines()
    assert len(rows) == 16, rows   # booking 5, billing 6 (B3: + invoice_lines, refunds), notification 5 (B5: + emails)
    assert all(r.endswith(":true:true") for r in rows), rows


def test_service_roles_are_not_privileged():
    out = psql("""SELECT string_agg(rolname || ':' || rolsuper || rolcreaterole || rolcreatedb || rolbypassrls, ',' ORDER BY rolname)
                  FROM pg_roles WHERE rolname LIKE '%\\_svc'""")
    assert out == ("billing_svc:falsefalsefalsefalse,booking_svc:falsefalsefalsefalse,"
                   "customer_svc:falsefalsefalsefalse,fleet_svc:falsefalsefalsefalse,"
                   "notification_svc:falsefalsefalsefalse,rental_svc:falsefalsefalsefalse,"
                   "reporting_svc:falsefalsefalsefalse")   # B1 customer_svc, B2 fleet_svc, B4 rental_svc, B5 reporting_svc


@pytest.mark.parametrize("role,other", [("booking_svc", "billing.invoices"),
                                        ("booking_svc", "notification.deliveries"),
                                        ("billing_svc", "booking.reservations"),
                                        ("notification_svc", "billing.payments"),
                                        ("fleet_svc", "booking.reservations"),
                                        ("fleet_svc", "customer.users"),
                                        ("booking_svc", "fleet.rate_card"),
                                        ("booking_svc", "fleet.branch_rates"),
                                        ("customer_svc", "fleet.branches"),
                                        ("fleet_svc", "booking.vehicles"),
                                        ("booking_svc", "fleet.vehicles")])
def test_service_cannot_read_other_schemas(role, other):
    denied(role, f"SELECT count(*) FROM {other}")


@pytest.mark.parametrize("role,sql", [
    ("booking_svc", "DELETE FROM booking.reservations WHERE false"),
    ("booking_svc", "TRUNCATE booking.idempotency_keys"),
    ("booking_svc", "CREATE TABLE booking.evil (id int)"),
    ("booking_svc", "CREATE TABLE public.evil (id int)"),
    ("booking_svc", "ALTER TABLE booking.reservations DROP CONSTRAINT no_double_booking"),
    ("booking_svc", "UPDATE booking.audit_log SET action = 'x' WHERE false"),
    ("billing_svc", "UPDATE billing.payments SET amount = 0 WHERE false"),
    ("billing_svc", "DELETE FROM billing.payments WHERE false"),
    ("billing_svc", "ALTER TABLE billing.payments DROP CONSTRAINT payments_gateway_ref_key"),
    ("notification_svc", "DELETE FROM notification.failures WHERE false"),
    ("fleet_svc", "UPDATE fleet.rate_card SET daily_rate = 1 WHERE false"),      # B2: read-only card
    ("fleet_svc", "UPDATE fleet.branch_rates SET daily_rate = 1 WHERE false"),   # B7: read-only too
    ("fleet_svc", "DELETE FROM fleet.branch_rates WHERE false"),                 # B7-2: append-only, no DELETE
    ("fleet_svc", "UPDATE fleet.dropoff_fees SET fee = 1 WHERE false"),         # B7X-1: append-only, no UPDATE
    ("fleet_svc", "DELETE FROM fleet.dropoff_fees WHERE false"),                 # ... and no DELETE
    ("fleet_svc", "DELETE FROM fleet.branches WHERE false"),
    ("fleet_svc", "UPDATE fleet.audit_log SET action = 'x' WHERE false"),
])
def test_service_cannot_delete_truncate_or_change_schema(role, sql):
    r = as_role(role, sql)
    assert r.returncode != 0 and ("permission denied" in r.stderr or "must be owner" in r.stderr), r.stderr


MANILA_TODAY = "(now() AT TIME ZONE 'Asia/Manila')::date"
RATE_INSERT = ("INSERT INTO fleet.branch_rates (branch, vehicle_class, effective_from, daily_rate, overdue_hourly_rate) "
               "VALUES ('QC', 'PREMIUM_VAN', {d}, 3600, 450)")


@pytest.mark.parametrize("d", ["'2020-01-01'", "'2026-12-01'", MANILA_TODAY])
def test_branch_rates_insert_refused_for_past_and_today(d):
    """B7-2: fleet_svc may INSERT a rate row only for a date after today (Asia/Manila), by RLS."""
    r = as_role("fleet_svc", "BEGIN; " + RATE_INSERT.format(d=d) + "; ROLLBACK;")
    assert r.returncode != 0 and "row-level security" in r.stderr, (d, r.stdout, r.stderr)


def test_branch_rates_insert_allowed_for_a_future_date():
    out = ok("fleet_svc", "BEGIN; " + RATE_INSERT.format(d=f"{MANILA_TODAY} + 5") + "; ROLLBACK;")
    assert "INSERT 0 1" in out, out


FEE_INSERT = ("INSERT INTO fleet.dropoff_fees (branch_a, branch_b, effective_from, fee) "
              "VALUES ('MKT', 'QC', {d}, {fee})")


@pytest.mark.parametrize("d", ["'2020-01-01'", "'2026-12-01'", MANILA_TODAY])
def test_dropoff_fees_insert_refused_for_past_and_today(d):
    """B7X-1: fleet_svc may INSERT a drop-off fee row only for a date after today (Asia/Manila), by RLS."""
    r = as_role("fleet_svc", "BEGIN; " + FEE_INSERT.format(d=d, fee=500) + "; ROLLBACK;")
    assert r.returncode != 0 and "row-level security" in r.stderr, (d, r.stdout, r.stderr)


def test_dropoff_fees_insert_allowed_for_a_future_date():
    day = f"{MANILA_TODAY} + 5"
    try:
        out = ok("fleet_svc", FEE_INSERT.format(d=day, fee=500))
        assert "INSERT 0 1" in out, out
    finally:
        psql(f"DELETE FROM fleet.dropoff_fees WHERE effective_from = {day}")


def test_dropoff_fees_future_insert_with_null_fee_refused():
    r = as_role("fleet_svc", "BEGIN; " + FEE_INSERT.format(d=f"{MANILA_TODAY} + 5", fee="NULL") + "; ROLLBACK;")
    assert r.returncode != 0 and "row-level security" in r.stderr, (r.stdout, r.stderr)


def test_service_cannot_disable_rls():
    r = as_role("booking_svc", "ALTER TABLE booking.reservations DISABLE ROW LEVEL SECURITY")
    assert r.returncode != 0 and "must be owner" in r.stderr


def test_customer_scope_policy_limits_reservations():
    total = int(ok("booking_svc", "SELECT count(*) FROM booking.reservations"))
    assert total > 0
    seed = ok("booking_svc", "SELECT customer_id FROM booking.reservations WHERE customer_id LIKE 'seed-%' LIMIT 1")
    scoped = ok("booking_svc", f"BEGIN; SET LOCAL app.customer_id = '{seed}'; "
                               "SELECT count(*) FROM booking.reservations; COMMIT;").splitlines()
    assert "1" in scoped, scoped          # only that customer's row(s)
    other = ok("booking_svc", "BEGIN; SET LOCAL app.customer_id = 'nobody-xyz'; "
                              "SELECT count(*) FROM booking.reservations; COMMIT;").splitlines()
    assert "0" in other, other
    # Writing a row for another customer while scoped is refused by WITH CHECK.
    r = as_role("booking_svc", "BEGIN; SET LOCAL app.customer_id = 'cust-a'; "
                "INSERT INTO booking.reservations (vehicle_id, customer_id, start_at, end_at, amount) "
                "VALUES (1, 'cust-b', '2099-01-01', '2099-01-02', 1); ROLLBACK;")
    assert r.returncode != 0 and "row-level security" in r.stderr, r.stderr


def test_integrity_constraints_still_there():
    out = psql("""SELECT string_agg(conname || ':' || contype::text, ',' ORDER BY conname) FROM pg_constraint
                  WHERE conname IN ('no_double_booking', 'payments_gateway_ref_key', 'invoices_reservation_kind_key')""")
    assert out == "invoices_reservation_kind_key:u,no_double_booking:x,payments_gateway_ref_key:u"


# ---- B1: customer schema -------------------------------------------------------------------
def test_customer_schema_rls_forced_on_every_table():
    rows = psql("""SELECT c.relname || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity
                   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE c.relkind = 'r' AND n.nspname = 'customer' ORDER BY 1""").splitlines()
    assert len(rows) == 9, rows   # users, profiles, licences, consents, refresh_tokens, password_resets, audit_log, outbox, deletion_requests (B7-6b)
    assert all(r.endswith(":true:true") for r in rows), rows


@pytest.mark.parametrize("role,sql", [
    ("customer_svc", "SELECT count(*) FROM booking.reservations"),
    ("customer_svc", "SELECT count(*) FROM billing.invoices"),
    ("booking_svc", "SELECT count(*) FROM customer.users"),
    ("billing_svc", "SELECT count(*) FROM customer.licences"),
    ("notification_svc", "SELECT count(*) FROM customer.profiles"),
])
def test_customer_schema_isolated_from_other_services(role, sql):
    denied(role, sql)


@pytest.mark.parametrize("sql", [
    "DELETE FROM customer.users WHERE false",
    "TRUNCATE customer.refresh_tokens",
    "UPDATE customer.consents SET granted = false WHERE false",
    "DELETE FROM customer.consents WHERE false",
    "UPDATE customer.audit_log SET action = 'x' WHERE false",
    "CREATE TABLE customer.evil (id int)",
    "ALTER TABLE customer.licences DISABLE ROW LEVEL SECURITY",
])
def test_customer_svc_cannot_delete_or_rewrite_history(sql):
    r = as_role("customer_svc", sql)
    assert r.returncode != 0 and ("permission denied" in r.stderr or "must be owner" in r.stderr), r.stderr


def test_customer_scope_policy_limits_licences_and_profiles():
    for table in ("customer.licences", "customer.profiles"):
        n = ok("customer_svc", f"BEGIN; SET LOCAL app.customer_id = 'nobody-xyz'; "
                               f"SELECT count(*) FROM {table}; COMMIT;").splitlines()
        assert "0" in n, (table, n)


def test_invoices_customer_scope_policy():
    n = ok("billing_svc", "BEGIN; SET LOCAL app.customer_id = 'nobody-xyz'; "
                          "SELECT count(*) FROM billing.invoices; COMMIT;").splitlines()
    assert "0" in n, n


def test_fleet_schema_rls_forced_on_every_table():
    rows = psql("""SELECT c.relname || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity
                   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE c.relkind = 'r' AND n.nspname = 'fleet' ORDER BY 1""").splitlines()
    assert len(rows) == 9, rows   # + fleet.vehicles (D-26), B4: + maintenance_records, B7: + branch_rates
    assert all(r.endswith(":true:true") for r in rows), rows


def test_b2_integrity_constraints():
    """Branch codes and vehicle status are enforced by the database, not only the API."""
    names = psql("""SELECT string_agg(DISTINCT conname, ',' ORDER BY conname) FROM pg_constraint
                    WHERE conname IN ('vehicles_branch_code','vehicles_status_check','reservations_return_branch_code',
                                      'users_branch_code','invoices_branch_code','no_double_booking')""")
    assert names == ("invoices_branch_code,no_double_booking,reservations_return_branch_code,"
                     "users_branch_code,vehicles_branch_code,vehicles_status_check")
    denied_ = as_role("booking_svc", "UPDATE booking.vehicles SET branch = 'Makati' WHERE id = 1")
    assert denied_.returncode != 0 and "vehicles_branch_code" in denied_.stderr


def test_rental_schema_rls_forced_and_least_privilege():
    """B4: every rental table has forced RLS; photos, reports, audit and job runs are append-only."""
    rows = psql("""SELECT c.relname || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity
                   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE c.relkind = 'r' AND n.nspname = 'rental' ORDER BY 1""").splitlines()
    assert len(rows) == 7, rows
    assert all(r.endswith(":true:true") for r in rows), rows
    for sql in ("UPDATE rental.photos SET angle = 'REAR' WHERE false",
                "DELETE FROM rental.damage_reports WHERE false",
                "UPDATE rental.job_runs SET result = '{}' WHERE false",
                "DELETE FROM rental.audit_log WHERE false",
                "DELETE FROM rental.rentals WHERE false",
                "SELECT count(*) FROM booking.reservations",
                "SELECT count(*) FROM customer.licences",
                "SELECT count(*) FROM billing.invoices"):
        r = as_role("rental_svc", sql + ";")
        assert r.returncode != 0 and "permission denied" in r.stderr, (sql, r.stderr)


def test_reporting_schema_rls_forced_and_least_privilege():
    """B5: the read model has forced RLS everywhere, its audit log is append-only, and the service role reaches
    no other service's schema (it is filled from events only)."""
    rows = psql("""SELECT c.relname || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity
                   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE c.relkind = 'r' AND n.nspname = 'reporting' ORDER BY 1""").splitlines()
    assert len(rows) == 8, rows      # B5: 7 + voided_invoices (review fix)
    assert all(r.endswith(":true:true") for r in rows), rows
    for sql in ("UPDATE reporting.audit_log SET actor = 'x' WHERE false",
                "DELETE FROM reporting.audit_log WHERE false",
                "SELECT count(*) FROM booking.reservations",
                "SELECT count(*) FROM billing.payments",
                "SELECT count(*) FROM rental.rentals",
                "SELECT count(*) FROM fleet.vehicles",
                "SELECT count(*) FROM customer.licences",
                "SELECT count(*) FROM notification.emails"):
        r = as_role("reporting_svc", sql + ";")
        assert r.returncode != 0 and "permission denied" in r.stderr, (sql, r.stderr)
    assert as_role("reporting_svc", "SELECT count(*) FROM reporting.payments;").returncode == 0
    # notification: the email log is its own; nobody else can read or write it
    assert as_role("notification_svc", "SELECT count(*) FROM notification.emails;").returncode == 0
    for role in ("booking_svc", "billing_svc", "rental_svc"):
        r = as_role(role, "SELECT count(*) FROM notification.emails;")
        assert r.returncode != 0 and "permission denied" in r.stderr, role
    r = as_role("notification_svc", "DELETE FROM notification.emails WHERE false;")
    assert r.returncode != 0 and "permission denied" in r.stderr


# ---- B6-7b: outbox cleanup. DELETE on the outbox only, and only published rows --------------
RELAYED = ("booking", "billing", "fleet", "rental", "customer")      # the services with an outbox relay (shared/outbox.LOCK_IDS)


def _lines(out: str) -> list[str]:
    tags = ("BEGIN", "INSERT", "DELETE", "ROLLBACK", "COMMIT", "SET")
    return [l for l in out.splitlines() if l and not l.startswith(tags)]


@pytest.mark.parametrize("schema", RELAYED)
def test_role_can_delete_only_published_outbox_rows(schema):
    """As the service role, in one transaction that is rolled back (so the live relay never sees the rows):
    an old UNPUBLISHED row survives the relay's own cleanup SQL AND a direct DELETE by id; an old published
    row is removed by the cleanup."""
    from shared.outbox import CLEANUP_BATCH, cleanup_sql
    tag = uuid.uuid4().hex
    cleanup = cleanup_sql(schema).replace("$1", str(7 * 86400)).replace("$2", str(CLEANUP_BATCH))
    out = ok(f"{schema}_svc", f"""BEGIN;
        INSERT INTO {schema}.outbox (routing_key, payload, message_id, created_at)
          VALUES ('test.cleanup', '{{}}', 'unpub-{tag}', now() - interval '30 days');
        INSERT INTO {schema}.outbox (routing_key, payload, message_id, created_at, published_at)
          VALUES ('test.cleanup', '{{}}', 'pub-{tag}', now() - interval '30 days', now() - interval '8 days');
        {cleanup};
        DELETE FROM {schema}.outbox WHERE message_id = 'unpub-{tag}';
        DELETE FROM {schema}.outbox WHERE published_at IS NULL AND message_id LIKE '%{tag}';
        SELECT string_agg(message_id, ',' ORDER BY message_id) FROM {schema}.outbox WHERE message_id LIKE '%{tag}';
        ROLLBACK;""")
    assert _lines(out) == [f"unpub-{tag}"], out


@pytest.mark.parametrize("schema", RELAYED)
def test_outbox_is_the_only_deletable_table_and_truncate_stays_denied(schema):
    role = f"{schema}_svc"
    deletable = psql(f"""SELECT coalesce(string_agg(n.nspname || '.' || c.relname, ',' ORDER BY 1), '')
                         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                         WHERE c.relkind = 'r' AND n.nspname IN ('booking','billing','fleet','rental','customer',
                                                                 'notification','reporting')
                           AND has_table_privilege('{role}', c.oid, 'DELETE')""")
    expected = {f"{schema}.outbox"}
    if schema == "customer":     # B7-6b: only the erasure of a deleted customer's own rows (RESTRICTIVE policies, see below)
        expected |= {"customer.profiles", "customer.licences", "customer.refresh_tokens", "customer.password_resets"}
    assert set(deletable.split(",")) == expected, deletable    # audit_log, consents, payments, invoices, rentals ...: no DELETE
    r = as_role(role, f"TRUNCATE {schema}.outbox")
    assert r.returncode != 0 and "permission denied" in r.stderr, r.stderr
    # the delete policy is RESTRICTIVE (ANDed with the FOR ALL policy) and checks published_at
    pol = psql(f"""SELECT permissive || ':' || cmd || ':' || qual FROM pg_policies
                   WHERE schemaname = '{schema}' AND tablename = 'outbox' AND policyname = '{schema}_svc_delete_published_only'""")
    assert pol == "RESTRICTIVE:DELETE:(published_at IS NOT NULL)", pol


def test_unrelayed_outboxes_stay_without_delete():
    """notification writes nothing to its outbox (no relay): no DELETE was granted there. (The customer outbox became
    a relayed one with the B6 staff-change alert: it is covered by RELAYED above.)"""
    for role, table in (("notification_svc", "notification.outbox"),):
        assert psql(f"SELECT has_table_privilege('{role}', '{table}', 'DELETE')") == "f", role


# ---- B7-6b: customer erasure. DELETE only on the rows of a DELETED user ----------------------
ERASED = ("profiles", "licences", "refresh_tokens", "password_resets")


@pytest.mark.parametrize("table", ERASED)
def test_customer_svc_delete_touches_no_row_of_a_live_user(table):
    out = ok("customer_svc", f"BEGIN; DELETE FROM customer.{table} WHERE user_id IN "
                             f"(SELECT id FROM customer.users WHERE status <> 'DELETED'); ROLLBACK;")
    assert "DELETE 0" in out.splitlines(), out


@pytest.mark.parametrize("table", ERASED)
def test_erasure_delete_policy_is_restrictive(table):
    pol = psql(f"""SELECT permissive || ':' || cmd FROM pg_policies WHERE schemaname = 'customer'
                   AND tablename = '{table}' AND policyname = '{table}_delete_deleted_user_only'""")
    assert pol == "RESTRICTIVE:DELETE", pol


def test_customer_svc_still_append_only_on_consents_and_audit_log():
    for sql in ("DELETE FROM customer.audit_log WHERE false", "UPDATE customer.audit_log SET action = 'x' WHERE false",
                "DELETE FROM customer.consents WHERE false", "UPDATE customer.consents SET granted = false WHERE false",
                "DELETE FROM customer.users WHERE false", "DELETE FROM customer.deletion_requests WHERE false",
                "TRUNCATE customer.profiles"):
        r = as_role("customer_svc", sql)
        assert r.returncode != 0 and "permission denied" in r.stderr, (sql, r.stderr)


def test_deletion_requests_has_forced_rls_and_the_deleted_status_exists():
    assert psql("SELECT relrowsecurity || ':' || relforcerowsecurity FROM pg_class "
                "WHERE oid = 'customer.deletion_requests'::regclass") == "true:true"
    assert psql("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'customer.users'::regclass "
                "AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%ACTIVE%'").count("DELETED") == 1


def test_booking_svc_still_has_no_delete_and_the_exclude_constraint_stays():
    assert psql("SELECT has_table_privilege('booking_svc', 'booking.reservations', 'DELETE')") == "f"
    assert psql("SELECT contype::text FROM pg_constraint WHERE conname = 'no_double_booking'") == "x"
