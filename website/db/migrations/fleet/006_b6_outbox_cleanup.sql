-- B6-7b: published outbox rows are cleaned up by the relay (shared/outbox.py, OUTBOX_RETENTION_DAYS,
-- default 7). The role may DELETE from its outbox only, and only rows already published: the
-- RESTRICTIVE policy is ANDed with the existing permissive FOR ALL policy, so an unpublished row
-- (published_at IS NULL) is never deletable by fleet_svc (the DELETE skips it). No TRUNCATE (it bypasses RLS);
-- every other table of the schema keeps no DELETE.
GRANT DELETE ON fleet.outbox TO fleet_svc;
CREATE POLICY fleet_svc_delete_published_only ON fleet.outbox AS RESTRICTIVE
  FOR DELETE TO fleet_svc USING (published_at IS NOT NULL);
