// Data access for cross-app canonical user identities and account linking.
// Maps external Clerk IDs from Track N' Stick and PokéHabit onto one canonical users.clerk_user_id.

import type {
  D1Database,
  D1PreparedStatement,
} from '@cloudflare/workers-types';

export type IdentityProvider = 'tracknstick' | 'pokehabit';

export interface UserIdentityRow {
  id: number;
  provider: IdentityProvider;
  external_user_id: string;
  canonical_user_id: string;
  verified_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccountLinkCodeRow {
  code_hash: string;
  canonical_user_id: string;
  created_by_provider: IdentityProvider;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
}

const POKEHABIT_UNIQUE_USER_TABLES = [
  'trainer_profiles',
  'habit_reward_ledger',
  'user_pokedex',
  'user_inventory',
  'user_species_candy',
  'user_badges',
  'poke_user_achievements',
  'streak_shield_dates',
  'user_pokedex_set_claims',
] as const;

const POKEHABIT_MULTI_USER_TABLES = [
  'user_pokemon',
  'wild_encounters',
  'push_subscriptions',
  'legendary_trails',
] as const;

export async function findCanonicalUserIdByExternal(
  db: D1Database,
  provider: IdentityProvider,
  externalUserId: string
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT canonical_user_id
       FROM user_identities
       WHERE provider = ? AND external_user_id = ?`
    )
    .bind(provider, externalUserId)
    .first<{ canonical_user_id: string }>();

  return row?.canonical_user_id ?? null;
}

export async function findUserByCanonicalId(
  db: D1Database,
  canonicalUserId: string
): Promise<{ clerk_user_id: string } | null> {
  const row = await db
    .prepare('SELECT clerk_user_id FROM users WHERE clerk_user_id = ?')
    .bind(canonicalUserId)
    .first<{ clerk_user_id: string }>();

  return row ?? null;
}

/**
 * Finds the best existing canonical_user_id matching any of the provided verified emails.
 * If multiple canonical users somehow match, prefers one with a Track N' Stick identity,
 * then the earliest users.created_at.
 */
export async function findCanonicalUserIdByVerifiedEmails(
  db: D1Database,
  emails: readonly string[]
): Promise<string | null> {
  if (emails.length === 0) return null;

  const placeholders = emails.map(() => '?').join(',');
  const row = await db
    .prepare(
      `SELECT uve.canonical_user_id
       FROM user_verified_emails uve
       JOIN users u ON u.clerk_user_id = uve.canonical_user_id
       LEFT JOIN user_identities ui
         ON ui.canonical_user_id = uve.canonical_user_id
        AND ui.provider = 'tracknstick'
       WHERE uve.email IN (${placeholders})
       GROUP BY uve.canonical_user_id
       ORDER BY (CASE WHEN MAX(ui.id) IS NOT NULL THEN 0 ELSE 1 END) ASC,
                u.created_at ASC,
                u.id ASC
       LIMIT 1`
    )
    .bind(...emails)
    .first<{ canonical_user_id: string }>();

  return row?.canonical_user_id ?? null;
}

export async function linkExternalIdentityToCanonical(
  db: D1Database,
  input: {
    provider: IdentityProvider;
    externalUserId: string;
    canonicalUserId: string;
    primaryEmail: string | null;
    verifiedEmails: readonly string[];
  }
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    db
      .prepare('INSERT OR IGNORE INTO users (clerk_user_id) VALUES (?)')
      .bind(input.canonicalUserId),
    db
      .prepare(
        `INSERT OR IGNORE INTO user_identities
           (provider, external_user_id, canonical_user_id, verified_email)
         VALUES (?, ?, ?, ?)`
      )
      .bind(
        input.provider,
        input.externalUserId,
        input.canonicalUserId,
        input.primaryEmail
      ),
  ];

  for (const email of input.verifiedEmails) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO user_verified_emails
             (email, canonical_user_id, source_provider)
           VALUES (?, ?, ?)`
        )
        .bind(email, input.canonicalUserId, input.provider)
    );
  }

  await db.batch(statements);
}

export async function listIdentitiesForCanonicalUser(
  db: D1Database,
  canonicalUserId: string
): Promise<UserIdentityRow[]> {
  const res = await db
    .prepare(
      `SELECT id, provider, external_user_id, canonical_user_id, verified_email, created_at, updated_at
       FROM user_identities
       WHERE canonical_user_id = ?
       ORDER BY id ASC`
    )
    .bind(canonicalUserId)
    .all<UserIdentityRow>();

  return res.results;
}

export async function replaceActiveLinkCode(
  db: D1Database,
  input: {
    codeHash: string;
    canonicalUserId: string;
    provider: IdentityProvider;
    expiresAt: string;
  }
): Promise<void> {
  await db.batch([
    db
      .prepare('INSERT OR IGNORE INTO users (clerk_user_id) VALUES (?)')
      .bind(input.canonicalUserId),
    db
      .prepare(
        `DELETE FROM account_link_codes
         WHERE canonical_user_id = ? AND consumed_at IS NULL`
      )
      .bind(input.canonicalUserId),
    db
      .prepare(
        `INSERT INTO account_link_codes
           (code_hash, canonical_user_id, created_by_provider, expires_at)
         VALUES (?, ?, ?, ?)`
      )
      .bind(
        input.codeHash,
        input.canonicalUserId,
        input.provider,
        input.expiresAt
      ),
  ]);
}

export async function findActiveLinkCode(
  db: D1Database,
  codeHash: string,
  nowIso: string
): Promise<AccountLinkCodeRow | null> {
  const row = await db
    .prepare(
      `SELECT code_hash, canonical_user_id, created_by_provider, expires_at, consumed_at, created_at
       FROM account_link_codes
       WHERE code_hash = ?
         AND consumed_at IS NULL
         AND expires_at > ?`
    )
    .bind(codeHash, nowIso)
    .first<AccountLinkCodeRow>();

  return row ?? null;
}

export async function consumeLinkCode(
  db: D1Database,
  codeHash: string,
  nowIso: string
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE account_link_codes
       SET consumed_at = ?
       WHERE code_hash = ?
         AND consumed_at IS NULL
         AND expires_at > ?`
    )
    .bind(nowIso, codeHash, nowIso)
    .run();

  return (res.meta.changes ?? 0) > 0;
}

async function listExistingTables(db: D1Database): Promise<Set<string>> {
  const res = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string }>();

  return new Set(res.results.map((r) => r.name));
}

export async function hasCompletedTrainerProfile(
  db: D1Database,
  canonicalUserId: string
): Promise<boolean> {
  const tables = await listExistingTables(db);
  if (!tables.has('trainer_profiles')) return false;

  const row = await db
    .prepare(
      `SELECT onboarding_completed_at
       FROM trainer_profiles
       WHERE user_id = ?`
    )
    .bind(canonicalUserId)
    .first<{ onboarding_completed_at: string | null }>();

  return Boolean(row?.onboarding_completed_at);
}

/**
 * Re-homes all core (and, when present in the shared DB, Pokémon) rows from
 * sourceCanonicalId onto targetCanonicalId inside a single atomic D1 batch,
 * then deletes the source users stub.
 */
export async function rehomeCanonicalUser(
  db: D1Database,
  input: {
    sourceCanonicalId: string;
    targetCanonicalId: string;
    sourceHasCompletedTrainer: boolean;
  }
): Promise<void> {
  const { sourceCanonicalId, targetCanonicalId, sourceHasCompletedTrainer } =
    input;
  const tables = await listExistingTables(db);

  const statements: D1PreparedStatement[] = [
    db
      .prepare('INSERT OR IGNORE INTO users (clerk_user_id) VALUES (?)')
      .bind(targetCanonicalId),
    db
      .prepare('UPDATE habits SET user_id = ? WHERE user_id = ?')
      .bind(targetCanonicalId, sourceCanonicalId),
    db
      .prepare('UPDATE trackers SET user_id = ? WHERE user_id = ?')
      .bind(targetCanonicalId, sourceCanonicalId),
    db
      .prepare(
        'UPDATE OR IGNORE user_achievements SET user_id = ? WHERE user_id = ?'
      )
      .bind(targetCanonicalId, sourceCanonicalId),
    db
      .prepare('DELETE FROM user_achievements WHERE user_id = ?')
      .bind(sourceCanonicalId),
    db
      .prepare(
        `UPDATE user_identities
         SET canonical_user_id = ?, updated_at = CURRENT_TIMESTAMP
         WHERE canonical_user_id = ?`
      )
      .bind(targetCanonicalId, sourceCanonicalId),
    db
      .prepare(
        `UPDATE user_verified_emails
         SET canonical_user_id = ?
         WHERE canonical_user_id = ?`
      )
      .bind(targetCanonicalId, sourceCanonicalId),
    db
      .prepare(
        `UPDATE account_link_codes
         SET canonical_user_id = ?
         WHERE canonical_user_id = ?`
      )
      .bind(targetCanonicalId, sourceCanonicalId),
  ];

  if (tables.has('trainer_profiles')) {
    if (sourceHasCompletedTrainer) {
      // Target has no completed PokéHabit journey; remove any empty onboarding stub first.
      statements.push(
        db
          .prepare(
            `DELETE FROM trainer_profiles
             WHERE user_id = ? AND onboarding_completed_at IS NULL`
          )
          .bind(targetCanonicalId)
      );

      for (const table of POKEHABIT_UNIQUE_USER_TABLES) {
        if (!tables.has(table)) continue;
        statements.push(
          db
            .prepare(
              `UPDATE OR IGNORE ${table} SET user_id = ? WHERE user_id = ?`
            )
            .bind(targetCanonicalId, sourceCanonicalId),
          db
            .prepare(`DELETE FROM ${table} WHERE user_id = ?`)
            .bind(sourceCanonicalId)
        );
      }

      for (const table of POKEHABIT_MULTI_USER_TABLES) {
        if (!tables.has(table)) continue;
        statements.push(
          db
            .prepare(`UPDATE ${table} SET user_id = ? WHERE user_id = ?`)
            .bind(targetCanonicalId, sourceCanonicalId)
        );
      }
    } else {
      // Source has at most an empty trainer_profiles stub; drop it so target's journey stays intact.
      statements.push(
        db
          .prepare('DELETE FROM trainer_profiles WHERE user_id = ?')
          .bind(sourceCanonicalId)
      );
    }
  }

  statements.push(
    db
      .prepare('DELETE FROM users WHERE clerk_user_id = ?')
      .bind(sourceCanonicalId)
  );

  await db.batch(statements);
}
