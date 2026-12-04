// One-time (idempotent) backfill script that populates `user_identities` and
// `user_verified_emails` in `tracknstick-db` for every existing Track N' Stick
// user from the Track N' Stick Clerk instance.
//
// Run after applying migration 0008_shared_identity_and_habit_extensions.sql and
// BEFORE pointing PokéHabit at `tracknstick-db`, so existing users auto-link
// by verified email even if they open PokéHabit before revisiting tracknstick.com.
//
// Usage (from apps/api):
//   CLERK_SECRET_KEY=sk_live_... node scripts/backfill-identities.mjs --remote --dry-run
//   CLERK_SECRET_KEY=sk_live_... node scripts/backfill-identities.mjs --remote
//   CLERK_SECRET_KEY=sk_test_... node scripts/backfill-identities.mjs --local

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClerkClient } from '@clerk/backend';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.join(__dirname, '..');
const DB_NAME = 'tracknstick-db';

const args = new Set(process.argv.slice(2));
const isRemote = args.has('--remote');
const isDryRun = args.has('--dry-run');
const targetFlag = isRemote ? '--remote' : '--local';

function sqlQuote(value) {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function loadClerkSecretKey() {
  if (process.env.CLERK_SECRET_KEY) return process.env.CLERK_SECRET_KEY.trim();

  // Convenience fallback for local runs: read from .dev.vars when not targeting remote.
  if (!isRemote) {
    const devVarsPath = path.join(PROJECT_DIR, '.dev.vars');
    if (fs.existsSync(devVarsPath)) {
      const text = fs.readFileSync(devVarsPath, 'utf8');
      const match = /^CLERK_SECRET_KEY=(.+)$/m.exec(text);
      if (match) return match[1].trim().replace(/^["']|["']$/g, '');
    }
  }

  return '';
}

function queryUsersFromD1() {
  const output = execFileSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'd1',
      'execute',
      DB_NAME,
      targetFlag,
      '--json',
      '--command=SELECT clerk_user_id FROM users ORDER BY id ASC',
    ],
    { cwd: PROJECT_DIR, encoding: 'utf8' }
  );

  const parsed = JSON.parse(output);
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  const results = first?.results ?? [];
  return results
    .map((row) => row.clerk_user_id)
    .filter((id) => typeof id === 'string' && id.length > 0);
}

function extractVerifiedEmails(clerkUser) {
  const entries = clerkUser.emailAddresses ?? [];
  const verifiedSet = new Set();
  let primaryEmail = null;

  for (const entry of entries) {
    if (entry.verification?.status !== 'verified') continue;
    const normalized = entry.emailAddress?.trim().toLowerCase();
    if (!normalized) continue;
    verifiedSet.add(normalized);
    if (
      entry.id &&
      clerkUser.primaryEmailAddressId &&
      entry.id === clerkUser.primaryEmailAddressId
    ) {
      primaryEmail = normalized;
    }
  }

  const verifiedEmails = Array.from(verifiedSet);
  if (!primaryEmail && verifiedEmails.length > 0) {
    primaryEmail = verifiedEmails[0];
  }
  return { primaryEmail, verifiedEmails };
}

async function fetchClerkUsersByIds(clerkClient, userIds) {
  const byId = new Map();
  const BATCH_SIZE = 100;

  for (let i = 0; i < userIds.length; i += BATCH_SIZE) {
    const slice = userIds.slice(i, i + BATCH_SIZE);
    const list = await clerkClient.users.getUserList({
      userId: slice,
      limit: slice.length,
    });
    const rows = Array.isArray(list) ? list : (list.data ?? []);
    for (const user of rows) {
      byId.set(user.id, user);
    }
  }

  return byId;
}

async function main() {
  const secretKey = loadClerkSecretKey();
  if (!secretKey) {
    console.error(
      'Missing CLERK_SECRET_KEY. Pass it in the environment (for Track N\' Stick\'s Clerk instance).'
    );
    process.exit(1);
  }

  console.log(
    `Reading existing users from ${DB_NAME} (${isRemote ? 'REMOTE' : 'LOCAL'})...`
  );
  const userIds = queryUsersFromD1();
  console.log(`Found ${userIds.length} user(s) in users table.`);

  if (userIds.length === 0) {
    console.log('Nothing to backfill.');
    return;
  }

  const clerkClient = createClerkClient({ secretKey });
  const clerkUsers = await fetchClerkUsersByIds(clerkClient, userIds);

  const statements = [];
  let matchedClerkUsers = 0;
  let missingInClerk = 0;
  let totalVerifiedEmails = 0;

  for (const userId of userIds) {
    const clerkUser = clerkUsers.get(userId);
    if (!clerkUser) {
      missingInClerk += 1;
      statements.push(
        `INSERT OR IGNORE INTO user_identities (provider, external_user_id, canonical_user_id, verified_email) VALUES ('tracknstick', ${sqlQuote(userId)}, ${sqlQuote(userId)}, NULL);`
      );
      continue;
    }

    matchedClerkUsers += 1;
    const { primaryEmail, verifiedEmails } = extractVerifiedEmails(clerkUser);
    totalVerifiedEmails += verifiedEmails.length;

    statements.push(
      `INSERT OR IGNORE INTO user_identities (provider, external_user_id, canonical_user_id, verified_email) VALUES ('tracknstick', ${sqlQuote(userId)}, ${sqlQuote(userId)}, ${sqlQuote(primaryEmail)});`
    );

    for (const email of verifiedEmails) {
      statements.push(
        `INSERT OR IGNORE INTO user_verified_emails (email, canonical_user_id, source_provider) VALUES (${sqlQuote(email)}, ${sqlQuote(userId)}, 'tracknstick');`
      );
    }
  }

  console.log(
    `Prepared ${statements.length} SQL statements for ${userIds.length} users (${matchedClerkUsers} found in Clerk, ${missingInClerk} missing in Clerk, ${totalVerifiedEmails} verified emails).`
  );

  if (isDryRun) {
    console.log('Dry run complete; no changes written.');
    return;
  }

  const tmpFile = path.join(
    os.tmpdir(),
    `tracknstick-identity-backfill-${Date.now()}.sql`
  );
  try {
    fs.writeFileSync(tmpFile, `${statements.join('\n')}\n`, 'utf8');
    execFileSync(
      'pnpm',
      [
        'exec',
        'wrangler',
        'd1',
        'execute',
        DB_NAME,
        targetFlag,
        `--file=${tmpFile}`,
      ],
      { cwd: PROJECT_DIR, stdio: 'inherit' }
    );
    console.log('Identity backfill applied successfully.');
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.rmSync(tmpFile, { force: true });
    }
  }
}

main().catch((err) => {
  console.error('Backfill failed:', err);
  process.exit(1);
});
