-- Cross-app identity mapping so Track N' Stick and PokéHabit can share this D1
-- database while keeping separate Clerk instances.
-- Every existing users.clerk_user_id remains its own canonical_user_id.

CREATE TABLE IF NOT EXISTS user_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  canonical_user_id TEXT NOT NULL,
  verified_email TEXT DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (canonical_user_id) REFERENCES users(clerk_user_id) ON DELETE CASCADE,
  UNIQUE(provider, external_user_id)
);

CREATE TABLE IF NOT EXISTS user_verified_emails (
  email TEXT PRIMARY KEY,
  canonical_user_id TEXT NOT NULL,
  source_provider TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (canonical_user_id) REFERENCES users(clerk_user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS account_link_codes (
  code_hash TEXT PRIMARY KEY,
  canonical_user_id TEXT NOT NULL,
  created_by_provider TEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME DEFAULT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (canonical_user_id) REFERENCES users(clerk_user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_identities_canonical
  ON user_identities(canonical_user_id);
CREATE INDEX IF NOT EXISTS idx_user_verified_emails_canonical
  ON user_verified_emails(canonical_user_id);
CREATE INDEX IF NOT EXISTS idx_account_link_codes_canonical
  ON account_link_codes(canonical_user_id);

-- Shared habit metadata used by PokéHabit; Track N' Stick inserts continue using defaults.
ALTER TABLE habits ADD COLUMN category TEXT NOT NULL DEFAULT 'general';
ALTER TABLE habits ADD COLUMN poke_icon TEXT DEFAULT NULL;
