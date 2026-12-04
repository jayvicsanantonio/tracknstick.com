// Request and response shapes for cross-app account linking (/api/v1/account).

import { z } from 'zod';

export const identityProviderSchema = z.enum(['tracknstick', 'pokehabit']);
export type IdentityProvider = z.infer<typeof identityProviderSchema>;

export const redeemLinkCodeSchema = z.object({
  code: z.string().trim().min(4).max(24),
});

export const accountLinksResponseSchema = z.object({
  linkedProviders: z.array(identityProviderSchema),
  isLinked: z.boolean(),
});

export const createLinkCodeResponseSchema = z.object({
  code: z.string(),
  expiresAt: z.string(),
});

export const redeemLinkCodeResponseSchema = z.object({
  message: z.string(),
  linkedProviders: z.array(identityProviderSchema),
  isLinked: z.boolean(),
});

export type RedeemLinkCodeRequest = z.input<typeof redeemLinkCodeSchema>;
export type AccountLinksResponse = z.infer<typeof accountLinksResponseSchema>;
export type CreateLinkCodeResponse = z.infer<
  typeof createLinkCodeResponseSchema
>;
export type RedeemLinkCodeResponse = z.infer<
  typeof redeemLinkCodeResponseSchema
>;
