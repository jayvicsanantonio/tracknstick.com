// Shared test setup: a Hono app with the test bindings, a stand-in for Clerk, and console capture.
// The database is the workers project's real D1, migrated by applyMigrations.ts.

import { afterEach, beforeEach, expect, vi } from 'vitest';
import { Hono } from 'hono';
import { env as workerEnv } from 'cloudflare:workers';

type ConsoleLevel = 'debug' | 'info' | 'log' | 'warn' | 'error';

const CONSOLE_LEVELS: ConsoleLevel[] = [
  'debug',
  'info',
  'log',
  'warn',
  'error',
];

// A test must account for every warning and error it causes: takeConsole()
// hands them to the test to assert on, and any left over fail the test.
// Debug, info and log lines are routine and are dropped.
const ASSERTED_LEVELS: ConsoleLevel[] = ['warn', 'error'];

const formatArgument = (argument: unknown): string => {
  if (typeof argument === 'string') return argument;
  if (argument instanceof Error) return `${argument.name}: ${argument.message}`;
  return JSON.stringify(argument);
};

let captured: Record<ConsoleLevel, string[]>;

const resetCaptured = () => {
  captured = { debug: [], info: [], log: [], warn: [], error: [] };
};
resetCaptured();

// Plain functions rather than vi.spyOn, so a test's vi.restoreAllMocks() or
// vi.resetAllMocks() cannot switch the capture off. A test that spies on a
// console method itself still sees every call first.
for (const level of CONSOLE_LEVELS) {
  console[level] = (...args: unknown[]) => {
    captured[level].push(args.map(formatArgument).join(' '));
  };
}

beforeEach(resetCaptured);

afterEach(() => {
  const unasserted = ASSERTED_LEVELS.flatMap((level) =>
    captured[level].map((line) => `console.${level}: ${line}`)
  );
  if (unasserted.length > 0) {
    throw new Error(
      `The test logged output it does not assert on. Read it with takeConsole():\n${unasserted.join('\n')}`
    );
  }
});

/**
 * The lines the current test has written to console[level] so far, which
 * then count as asserted. Each call returns only lines written since the
 * previous call.
 */
export function takeConsole(level: ConsoleLevel): string[] {
  const lines = captured[level];
  captured[level] = [];
  return lines;
}

/**
 * Asserts that the test's warnings and errors so far are exactly what
 * `count` rejected, unauthenticated requests log, and takes them: one
 * "Client error occurred" warning each, naming why the request was rejected,
 * and no errors.
 */
export function takeUnauthenticatedRequestLogs(
  count = 1,
  reason: 'missing_token' | 'rejected_token' = 'missing_token'
): void {
  const warnings = takeConsole('warn');
  expect(warnings).toHaveLength(count);
  for (const line of warnings) {
    expect(line).toContain('Client error occurred');
    expect(line).toContain(`"reason":"${reason}"`);
  }
  expect(takeConsole('error')).toEqual([]);
}

/**
 * A fresh app and the bindings to pass to app.request(). DB is the real D1
 * database every test in the file shares, so a test that counts rows uses a
 * user id of its own.
 */
export function createTestEnv() {
  const env = {
    ENVIRONMENT: 'test',
    CLERK_SECRET_KEY: 'test-clerk-key',
    CLERK_PUBLISHABLE_KEY: 'test-clerk-publishable-key',
    DB: workerEnv.DB,
    API_RATE_LIMITER: workerEnv.API_RATE_LIMITER,
    HABITS_RATE_LIMITER: workerEnv.HABITS_RATE_LIMITER,
    PROGRESS_RATE_LIMITER: workerEnv.PROGRESS_RATE_LIMITER,
  };

  const app = new Hono();

  return { app, env };
}

interface MockClerkEmail {
  id: string;
  emailAddress: string;
  verification: { status: string } | null;
}

// Mock Clerk state - must be prefixed with 'mock' for Vitest
const mockClerkState = {
  userId: 'test-user-123',
  isAuthenticated: true,
  usersById: new Map<
    string,
    {
      primaryEmailAddressId?: string | null;
      emailAddresses: MockClerkEmail[];
    }
  >(),
  userLookupError: null as Error | null,
};

// Mock the Clerk SDK verification at the top level
vi.mock('@clerk/backend', () => {
  return {
    createClerkClient: () => ({
      authenticateRequest: (req: Request) => {
        const authHeader = req.headers.get('Authorization');
        const isActuallyAuthenticated =
          mockClerkState.isAuthenticated &&
          !!authHeader &&
          authHeader.startsWith('Bearer ') &&
          !authHeader.toLowerCase().includes('invalid');

        return Promise.resolve({
          isAuthenticated: isActuallyAuthenticated,
          reason: isActuallyAuthenticated ? undefined : 'test-reason',
          toAuth: () => ({
            userId: mockClerkState.userId,
            sessionId: 'test-session',
            sessionClaims: {
              iss: 'https://clerk.test',
              aud: 'test-app',
              exp: Math.floor(Date.now() / 1000) + 3600,
              iat: Math.floor(Date.now() / 1000),
              nbf: Math.floor(Date.now() / 1000),
            },
          }),
        });
      },
      users: {
        getUser: (userId: string) => {
          if (mockClerkState.userLookupError) {
            return Promise.reject(mockClerkState.userLookupError);
          }
          const profile = mockClerkState.usersById.get(userId);
          return Promise.resolve({
            id: userId,
            primaryEmailAddressId: profile?.primaryEmailAddressId ?? null,
            emailAddresses: profile?.emailAddresses ?? [],
          });
        },
      },
    }),
  };
});

/**
 * Mocks authentication to bypass Clerk verification
 */
export function mockAuthentication(
  userId = 'test-user-123',
  authenticated = true,
  options?: {
    verifiedEmails?: string[];
    unverifiedEmails?: string[];
  }
) {
  mockClerkState.userId = userId;
  mockClerkState.isAuthenticated = authenticated;
  mockClerkState.userLookupError = null;
  if (options) {
    const emailAddresses: MockClerkEmail[] = [
      ...(options.verifiedEmails ?? []).map((emailAddress, index) => ({
        id: `em_v_${index}`,
        emailAddress,
        verification: { status: 'verified' },
      })),
      ...(options.unverifiedEmails ?? []).map((emailAddress, index) => ({
        id: `em_u_${index}`,
        emailAddress,
        verification: { status: 'unverified' },
      })),
    ];
    mockClerkState.usersById.set(userId, {
      primaryEmailAddressId:
        emailAddresses.find((e) => e.verification?.status === 'verified')?.id ??
        null,
      emailAddresses,
    });
  }
}

export function mockClerkUserLookupError(error: Error | null) {
  mockClerkState.userLookupError = error;
}

/**
 * Reset all mocks between tests
 */
export function resetMocks() {
  vi.resetAllMocks();
}
