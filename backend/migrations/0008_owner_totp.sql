ALTER TABLE platform_owner_sessions
  ADD COLUMN mfa_verified INTEGER NOT NULL DEFAULT 0 CHECK (mfa_verified IN (0,1));

CREATE TABLE platform_owner_totp (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_step INTEGER NOT NULL CHECK (last_step >= 0)
);
