// Cross-app canonical identity resolution and explicit link-code service.
// Keeps two Clerk instances mapped cleanly onto one shared users.clerk_user_id.

import type { D1Database } from '@cloudflare/workers-types';
import * as identityRepo from '../repositories/identity.repository.js';
import type { IdentityProvider } from '../repositories/identity.repository.js';
import {
  BaseError,
  ConflictError,
  ServiceUnavailableError,
} from '../utils/errors.js';
import logger from '../utils/logger.js';

export interface ClerkEmailEntry {
  id?: string;
  emailAddress: string;
  verification?: { status?: string | null } | null;
}

export interface ClerkUserLookupClient {
  users?: {
    getUser: (userId: string) => Promise<{
      primaryEmailAddressId?: string | null;
      emailAddresses?: readonly ClerkEmailEntry[];
    }>;
  };
}

const LINK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LINK_CODE_LENGTH = 8;
const LINK_CODE_TTL_MS = 10 * 60 * 1000;

export function extractVerifiedEmails(user: {
  primaryEmailAddressId?: string | null;
  emailAddresses?: readonly ClerkEmailEntry[];
}): { primaryEmail: string | null; verifiedEmails: string[] } {
  const entries = user.emailAddresses ?? [];
  const verifiedSet = new Set<string>();
  let primaryEmail: string | null = null;

  for (const entry of entries) {
    if (entry.verification?.status !== 'verified') continue;
    const normalized = entry.emailAddress.trim().toLowerCase();
    if (!normalized) continue;
    verifiedSet.add(normalized);
    if (
      entry.id &&
      user.primaryEmailAddressId &&
      entry.id === user.primaryEmailAddressId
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

export function normalizeLinkCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

export function formatLinkCode(normalized: string): string {
  if (normalized.length === 8) {
    return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
  }
  return normalized;
}

function generateRawLinkCode(): string {
  const bytes = new Uint8Array(LINK_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < LINK_CODE_LENGTH; i += 1) {
    out += LINK_CODE_ALPHABET[bytes[i] % LINK_CODE_ALPHABET.length];
  }
  return out;
}

export async function hashLinkCode(normalizedCode: string): Promise<string> {
  const data = new TextEncoder().encode(normalizedCode);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Resolves an authenticated Clerk user ID for `provider` to the canonical
 * `users.clerk_user_id` shared across Track N' Stick and PokéHabit.
 *
 * - Fast path (99.99% of requests): 1 indexed D1 lookup, zero Clerk API calls.
 * - Cold miss (once per user per app): fetches verified emails from Clerk and
 *   auto-links if a verified email matches an existing canonical user.
 */
export async function resolveCanonicalUserId(
  db: D1Database,
  clerkClient: ClerkUserLookupClient,
  provider: IdentityProvider,
  externalUserId: string
): Promise<string> {
  const existingCanonical = await identityRepo.findCanonicalUserIdByExternal(
    db,
    provider,
    externalUserId
  );
  if (existingCanonical) {
    return existingCanonical;
  }

  // Legacy Track N' Stick users may already exist in `users` before identity backfill.
  const legacyTrackNStickUser =
    provider === 'tracknstick'
      ? await identityRepo.findUserByCanonicalId(db, externalUserId)
      : null;

  let primaryEmail: string | null = null;
  let verifiedEmails: string[] = [];

  if (clerkClient.users?.getUser) {
    try {
      const clerkUser = await clerkClient.users.getUser(externalUserId);
      const extracted = extractVerifiedEmails(clerkUser);
      primaryEmail = extracted.primaryEmail;
      verifiedEmails = extracted.verifiedEmails;
    } catch (error) {
      if (legacyTrackNStickUser) {
        // Degrade gracefully for already-existing live Track N' Stick users so
        // a transient Clerk API hiccup never blocks them; next request retries.
        logger.warn(
          'Clerk user lookup failed during lazy identity registration; falling back to legacy user id',
          {
            provider,
            externalUserId,
            error: error instanceof Error ? error.message : String(error),
          }
        );
        return externalUserId;
      }

      logger.error(
        'Clerk user lookup failed during first-time identity resolution',
        error instanceof Error ? error : undefined,
        { provider, externalUserId }
      );
      throw new ServiceUnavailableError(
        'Could not verify account identity right now. Please try again.'
      );
    }
  }

  let canonicalUserId: string;
  if (legacyTrackNStickUser) {
    canonicalUserId = externalUserId;
  } else {
    const matchedByEmail =
      await identityRepo.findCanonicalUserIdByVerifiedEmails(
        db,
        verifiedEmails
      );
    canonicalUserId = matchedByEmail ?? externalUserId;
  }

  await identityRepo.linkExternalIdentityToCanonical(db, {
    provider,
    externalUserId,
    canonicalUserId,
    primaryEmail,
    verifiedEmails,
  });

  // Re-read to guarantee deterministic result under concurrent first requests.
  const confirmed = await identityRepo.findCanonicalUserIdByExternal(
    db,
    provider,
    externalUserId
  );
  return confirmed ?? canonicalUserId;
}

export async function getAccountLinkStatus(
  db: D1Database,
  canonicalUserId: string
): Promise<{
  linkedProviders: IdentityProvider[];
  isLinked: boolean;
}> {
  const identities = await identityRepo.listIdentitiesForCanonicalUser(
    db,
    canonicalUserId
  );
  const providers = Array.from(new Set(identities.map((row) => row.provider)));

  return {
    linkedProviders: providers,
    isLinked:
      providers.includes('tracknstick') && providers.includes('pokehabit'),
  };
}

export async function createAccountLinkCode(
  db: D1Database,
  canonicalUserId: string,
  provider: IdentityProvider
): Promise<{ code: string; expiresAt: string }> {
  const raw = generateRawLinkCode();
  const codeHash = await hashLinkCode(raw);
  const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS).toISOString();

  await identityRepo.replaceActiveLinkCode(db, {
    codeHash,
    canonicalUserId,
    provider,
    expiresAt,
  });

  return {
    code: formatLinkCode(raw),
    expiresAt,
  };
}

export async function redeemAccountLinkCode(
  db: D1Database,
  input: {
    currentCanonicalId: string;
    currentProvider: IdentityProvider;
    rawCode: string;
  }
): Promise<{
  message: string;
  linkedProviders: IdentityProvider[];
  isLinked: boolean;
}> {
  const normalized = normalizeLinkCode(input.rawCode);
  if (normalized.length !== LINK_CODE_LENGTH) {
    throw new BaseError(
      'Link code must be 8 letters and numbers.',
      400,
      'invalid_link_code'
    );
  }

  const nowIso = new Date().toISOString();
  const codeHash = await hashLinkCode(normalized);
  const codeRow = await identityRepo.findActiveLinkCode(db, codeHash, nowIso);
  if (!codeRow) {
    throw new BaseError(
      'That link code is invalid or has expired.',
      400,
      'invalid_link_code'
    );
  }

  const targetCanonicalId = codeRow.canonical_user_id;
  if (targetCanonicalId === input.currentCanonicalId) {
    throw new ConflictError(
      'These accounts are already connected.',
      'link_conflict'
    );
  }

  const [sourceIdentities, targetIdentities] = await Promise.all([
    identityRepo.listIdentitiesForCanonicalUser(db, input.currentCanonicalId),
    identityRepo.listIdentitiesForCanonicalUser(db, targetCanonicalId),
  ]);

  const targetProviders = new Set(targetIdentities.map((i) => i.provider));
  const sourceProviders = new Set(sourceIdentities.map((i) => i.provider));
  sourceProviders.add(input.currentProvider);

  for (const provider of sourceProviders) {
    if (targetProviders.has(provider)) {
      throw new ConflictError(
        'That account is already connected to another login on this app.',
        'link_conflict'
      );
    }
  }

  const [sourceHasCompletedTrainer, targetHasCompletedTrainer] =
    await Promise.all([
      identityRepo.hasCompletedTrainerProfile(db, input.currentCanonicalId),
      identityRepo.hasCompletedTrainerProfile(db, targetCanonicalId),
    ]);

  if (sourceHasCompletedTrainer && targetHasCompletedTrainer) {
    throw new ConflictError(
      'Both accounts already have active PokéHabit journeys and cannot be merged.',
      'link_conflict'
    );
  }

  const consumed = await identityRepo.consumeLinkCode(db, codeHash, nowIso);
  if (!consumed) {
    throw new BaseError(
      'That link code has already been used or expired.',
      400,
      'invalid_link_code'
    );
  }

  await identityRepo.rehomeCanonicalUser(db, {
    sourceCanonicalId: input.currentCanonicalId,
    targetCanonicalId,
    sourceHasCompletedTrainer,
  });

  const status = await getAccountLinkStatus(db, targetCanonicalId);
  logger.info('Linked accounts via one-time code', {
    provider: input.currentProvider,
    sourceCanonicalId: input.currentCanonicalId,
    targetCanonicalId,
  });

  return {
    message: 'Accounts connected! Your habits and completions are now shared.',
    ...status,
  };
}
