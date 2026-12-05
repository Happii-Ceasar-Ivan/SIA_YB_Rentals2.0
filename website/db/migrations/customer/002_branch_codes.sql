-- B2 (D-24): staff branch = short code. The JWT `branch` claim is read from this column.
UPDATE customer.users SET branch = CASE branch
    WHEN 'Quezon City' THEN 'QC' WHEN 'Makati' THEN 'MKT'
    WHEN 'NAIA Terminal 3' THEN 'NAIA' WHEN 'Pasig' THEN 'NAIA' ELSE branch END
  WHERE branch IS NOT NULL;
ALTER TABLE customer.users ADD CONSTRAINT users_branch_code
  CHECK (branch IS NULL OR branch IN ('QC','MKT','NAIA'));
