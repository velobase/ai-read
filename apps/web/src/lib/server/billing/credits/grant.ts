// From velobase-harness @velobase/credits, MIT (see LICENSE).
import { z } from 'zod';
import { BillingBusinessTypeSchema, BillingSourceSchema } from './shared';

export const GrantInputSchema = z.object({
  userId: z.string().trim().min(1).max(255),
  wallet: z.string().trim().min(1).max(255).optional(),
  source: BillingSourceSchema.optional(),
  amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  outerBizId: z.string().trim().min(1).max(255),
  businessType: BillingBusinessTypeSchema.optional(),
  referenceId: z.string().optional(),
  description: z.string().optional(),
  startsAt: z.date().nullable().optional(),
  expiresAt: z.date().nullable().optional(),
});
