// Secure JWT authentication middleware using Clerk verification
// Replaces unsafe manual JWT parsing with proper cryptographic verification

import { createClerkClient } from '@clerk/backend';
import type { Context, Next } from 'hono';
import type { AuthContext } from '../types/index.js';
import { getSecurityConfig } from '../config/security.js';
import { resolveCanonicalUserId } from '../services/identity.service.js';
import { BaseError, UnauthorizedError } from '../utils/errors.js';
import logger from '../utils/logger.js';
import type { AppEnv } from '../types/index.js';

/**
 * Generates a unique request ID for tracking
 */
function generateRequestId(): string {
  return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

export const clerkMiddleware = () => async (c: Context<AppEnv>, next: Next) => {
  try {
    // Validate that secret key is available
    if (!c.env.CLERK_SECRET_KEY) {
      logger.error('Clerk secret key not configured');
      throw new Error('Service configuration error');
    }

    const clerkClient = createClerkClient({
      secretKey: c.env.CLERK_SECRET_KEY,
    });

    let externalUserId: string;

    try {
      // Use Clerk's authenticateRequest method (recommended for HTTP requests)
      const requestState = await clerkClient.authenticateRequest(c.req.raw, {
        publishableKey: c.env.CLERK_PUBLISHABLE_KEY,
        // jwtKey: c.env.CLERK_JWT_KEY, // Optional for networkless verification
        // Accept only tokens issued to an origin this environment serves --
        // the same list CORS allows. An empty list makes Clerk skip the
        // check, so a token issued to any origin would be accepted.
        authorizedParties: getSecurityConfig(
          c.env.ENVIRONMENT,
          c.env.EXTRA_ALLOWED_ORIGINS
        ).cors.origins,
      });

      // A rejection is not logged here: the error handler logs each 401
      // once, with the reason carried in the error's details.
      if (!requestState.isAuthenticated) {
        throw new UnauthorizedError('Authentication required', {
          reason: c.req.header('Authorization')
            ? 'rejected_token'
            : 'missing_token',
          clerkReason: requestState.reason,
        });
      }

      const auth = requestState.toAuth();

      if (!auth.userId) {
        throw new UnauthorizedError('Authentication required', {
          reason: 'rejected_token',
          clerkReason: 'no user id in the session',
        });
      }

      externalUserId = auth.userId;
    } catch (authError: unknown) {
      if (authError instanceof UnauthorizedError) throw authError;

      // Clerk itself rejected the token, for example a bad signature
      throw new UnauthorizedError('Authentication required', {
        reason: 'rejected_token',
        clerkReason:
          authError instanceof Error
            ? authError.message
            : 'Unknown authentication error',
      });
    }

    // Resolve this Clerk user ID onto the canonical users.clerk_user_id shared across apps.
    const canonicalUserId = c.env.DB
      ? await resolveCanonicalUserId(
          c.env.DB,
          clerkClient,
          'tracknstick',
          externalUserId
        )
      : externalUserId;

    const authContext: AuthContext = {
      userId: canonicalUserId,
      externalUserId,
      requestId: generateRequestId(),
    };

    // Set authenticated context in request
    c.set('auth', authContext);

    logger.debug('Authentication successful', {
      userId: canonicalUserId,
      externalUserId,
      path: c.req.path,
      method: c.req.method,
    });

    await next();
  } catch (error: unknown) {
    if (error instanceof BaseError) {
      throw error;
    }

    // Handle configuration errors specifically
    if (
      error instanceof Error &&
      error.message === 'Service configuration error'
    ) {
      throw error;
    }

    // Log unexpected errors but don't expose details
    logger.error(
      'Authentication middleware error',
      error instanceof Error ? error : undefined,
      { path: c.req.path, method: c.req.method }
    );

    throw new UnauthorizedError('Authentication required');
  }
};
