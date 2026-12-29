// From velobase-harness @velobase/credits, MIT (see LICENSE).
import { z } from 'zod';

export const UnfreezeInputSchema = z.object({
  businessId: z.string().trim().min(1).max(255),
});
