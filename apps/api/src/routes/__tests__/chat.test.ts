// Exercises the chat route's per-user rate limit with a real local limiter.
// The limiter is the Rate Limiting binding vitest.config.ts gives the workers project.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env as workerEnv } from 'cloudflare:workers';
import { Hono } from 'hono';
import type { AppEnv } from '../../types/index.js';
import { mockAuthentication, takeConsole } from '../../tests/setup.js';
import { chatRoutes } from '../chat.js';
import * as chatService from '../../services/chat.service.js';
import { errorHandler } from '../../middlewares/errorHandler.js';

const RATE_LIMIT_PERIOD_MS = 60_000;
const WINDOW_SAFETY_MARGIN_MS = 3_000;

async function waitPastMinuteBoundary() {
  const remainingMs =
    RATE_LIMIT_PERIOD_MS - (Date.now() % RATE_LIMIT_PERIOD_MS);
  if (remainingMs < WINDOW_SAFETY_MARGIN_MS) {
    await new Promise((resolve) => setTimeout(resolve, remainingMs + 100));
  }
}

// Only the model call is stubbed: the rest of the AI SDK, and the Workers AI
// provider that builds the model, are the real ones.
vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  streamText: vi.fn(() => ({
    toTextStreamResponse: () => new Response('streamed'),
  })),
}));

// The limit vitest.config.ts gives the binding, the same as wrangler.toml's.
const REQUESTS_PER_MINUTE = 10;

describe('chat route rate limit', () => {
  beforeAll(waitPastMinuteBoundary);

  const env = {
    ENVIRONMENT: 'test',
    CLERK_SECRET_KEY: 'test-clerk-key',
    CLERK_PUBLISHABLE_KEY: 'test-clerk-publishable-key',
    AI: {},
    PINECONE_API_KEY: 'k',
    CHAT_RATE_LIMITER: workerEnv.CHAT_RATE_LIMITER,
  };

  beforeEach(() => {
    vi.spyOn(chatService, 'retrieveContext').mockResolvedValue('');
    vi.spyOn(chatService, 'getSystemPrompt').mockReturnValue('system');
  });

  function ask(userId: string) {
    mockAuthentication(userId);

    const app = new Hono<AppEnv>();
    app.route('/api/v1/chat', chatRoutes);
    app.onError(errorHandler);

    return app.request(
      '/api/v1/chat',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-token',
        },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'how do I start?' }],
        }),
      },
      env
    );
  }

  it('answers 429 once a user exceeds their limit, without affecting other users', async () => {
    for (let i = 0; i < REQUESTS_PER_MINUTE; i++) {
      const allowed = await ask('user_busy');
      expect(allowed.status).toBe(200);
    }

    const blocked = await ask('user_busy');
    expect(blocked.status).toBe(429);

    const otherUser = await ask('user_quiet');
    expect(otherUser.status).toBe(200);

    const warnings = takeConsole('warn');
    expect(warnings).toHaveLength(4);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Security Event: rate_limit_exceeded'),
        expect.stringContaining('Security Event: middleware_failure'),
        expect.stringContaining(
          'Request blocked due to middleware failure: rate_limit'
        ),
        expect.stringContaining('Client error occurred'),
      ])
    );
  });
});
