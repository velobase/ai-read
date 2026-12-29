// From velobase-harness @velobase/credits, MIT (see LICENSE).
import { z } from 'zod';

export const ConsumeInputSchema = z.object({
  businessId: z.string().trim().min(1).max(255),
  actualAmount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(), // Optional: actual amount to consume
});
