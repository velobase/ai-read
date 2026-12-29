// Adapted from velobase-harness/packages/credits/src/index.ts (MIT, see LICENSE).
import { z } from 'zod';
import { GrantInputSchema } from './grant';
import { FreezeInputSchema } from './freeze';
import { ConsumeInputSchema } from './consume';
import { UnfreezeInputSchema } from './unfreeze';

export type Grant = z.input<typeof GrantInputSchema>;
type Freeze = z.input<typeof FreezeInputSchema>;
type Consume = z.input<typeof ConsumeInputSchema>;
type Unfreeze = z.input<typeof UnfreezeInputSchema>;

// The adapter receives the transaction that owns the wallet lock. Fulfilment
// and settling a prior reservation must work even after new spending is paused.
export function createCredits<Parts>(options: {
  enabled: boolean;
  ledger: {
    grant(input: Grant): Promise<void>;
    freeze(input: Freeze): Promise<Parts>;
    consume(input: Consume): Promise<void>;
    unfreeze(input: Unfreeze): Promise<void>;
  };
}) {
  function newOperation() {
    if (!options.enabled) throw new Error('New credit operations are disabled');
  }
  async function validatedGrant(input: Grant) {
    const data = GrantInputSchema.parse(input);
    if (data.startsAt && data.expiresAt && data.expiresAt <= data.startsAt)
      throw new z.ZodError([
        { code: 'custom', path: ['expiresAt'], message: 'Expiry must follow the start date' },
      ]);
    return options.ledger.grant(data);
  }
  return {
    async grant(input: Grant) {
      newOperation();
      return validatedGrant(input);
    },
    settleGrant: validatedGrant,
    async freeze(input: Freeze) {
      newOperation();
      return options.ledger.freeze(FreezeInputSchema.parse(input));
    },
    async consume(input: Consume) {
      return options.ledger.consume(ConsumeInputSchema.parse(input));
    },
    async unfreeze(input: Unfreeze) {
      return options.ledger.unfreeze(UnfreezeInputSchema.parse(input));
    },
  };
}
