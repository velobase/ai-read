import type { Trigger } from './billing';

export type BillingPrompt = { trigger: Trigger; action?: string };

const listeners = new Set<(prompt: BillingPrompt) => void>();

export function onBillingPrompt(listener: (prompt: BillingPrompt) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openBilling(prompt: BillingPrompt = { trigger: 'store' }) {
  for (const listener of listeners) listener(prompt);
}

/** Both streaming fiction errors and HTTP failures carry the metered action. */
export function reportBillingFailure(status: number, body: unknown) {
  const fields = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const code = fields.code || fields.error;
  if (status !== 402 && code !== 'insufficient_credits' && code !== 'membership_required') return;
  openBilling({
    trigger: code === 'membership_required' ? 'membership' : 'insufficient',
    action: typeof fields.action === 'string' ? fields.action : undefined,
  });
}

// A durable translation job can report the same billing failure on every manifest poll.
// Keep the latch per reader, independent of other tabs, accounts and loaded books.
export function translationBilling() {
  let last = '';
  function report(scope: string, code: string) {
    const next = scope + '|' + code;
    if (last !== next) reportBillingFailure(402, { code, action: 'reading.translate' });
    last = next;
    return code;
  }
  const reset = () => {
    last = '';
  };
  return {
    reset,
    observe(scope: string, edition?: { chapters: { error?: string }[] } | null) {
      const code = edition?.chapters.find(
        (c) => c.error === 'insufficient_credits' || c.error === 'membership_required',
      )?.error;
      if (code) return report(scope, code);
      reset();
      return '';
    },
    reject(scope: string, cause: unknown) {
      const e = cause as {
        status?: number;
        cause?: { status?: number; response?: { code?: string }; code?: string };
      };
      if ((e?.status ?? e?.cause?.status) !== 402) return '';
      return report(scope, e.cause?.response?.code || e.cause?.code || 'insufficient_credits');
    },
  };
}

const updates = new Set<() => void>();
export function onBalanceChange(listener: () => void) {
  updates.add(listener);
  return () => {
    updates.delete(listener);
  };
}
export function notifyBalanceChange() {
  for (const listener of updates) listener();
}
