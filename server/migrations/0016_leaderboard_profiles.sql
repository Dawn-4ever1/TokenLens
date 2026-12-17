-- v15 memberships remain anonymous, with their existing aliases.
CREATE TABLE leaderboard_public_ids (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  public_id TEXT NOT NULL UNIQUE
    CHECK (length(public_id) = 17 AND public_id GLOB 'TLID-*'
           AND substr(public_id, 6) NOT GLOB '*[^A-Z0-9]*')
) STRICT;

-- Public data is a snapshot and is removed together with membership.
CREATE TABLE leaderboard_profiles (
  account_id TEXT PRIMARY KEY REFERENCES leaderboard_memberships(account_id) ON DELETE CASCADE
                              REFERENCES leaderboard_public_ids(account_id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'google', 'custom')),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 64),
  avatar TEXT CHECK (length(avatar) <= 12288 AND avatar GLOB 'data:image/jpeg;base64,*')
) STRICT;

-- One pending confirmation per account. Keep only digests of preview content.
CREATE TABLE leaderboard_profile_previews (
  account_id TEXT PRIMARY KEY REFERENCES leaderboard_public_ids(account_id) ON DELETE CASCADE,
  reservation TEXT NOT NULL,
  identity_digest TEXT NOT NULL,
  profile_digest TEXT,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TRIGGER leaderboard_preview_identity_insert AFTER INSERT ON account_identities
BEGIN
  DELETE FROM leaderboard_profile_previews WHERE account_id = NEW.account_id;
END;
CREATE TRIGGER leaderboard_preview_identity_delete AFTER DELETE ON account_identities
BEGIN
  DELETE FROM leaderboard_profile_previews WHERE account_id = OLD.account_id;
END;
CREATE TRIGGER leaderboard_preview_identity_change
AFTER UPDATE OF display_name, avatar_url, last_login_at ON account_identities
WHEN NEW.display_name IS NOT OLD.display_name OR NEW.avatar_url IS NOT OLD.avatar_url
  OR NEW.last_login_at IS NOT OLD.last_login_at
BEGIN
  DELETE FROM leaderboard_profile_previews WHERE account_id = NEW.account_id;
END;

-- The v15 personal-only trigger already removes membership and cascades
-- to the published profile. Revoke any pending confirmation as well.
CREATE TRIGGER leaderboard_preview_personal_only AFTER INSERT ON accounts
BEGIN
  DELETE FROM leaderboard_profile_previews WHERE account_id IN (
    SELECT id FROM accounts WHERE tenant_id = NEW.tenant_id AND id <> NEW.id
  );
END;
