-- B2 (D-24): invoice branch = short code (used by branch-scoped reads).
UPDATE billing.invoices SET branch = CASE branch
    WHEN 'Quezon City' THEN 'QC' WHEN 'Makati' THEN 'MKT'
    WHEN 'NAIA Terminal 3' THEN 'NAIA' WHEN 'Pasig' THEN 'NAIA' ELSE branch END
  WHERE branch IS NOT NULL;
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_branch_code
  CHECK (branch IS NULL OR branch IN ('QC','MKT','NAIA'));
