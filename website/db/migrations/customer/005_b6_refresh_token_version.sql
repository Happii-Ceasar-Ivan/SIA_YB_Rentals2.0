-- B6 review M2: a refresh token remembers the users.token_version it was issued under. A refresh (or a login)
-- that raced a reset cannot keep a session: the token is refused when the version no longer matches.
-- Existing tokens are stamped with their user's current version, so they keep working until the next bump.
ALTER TABLE customer.refresh_tokens ADD COLUMN IF NOT EXISTS token_version integer;
UPDATE customer.refresh_tokens r SET token_version = u.token_version
  FROM customer.users u WHERE u.id = r.user_id AND r.token_version IS NULL;
