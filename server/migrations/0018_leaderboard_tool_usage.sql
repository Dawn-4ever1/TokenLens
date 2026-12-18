-- Neither an existing membership nor a public profile consents to tool usage.
-- Leaving (including the personal-only trigger) deletes this choice as well.
ALTER TABLE leaderboard_memberships
  ADD COLUMN share_tools INTEGER NOT NULL DEFAULT 0 CHECK (share_tools IN (0, 1));
