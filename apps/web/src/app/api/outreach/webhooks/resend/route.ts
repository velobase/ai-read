import { createHmac, timingSafeEqual } from 'node:crypto';
import { database } from '@/prisma/database';
import { logException, observedRoute, currentRequestId } from '@/logger';

export const runtime = 'nodejs';

// Svix signs the exact bytes on the wire. Read JSON only after authentication.
function verified(headers: Headers, raw: Buffer, secret: string) {
  const id = headers.get('svix-id');
  const time = headers.get('svix-timestamp');
  const signatures = headers.get('svix-signature');
  if (
    !id ||
    !time ||
    !signatures ||
    !/^\d+$/.test(time) ||
    Math.abs(Date.now() / 1000 - Number(time)) > 300
  )
    return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (!key.length) return false;
  const expected = createHmac('sha256', key).update(`${id}.${time}.`).update(raw).digest();
  return signatures.split(/\s+/).some((part) => {
    if (!part.startsWith('v1,')) return false;
    const actual = Buffer.from(part.slice(3), 'base64');
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  });
}

type Webhook = {
  type: string;
  created_at: string;
  data: {
    email_id: string;
    from: string;
    tags?: { bypage_delivery?: string };
    click?: { link?: string };
  };
};

function address(value: string) {
  return (value.match(/<([^<>]+)>$/)?.[1] || value).trim().toLowerCase();
}

function contentClick(link: string | undefined, id: string) {
  if (!link || !URL.canParse(link) || !process.env.APP_ORIGIN) return false;
  const url = new URL(link);
  return (
    url.origin === new URL(process.env.APP_ORIGIN).origin &&
    url.pathname === '/me/notifications' &&
    url.searchParams.get('deliveryId') === id
  );
}

async function receive(event: Webhook) {
  const { type, data } = event;
  const id = data?.tags?.bypage_delivery;
  if (
    !id ||
    !data.from ||
    !process.env.OUTREACH_EMAIL_FROM ||
    address(data.from) !== address(process.env.OUTREACH_EMAIL_FROM)
  )
    return;
  if (
    ![
      'email.sent',
      'email.delivered',
      'email.bounced',
      'email.complained',
      'email.failed',
      'email.suppressed',
      'email.opened',
      'email.clicked',
    ].includes(type)
  )
    return;
  if (type === 'email.clicked' && !contentClick(data.click?.link, id)) return;
  const at = new Date(event.created_at);
  if (!data.email_id || !Number.isFinite(at.getTime()))
    throw new Error('Invalid Resend event date or email ID');
  const bounce = type === 'email.bounced' || type === 'email.suppressed';
  const failed = bounce || type === 'email.failed';
  const complaint = type === 'email.complained';
  await database.$transaction(async (tx) => {
    // Lock the profile first as unsubscribe does. Duplicate events cannot disable
    // email again if the user has explicitly re-enabled it since the first event.
    if (bounce || complaint) {
      await tx.$queryRaw`SELECT user_id FROM outreach_profile WHERE user_id=(
        SELECT user_id FROM outreach_delivery WHERE id=${id}) FOR UPDATE`;
    }
    const [delivery] = await tx.$queryRaw<
      {
        user_id: string;
        provider_id: string | null;
        recipient_digest: string;
        is_test: boolean;
        bounced_at: Date | null;
        complained_at: Date | null;
      }[]
    >`SELECT d.user_id,d.bounced_at,d.complained_at,d.is_test,a.provider_id,a.recipient_digest
      FROM outreach_delivery d JOIN outreach_attempt a ON a.delivery_id=d.id
      WHERE d.id=${id} AND a.provider='resend' AND a.channel='email' FOR UPDATE OF d,a`;
    if (!delivery) return;
    if (delivery.provider_id && delivery.provider_id !== data.email_id) {
      throw new Error('Resend email ID does not match the delivery', {
        cause: { deliveryId: id, providerId: data.email_id },
      });
    }
    // Provider callbacks can beat the send response and arrive out of order.
    // Retain each event’s earliest timestamp and never overwrite a rejection.
    await tx.$executeRaw`UPDATE outreach_attempt SET provider_id=${data.email_id},
      status=CASE WHEN ${failed} OR (status='failed' AND receipt_at IS NOT NULL)
        THEN 'failed' ELSE 'sent' END,updated_at=now(),receipt_at=least(receipt_at,${at}),
      last_error=CASE WHEN ${failed} THEN ${type} WHEN receipt_at IS NULL THEN NULL ELSE last_error END,
      sent_at=least(sent_at,${at}),delivered_at=least(delivered_at,${type === 'email.delivered' ? at : null}::timestamptz)
      WHERE delivery_id=${id} AND provider='resend'`;
    await tx.$executeRaw`UPDATE outreach_delivery d SET sent_at=least(sent_at,${at}),
      delivered_at=least(delivered_at,${type === 'email.delivered' ? at : null}::timestamptz),
      opened_channel=CASE WHEN ${type === 'email.opened' || type === 'email.clicked'} AND (opened_at IS NULL OR opened_at>${at}) THEN 'email' ELSE opened_channel END,
      opened_at=least(opened_at,${type === 'email.opened' || type === 'email.clicked' ? at : null}::timestamptz),
      clicked_at=least(clicked_at,${type === 'email.clicked' ? at : null}::timestamptz),
      bounced_at=least(bounced_at,${bounce ? at : null}::timestamptz),
      complained_at=least(complained_at,${complaint ? at : null}::timestamptz),
      last_error=CASE WHEN ${failed} THEN ${type} ELSE last_error END,
      status=CASE WHEN status='sent' AND ${failed} AND NOT EXISTS(
        SELECT FROM outreach_attempt a WHERE a.delivery_id=d.id AND a.status='sent'
      ) THEN 'failed' ELSE status END WHERE id=${id}`;
    if (
      !delivery.is_test &&
      ((bounce && !delivery.bounced_at) || (complaint && !delivery.complained_at))
    ) {
      await tx.$executeRaw`UPDATE outreach_profile p SET preferences=p.preferences||'{"email":false}'::jsonb
        FROM "User" u WHERE p.user_id=${delivery.user_id} AND u.id=p.user_id
        AND encode(sha256(convert_to(u.email,'UTF8')),'hex')=${delivery.recipient_digest}`;
    }
  });
}

async function handlePOST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 503 });
  try {
    const raw = Buffer.from(await request.arrayBuffer());
    if (!verified(request.headers, raw, secret)) return new Response(null, { status: 401 });
    await receive(JSON.parse(raw.toString('utf8')));
    return new Response(null, { status: 204 });
  } catch (error) {
    logException('outreach.resend.webhook', error, {
      eventId: request.headers.get('svix-id'),
      requestId: currentRequestId(),
    });
    return new Response(null, { status: 500 });
  }
}

export const POST = observedRoute(
  'api.outreach.webhook',
  handlePOST,
  '/api/outreach/webhooks/resend',
);
