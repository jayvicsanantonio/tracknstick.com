// Integration tests for cross-Clerk canonical identity resolution,
// explicit one-time link codes, and PokéHabit UTC-noon habit date compatibility.

import { beforeAll, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { env as workerEnv } from 'cloudflare:workers';
import app from '../index.js';
import {
  createAccountLinkCode,
  resolveCanonicalUserId,
} from '../services/identity.service.js';
import {
  mockAuthentication,
  mockClerkUserLookupError,
  takeConsole,
} from './setup.js';

describe('cross-app canonical identity & account linking', () => {
  let db: D1Database;
  let env: Record<string, unknown>;

  beforeAll(() => {
    db = workerEnv.DB;
    env = {
      DB: db,
      ENVIRONMENT: 'test',
      CLERK_SECRET_KEY: 'test-clerk-key',
      CLERK_PUBLISHABLE_KEY: 'test-clerk-publishable-key',
      API_RATE_LIMITER: workerEnv.API_RATE_LIMITER,
      HABITS_RATE_LIMITER: workerEnv.HABITS_RATE_LIMITER,
      PROGRESS_RATE_LIMITER: workerEnv.PROGRESS_RATE_LIMITER,
    };
  });

  async function authedCall(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {
      Authorization: 'Bearer test-token',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(
      path,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env
    );
    return {
      status: res.status,
      body: await res.json(),
    };
  }

  it('auto-links a Track N Stick user to an existing PokéHabit canonical account via verified email', async () => {
    const pokeCanonicalId = 'user_poke_first_1';
    const tnsClerkId = 'user_tns_second_1';

    // Simulate PokéHabit creating the user and a habit first.
    await resolveCanonicalUserId(
      db,
      {
        users: {
          getUser: () =>
            Promise.resolve({
              primaryEmailAddressId: 'em_1',
              emailAddresses: [
                {
                  id: 'em_1',
                  emailAddress: 'Ash@Example.com',
                  verification: { status: 'verified' },
                },
              ],
            }),
        },
      },
      'pokehabit',
      pokeCanonicalId
    );

    await db
      .prepare(
        `INSERT INTO habits (user_id, name, category, frequency, start_date)
         VALUES (?, ?, 'fitness', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', '2026-01-01T12:00:00.000Z')`
      )
      .bind(pokeCanonicalId, 'Morning Run')
      .run();

    // Now the same person signs into Track N' Stick with the same verified email.
    mockAuthentication(tnsClerkId, true, {
      verifiedEmails: ['ash@example.com'],
    });

    const habitsRes = await authedCall('GET', '/api/v1/habits');
    expect(habitsRes.status).toBe(200);
    expect(habitsRes.body).toEqual([
      expect.objectContaining({ name: 'Morning Run' }),
    ]);

    const linksRes = await authedCall('GET', '/api/v1/account/links');
    expect(linksRes.status).toBe(200);
    expect(linksRes.body).toEqual({
      linkedProviders: ['pokehabit', 'tracknstick'],
      isLinked: true,
    });
  });

  it('never auto-links on an unverified email', async () => {
    const pokeCanonicalId = 'user_poke_verified_owner';
    const attackerTnsId = 'user_tns_unverified_attacker';

    await resolveCanonicalUserId(
      db,
      {
        users: {
          getUser: () =>
            Promise.resolve({
              primaryEmailAddressId: 'em_1',
              emailAddresses: [
                {
                  id: 'em_1',
                  emailAddress: 'victim@example.com',
                  verification: { status: 'verified' },
                },
              ],
            }),
        },
      },
      'pokehabit',
      pokeCanonicalId
    );

    await db
      .prepare(
        `INSERT INTO habits (user_id, name, frequency, start_date)
         VALUES (?, ?, 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', '2026-01-01T12:00:00.000Z')`
      )
      .bind(pokeCanonicalId, 'Private Habit')
      .run();

    mockAuthentication(attackerTnsId, true, {
      unverifiedEmails: ['victim@example.com'],
    });

    const habitsRes = await authedCall('GET', '/api/v1/habits');
    expect(habitsRes.status).toBe(200);
    expect(habitsRes.body).toEqual([]);
  });

  it('degrades gracefully for an existing legacy Track N Stick user if Clerk lookup fails', async () => {
    const legacyId = 'user_legacy_pre_migration';
    await db
      .prepare('INSERT INTO users (clerk_user_id) VALUES (?)')
      .bind(legacyId)
      .run();
    await db
      .prepare(
        `INSERT INTO habits (user_id, name, frequency, start_date)
         VALUES (?, ?, 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', '2026-01-01T00:00:00.000Z')`
      )
      .bind(legacyId, 'Legacy Habit')
      .run();

    mockAuthentication(legacyId, true);
    mockClerkUserLookupError(new Error('Clerk 502'));

    const res = await authedCall('GET', '/api/v1/habits');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      expect.objectContaining({ name: 'Legacy Habit' }),
    ]);

    expect(takeConsole('warn')).toEqual([
      expect.stringContaining('Clerk user lookup failed'),
    ]);
    mockClerkUserLookupError(null);
  });

  it('links two mismatched-email accounts via a one-time code and merges habits', async () => {
    const pokeCanonicalId = 'user_poke_code_owner';
    const tnsClerkId = 'user_tns_different_email';

    await resolveCanonicalUserId(
      db,
      {
        users: {
          getUser: () =>
            Promise.resolve({
              primaryEmailAddressId: 'em_p',
              emailAddresses: [
                {
                  id: 'em_p',
                  emailAddress: 'poke-only@example.com',
                  verification: { status: 'verified' },
                },
              ],
            }),
        },
      },
      'pokehabit',
      pokeCanonicalId
    );

    await db
      .prepare(
        `INSERT INTO habits (user_id, name, frequency, start_date)
         VALUES (?, ?, 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', '2026-01-01T12:00:00.000Z')`
      )
      .bind(pokeCanonicalId, 'PokéHabit Routine')
      .run();

    const { code } = await createAccountLinkCode(
      db,
      pokeCanonicalId,
      'pokehabit'
    );

    // User signs into Track N' Stick with a different email and creates a habit first.
    mockAuthentication(tnsClerkId, true, {
      verifiedEmails: ['work-email@example.com'],
    });
    const created = await authedCall('POST', '/api/v1/habits', {
      name: 'TrackNStick Routine',
      frequency: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      startDate: '2026-01-01T08:00:00.000Z',
    });
    expect(created.status).toBe(201);

    // Redeem PokéHabit's link code on Track N' Stick.
    const linked = await authedCall('POST', '/api/v1/account/link', { code });
    expect(linked.status).toBe(200);
    expect(linked.body).toEqual(
      expect.objectContaining({
        isLinked: true,
        linkedProviders: ['pokehabit', 'tracknstick'],
      })
    );

    // Reusing the same code fails with 400.
    const reuse = await authedCall('POST', '/api/v1/account/link', { code });
    expect(reuse.status).toBe(400);
    expect(takeConsole('warn')).toEqual([
      expect.stringContaining('Client error occurred'),
    ]);

    // Track N' Stick now sees BOTH habits under the unified canonical account.
    const allHabits = await authedCall('GET', '/api/v1/habits');
    expect(allHabits.status).toBe(200);
    const names = (allHabits.body as { name: string }[])
      .map((h) => h.name)
      .sort();
    expect(names).toEqual(['PokéHabit Routine', 'TrackNStick Routine']);
  });

  it('shows habits created with PokéHabit UTC-noon startDate on the same local day in US time zones', async () => {
    const userId = 'user_tz_noon_compat';
    mockAuthentication(userId, true, {
      verifiedEmails: ['tz-test@example.com'],
    });

    // Create a habit with PokéHabit's UTC-noon startDate for 2026-06-15.
    const created = await authedCall('POST', '/api/v1/habits', {
      name: 'Noon UTC Habit',
      frequency: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      startDate: '2026-06-15T12:00:00.000Z',
    });
    expect(created.status).toBe(201);

    // Track N' Stick queries 2026-06-15 in America/Los_Angeles (local midnight = 2026-06-15T07:00:00.000Z).
    const res = await authedCall(
      'GET',
      '/api/v1/habits?date=2026-06-15T07:00:00.000Z&timeZone=America/Los_Angeles'
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      expect.objectContaining({ name: 'Noon UTC Habit' }),
    ]);

    // And the day before (2026-06-14 in America/Los_Angeles) must NOT show it.
    const prevDay = await authedCall(
      'GET',
      '/api/v1/habits?date=2026-06-14T07:00:00.000Z&timeZone=America/Los_Angeles'
    );
    expect(prevDay.status).toBe(200);
    expect(prevDay.body).toEqual([]);
  });
});
