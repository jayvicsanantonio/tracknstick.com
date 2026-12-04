// Routes for cross-app account linking (/api/v1/account).
// Allows users who signed up with different emails on Track N' Stick and PokéHabit
// to connect their accounts via a short-lived one-time code.

import { Hono } from 'hono';
import { redeemLinkCodeSchema } from '@tracknstick/contracts';
import type { AppEnv } from '../types/index.js';
import { clerkMiddleware } from '../middlewares/clerkMiddleware.js';
import { withClerkFailureHandling } from '../middlewares/middlewareFailureHandler.js';
import {
  getValidated,
  validateRequest,
} from '../middlewares/validateRequest.js';
import * as identityService from '../services/identity.service.js';

const app = new Hono<AppEnv>();
const requireAuth = withClerkFailureHandling(clerkMiddleware());

app.get('/links', requireAuth, async (c) => {
  const { userId } = c.get('auth');
  const status = await identityService.getAccountLinkStatus(c.env.DB, userId);
  return c.json(status);
});

app.post('/link-code', requireAuth, async (c) => {
  const { userId } = c.get('auth');
  const created = await identityService.createAccountLinkCode(
    c.env.DB,
    userId,
    'tracknstick'
  );
  return c.json(created, 201);
});

app.post(
  '/link',
  requireAuth,
  validateRequest(redeemLinkCodeSchema, 'json'),
  async (c) => {
    const { userId } = c.get('auth');
    const { code } = getValidated(c, 'json', redeemLinkCodeSchema);
    const result = await identityService.redeemAccountLinkCode(c.env.DB, {
      currentCanonicalId: userId,
      currentProvider: 'tracknstick',
      rawCode: code,
    });
    return c.json(result);
  }
);

export { app as accountRoutes };
