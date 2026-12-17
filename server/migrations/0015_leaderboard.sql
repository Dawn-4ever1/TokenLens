-- Existing accounts remain private. Leaving removes the alias and consent.
CREATE TABLE leaderboard_memberships (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  alias TEXT NOT NULL UNIQUE CHECK (length(alias) > 0)
) STRICT;

-- One account cannot consent to publication of another account's usage.
-- Revoke rather than suspend consent when a personal space becomes shared.
CREATE TRIGGER leaderboard_personal_only AFTER INSERT ON accounts
BEGIN
  DELETE FROM leaderboard_memberships WHERE account_id IN (
    SELECT id FROM accounts WHERE tenant_id = NEW.tenant_id AND id <> NEW.id
  );
END;
