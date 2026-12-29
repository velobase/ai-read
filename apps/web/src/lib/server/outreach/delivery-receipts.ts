import 'server-only';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import { logException } from '@/logger';
import type { OutreachConfig } from '@/api-client/outreach';
import { expoError, receipts, type Endpoint } from './delivery-providers';

export function retryAt(config: OutreachConfig, attempts: number, retryAfter = 0) {
  const base = config.retryMinutes * 60_000 * 2 ** Math.min(15, attempts - 1);
  return new Date(Date.now() + Math.max(retryAfter, base * (1 + Math.random() * 0.2)));
}

// Never invalidate a refreshed token, or a subscription moved to another account.
export async function disableEndpoint(
  tx: Prisma.TransactionClient,
  userId: string,
  installation: string,
  provider: string,
  fingerprint: string,
  endpoint?: Endpoint | null,
) {
  await tx.$executeRaw`UPDATE outreach_endpoint SET enabled=false,updated_at=now()
    WHERE user_id=${userId} AND installation_id=${installation} AND enabled AND (
      (${provider}='web' AND subscription=${JSON.stringify(endpoint?.subscription ?? null)}::jsonb) OR
      (${provider}='fcm' AND encode(sha256(convert_to(native_token,'UTF8')),'hex')=${fingerprint}) OR
      (${provider}='expo' AND encode(sha256(convert_to(token,'UTF8')),'hex')=${fingerprint})
    )`;
}

type Ticket = {
  id: string;
  provider_id: string;
  delivery_id: string;
  recipient_digest: string;
  installation_id: string;
  sent_at: Date;
  receipt_attempts: number;
  attempts: number;
};
type Receipt = Awaited<ReturnType<typeof receipts>>[string];

async function saveReceipt(config: OutreachConfig, ticket: Ticket, receipt?: Receipt) {
  const failure = receipt?.status === 'error' ? expoError(receipt) : undefined;
  if (failure)
    logException('outreach.expo.rejected', failure, {
      deliveryId: ticket.delivery_id,
      attemptId: ticket.id,
      providerId: ticket.provider_id,
    });
  if (!failure) {
    // An absent receipt is ambiguous. Keep polling until Expo expires the ticket;
    // lack of a receipt is never a reason to resend a previously accepted push.
    const expired = Date.now() - ticket.sent_at.getTime() >= 86_400_000;
    const ok = receipt?.status === 'ok';
    const again = new Date(
      Date.now() + Math.min(60, 5 * 2 ** Math.min(4, ticket.receipt_attempts - 1)) * 60_000,
    );
    await database.$executeRaw`UPDATE outreach_attempt SET updated_at=now(),
      receipt_due_at=${ok || expired ? null : again}::timestamptz,
      receipt_at=CASE WHEN ${ok} THEN now() END,
      last_error=${ok ? null : expired ? 'expo_receipt_expired' : 'expo_receipt_missing'}
      WHERE id=${ticket.id} AND provider_id=${ticket.provider_id}
        AND receipt_attempts=${ticket.receipt_attempts} AND status='sent' AND receipt_at IS NULL`;
    return;
  }

  await database.$transaction(async (tx) => {
    const [job] = await tx.$queryRaw<
      {
        user_id: string;
        strategy: string;
        channels: string[];
        status: string;
        deleted_at: Date | null;
        opened_at: Date | null;
      }[]
    >`
      SELECT user_id,strategy,channels,status,deleted_at,opened_at FROM outreach_delivery
      WHERE id=${ticket.delivery_id} FOR UPDATE`;
    if (!job || job.status === 'sending') return;
    const active = ['sent', 'queued'].includes(job.status) && !job.deleted_at && !job.opened_at;
    const retry = active && failure.retryable && ticket.attempts <= config.maxRetries;
    const changed =
      await tx.$executeRaw`UPDATE outreach_attempt SET status=${retry ? 'retry' : 'failed'},
      receipt_due_at=NULL,receipt_at=now(),last_error=${failure.code},updated_at=now()
      WHERE id=${ticket.id} AND provider_id=${ticket.provider_id} AND status='sent'
        AND receipt_at IS NULL AND receipt_attempts=${ticket.receipt_attempts}`;
    if (!changed) return;
    if (failure.disableEndpoint) {
      await disableEndpoint(
        tx,
        job.user_id,
        ticket.installation_id,
        'expo',
        ticket.recipient_digest,
      );
    }
    if (!active) return;
    const [other] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM outreach_attempt WHERE delivery_id=${ticket.delivery_id} AND status='sent' LIMIT 1`;
    const fallback = !other && job.strategy === 'fallback' && job.channels.at(-1) !== 'push';
    if (retry || fallback) {
      const due = retry ? retryAt(config, ticket.attempts) : new Date();
      await tx.$executeRaw`UPDATE outreach_delivery SET status='queued',dispatch_after=now(),last_error=${failure.code},
        due_at=CASE WHEN status='queued' THEN greatest(due_at,${due}) ELSE ${due} END
        WHERE id=${ticket.delivery_id}`;
    } else if (!other && job.status === 'sent') {
      await tx.$executeRaw`UPDATE outreach_delivery SET status='failed',last_error=${failure.code}
        WHERE id=${ticket.delivery_id}`;
    }
  });
}

export async function pollReceipts(config: OutreachConfig) {
  const tickets = await database.$queryRaw<Ticket[]>`
    WITH due AS (
      SELECT id FROM outreach_attempt WHERE provider='expo' AND provider_id IS NOT NULL
        AND status='sent' AND receipt_due_at<=now()
      ORDER BY receipt_due_at LIMIT 250 FOR UPDATE SKIP LOCKED
    )
    UPDATE outreach_attempt a SET receipt_due_at=now()+interval '2 minutes',
      receipt_attempts=receipt_attempts+1,updated_at=now()
    FROM due WHERE a.id=due.id RETURNING a.id,a.provider_id,a.delivery_id,
      a.recipient_digest,a.installation_id,a.sent_at,a.receipt_attempts,a.attempts`;
  if (!tickets.length) return;
  const ids = tickets.map((t) => t.provider_id);
  let response: Record<string, Receipt> = {};
  try {
    response = await receipts(ids);
  } catch (error) {
    logException('outreach.expo.receipts', error, { providerIds: ids });
  }
  for (const ticket of tickets) {
    try {
      await saveReceipt(config, ticket, response[ticket.provider_id]);
    } catch (error) {
      logException('outreach.expo.receipt_write', error, {
        deliveryId: ticket.delivery_id,
        attemptId: ticket.id,
      });
    }
  }
}
