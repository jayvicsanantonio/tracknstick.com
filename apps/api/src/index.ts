// Entry point of the Track N' Stick API Worker.
// Builds the Hono app: global middleware, the /api/v1 and /health routes, and the error handler.

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getSecurityConfig } from './config/security.js';
import {
  withFailureHandling,
  withRateLimitFailureHandling,
} from './middlewares/middlewareFailureHandler.js';
import { rateLimit } from './middlewares/rateLimit.js';
import logger from './utils/logger.js';
import { habitRoutes } from './routes/habits.js';
import progressRoutes from './routes/progress.js';
import { achievementRoutes } from './routes/achievements.js';
import { accountRoutes } from './routes/account.js';
import { chatRoutes } from './routes/chat.js';
import { healthRoutes } from './routes/health.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { securityHeaders } from './middlewares/securityHeaders.js';
import type { AppEnv } from './types/index.js';

const app = new Hono<AppEnv>();

// 3. Rate limiting - Block excessive requests before processing (with failure handling)
app.use('*', withRateLimitFailureHandling(rateLimit()));

// 4. CORS - Handle cross-origin requests with environment-aware configuration (with failure handling)
app.use(
  '*',
  withFailureHandling('cors_middleware', async (c, next) => {
    const config = getSecurityConfig(
      c.env.ENVIRONMENT,
      c.env.EXTRA_ALLOWED_ORIGINS
    );
    return cors({
      origin: config.cors.origins,
      allowMethods: config.cors.methods,
      allowHeaders: config.cors.allowedHeaders,
      credentials: config.cors.credentials,
      maxAge: 86400,
    })(c, next);
  })
);

// 5. Security headers - Set security headers based on environment (with failure handling)
app.use('*', withFailureHandling('security_headers', securityHeaders()));

// Log application startup
app.use('*', async (c, next) => {
  logger.info(
    `Application invocation in ${c.env.ENVIRONMENT || 'unknown'} environment`
  );
  await next();
});

// Set up API routes
app.route('/api/v1/account', accountRoutes);
app.route('/api/v1/habits', habitRoutes);
app.route('/api/v1/progress', progressRoutes);
app.route('/api/v1/achievements', achievementRoutes);
app.route('/api/v1/chat', chatRoutes);

// Health check routes - no authentication required
app.route('/health', healthRoutes);

// 404 handler for unmatched routes
app.notFound((c) => {
  const { path } = c.req;
  const { method } = c.req;
  logger.warn(`Route not found: ${method} ${path}`);

  return c.json(
    {
      error: {
        message: `Cannot ${method} ${path}`,
        code: 'not_found',
      },
    },
    404
  );
});

// Global error handler: response detail depends on the environment
app.onError(errorHandler);

// Export the app for the worker runtime
export default app;
