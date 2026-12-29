import { database } from '@/prisma/database';
import { logException, observedRoute, currentRequestId } from '@/logger';

export const runtime = 'nodejs';

function page(message: string, confirm = false, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>LeafRead</title><style>
      body{font:17px/1.6 system-ui;color:#15362c;background:#faf9f6;margin:15vh auto;max-width:30rem;padding:1.5rem}
      button{background:#184736;color:white;font:inherit;border:none;border-radius:12px;cursor:pointer;padding:.65rem 1.15rem}
    </style><main><h1>LeafRead</h1><p>${message}</p>
    ${confirm ? '<form method="post"><button name="List-Unsubscribe" value="One-Click">Unsubscribe · 确认退订</button></form>' : ''}
    </main></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      },
    },
  );
}

function tokenFrom(request: Request) {
  const token = new URL(request.url).searchParams.get('token');
  return token && /^[a-f0-9-]{72}$/.test(token) ? token : null;
}

function invalid() {
  return page('Invalid unsubscribe link. 退订链接无效。', false, 400);
}

// Link scanners and prefetchers must never change user preferences.
function handleGET(request: Request) {
  if (!tokenFrom(request)) return invalid();
  return page(
    'Stop receiving email notifications from LeafRead?<br>要退订 LeafRead 的邮件通知吗？',
    true,
  );
}

async function handlePOST(request: Request) {
  const token = tokenFrom(request);
  if (!token) return invalid();
  try {
    const contentType = request.headers.get('content-type') || '';
    if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)\b/i.test(contentType))
      return invalid();
    const data = await request.formData();
    if (data.get('List-Unsubscribe') !== 'One-Click') return invalid();
    const known = await database.$transaction(async (tx) => {
      const [profile] = await tx.$queryRaw<{ user_id: string; enabled: boolean }[]>`
        SELECT user_id,preferences->'email'='true'::jsonb AS enabled FROM outreach_profile
        WHERE unsubscribe_token=${token} FOR UPDATE`;
      if (!profile) return false;
      if (profile.enabled) {
        await tx.$executeRaw`UPDATE outreach_profile SET preferences=preferences||'{"email":false}'::jsonb
          WHERE user_id=${profile.user_id}`;
        await tx.$executeRaw`UPDATE outreach_delivery SET unsubscribed_at=coalesce(unsubscribed_at,now())
          WHERE id=(SELECT d.id FROM outreach_delivery d JOIN outreach_attempt a ON a.delivery_id=d.id
            WHERE d.user_id=${profile.user_id} AND NOT d.is_test AND a.channel='email' AND a.sent_at IS NOT NULL
            ORDER BY a.sent_at DESC LIMIT 1)`;
      }
      return true;
    });
    return known
      ? page(
          'You have unsubscribed from LeafRead email notifications.<br>已退订 LeafRead 的邮件通知。',
        )
      : invalid();
  } catch (error) {
    logException('outreach.unsubscribe', error, { requestId: currentRequestId() });
    return page('Please try again later. 请稍后重试。', false, 500);
  }
}

export const GET = observedRoute(
  'api.outreach.unsubscribe',
  handleGET,
  '/api/outreach/unsubscribe',
);
export const POST = observedRoute(
  'api.outreach.unsubscribe',
  handlePOST,
  '/api/outreach/unsubscribe',
);
