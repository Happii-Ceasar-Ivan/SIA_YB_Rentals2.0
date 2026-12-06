-- B6-9: licence verification queue. A licence carries the pickup branch chosen at upload (NULL = shared
-- queue, visible to every desk; old rows stay NULL). The queue filter is a workload filter, not an
-- authorisation boundary: GET /licences/{id} and /verify stay open to any desk (decided in B1).
ALTER TABLE customer.licences ADD COLUMN IF NOT EXISTS branch text CHECK (branch IN ('QC','MKT','NAIA'));
CREATE INDEX IF NOT EXISTS licences_queue ON customer.licences (status, branch, created_at);
