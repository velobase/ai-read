import type { BillingAction, ModelPrice, Task } from '@/api-client/billing';

type Unit = BillingAction['unit'];

// Keep a duration representable in whole seconds in a PostgreSQL int4.
// These limits apply to campaign/task settings, never to model output or requests.
export const MAX_INTEGER = 2_147_483_647;
export const MAX_SECONDS = MAX_INTEGER;
export const MAX_HOURS = Math.floor(MAX_SECONDS / 3600);
export const MAX_DAYS = Math.floor(MAX_HOURS / 24);
export const DAILY_WAIT_HOURS = 23;

export function billingUnits(action: string): readonly Unit[] {
  if (action === 'fiction.turn' || action.startsWith('reading.'))
    return ['request', 'character', 'token'];
  if (action === 'fiction.image' || /^studio\.image(?:\.|$)/.test(action))
    return ['request', 'image'];
  if (/^studio\.video(?:\.|$)/.test(action)) return ['request', 'second'];
  // Additional units need a quantity supplied by the implementing service.
  return ['request'];
}

export function needsExchangeRate(model: ModelPrice) {
  return model.inputPrice > 0 || model.outputPrice > 0 || model.cachePrice > 0;
}

// The ledger settles integer credits. Validate the rate itself before it is
// multiplied by measured usage, including separate input, cache and output.
export function validModelRates(model: ModelPrice) {
  return [model.inputPrice, model.outputPrice, model.cachePrice].every((rate) => {
    if (rate === 0) return true;
    const credits = rate * model.creditsPerUsd;
    return credits / 1_000_000 > 0 && credits <= MAX_INTEGER;
  });
}

export function validActionRate(action: BillingAction) {
  if (action.unit === 'request') return true;
  const counters = action.unit === 'token' ? 3 : 1;
  return Number.isSafeInteger(Math.ceil((MAX_INTEGER * counters * action.price) / action.per));
}

export function maxGoal({ repeat, event }: Pick<Task, 'repeat' | 'event'>) {
  if (
    repeat === 'each' ||
    (repeat === 'daily' && event === 'checkin') ||
    event === 'invite_join' ||
    event === 'invite_qualified'
  )
    return 1;
  return MAX_INTEGER;
}

// Reject recognizable credentials before draft preview and before database storage.
export const credentialText =
  /(?:\b(?:sk[-_]|rk_live_|pk_live_|sk_test_|whsec_|AIza)[a-zA-Z0-9-_.]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer\s+\S{12,})/i;
