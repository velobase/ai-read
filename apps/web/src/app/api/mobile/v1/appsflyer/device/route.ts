import { z } from 'zod';
import { clientFields } from '@/api-client/request-metadata';
import { observedRoute } from '@/logger';
import { database } from '@/prisma/database';
import { mobileGuest } from '@/lib/server/mobile-ai';
import { requestAttributes } from '@/lib/server/request-metadata';
import {
  MobileAuthError,
  mobileAuthBody,
  mobileAuthFailure,
  requireMobileSession,
} from '@/lib/server/mobile-auth';

export const runtime = 'nodejs';

const token = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{M}\p{N} _.,:+()|&-]{1,120}$/u)
  .optional();
const attribution = z.strictObject({
  source: token,
  campaign: token,
  campaignId: token,
  status: token,
});
const attStatus = z.enum(['authorized', 'notDetermined', 'restricted', 'denied', 'notApplicable']);
const input = z.union([
  z.strictObject({
    uid: z.string().regex(/^[a-zA-Z0-9._-]{8,128}$/),
    version: z.int().positive(),
    attStatus,
    attribution: attribution.optional(),
  }),
  z.strictObject({ uid: z.null(), attStatus }),
]);

async function handlePOST(request: Request) {
  try {
    // Never downgrade an invalid bearer token to an anonymous request.
    const session = request.headers.has('authorization')
      ? await requireMobileSession(request)
      : null;
    const { userId, platform } = session
      ? { userId: session.user.id, platform: session.platform }
      : mobileGuest(request);
    const sessionId = session?.sessionId ?? null;
    const installation = request.headers.get(clientFields.installationId[0]);
    const os = request.headers.get(clientFields.osVersion[0]);
    const parsed = input.safeParse(await mobileAuthBody(request));
    if (
      !parsed.success ||
      !installation ||
      !clientFields.installationId[2].test(installation) ||
      request.headers.get(clientFields.platform[0]) !== platform ||
      request.headers.get(clientFields.environment[0]) !== 'production' ||
      (platform === 'android') !== (parsed.data.attStatus === 'notApplicable')
    )
      throw new MobileAuthError('invalid_request', 400);

    const data = parsed.data;
    const osVersion = os && /^\d+(?:\.\d+){0,3}$/.test(os) ? os : null;
    const denied = platform === 'ios' && data.attStatus !== 'authorized';
    const metadata = requestAttributes(request);
    const model = metadata['device.model.identifier'] ?? metadata['device.model.name'];
    const bound = await database.$transaction(async (tx) => {
      // installation-store usually writes in after(). First launch and consent
      // updates must not race it. Always lock the installation before binding.
      await tx.$executeRaw`
        INSERT INTO device_installation
          (installation_id,platform,os_version,device_id,device_model,app_version,build_number,country,timezone)
        VALUES (${installation}::uuid,${platform},${osVersion},${metadata['leafread.device.id'] ?? null},
          ${model ?? null},${metadata['app.version'] ?? null},${metadata['app.build'] ?? null},
          ${metadata['geo.country.iso_code'] ?? null},${metadata['geo.timezone'] ?? null})
        ON CONFLICT (installation_id) DO NOTHING`;
      const [device] = await tx.$queryRaw<{ platform: string; sameUid: boolean }[]>`
        SELECT platform,appsflyer_uid IS NOT DISTINCT FROM ${data.uid}::text AS "sameUid"
        FROM device_installation WHERE installation_id=${installation}::uuid FOR UPDATE`;
      if (device.platform !== platform) throw new MobileAuthError('invalid_request', 400);

      // Denial is installation-wide, even when the active account changed or
      // the global switch is already off. A guest must never take over a login.
      if (denied || data.uid === null) {
        if (!denied) {
          const [foreignOwner] = await tx.$queryRaw<unknown[]>`
            SELECT 1 FROM appsflyer_device WHERE installation_id=${installation}::uuid
            AND (user_id<>${userId} OR session_id IS DISTINCT FROM ${sessionId}::text)`;
          if (foreignOwner) return false;
        }
        await tx.$executeRaw`
          UPDATE device_installation SET att_status=${data.attStatus},appsflyer_uid=NULL,
            appsflyer_version=NULL,attribution='{}',appsflyer_updated_at=now()
          WHERE installation_id=${installation}::uuid`;
        await tx.$executeRaw`DELETE FROM appsflyer_device WHERE installation_id=${installation}::uuid`;
        await tx.$executeRaw`UPDATE appsflyer_outbox SET state='cancelled',payload=NULL
          WHERE installation_id=${installation}::uuid AND state='pending'`;
        return false;
      }
      // Only the current settings version can register a UID. Anonymous and
      // signed-in bindings share the install but never a credential or a queue.
      const count = await tx.$executeRaw`
        INSERT INTO appsflyer_device AS d
          (user_id,account_id,platform,session_id,installation_id,version,signed_in_at)
        SELECT ${userId},u.id,c.platform,s.id,${installation}::uuid,c.version,s."createdAt"
        FROM appsflyer_settings c
        LEFT JOIN "Session" s ON s.id=${sessionId}::text AND s."userId"=${userId} AND s.kind='mobile'
        LEFT JOIN "User" u ON u.id=s."userId"
        WHERE c.platform=${platform} AND c.enabled AND c.version=${data.version}::int
          AND (${session === null} OR (s.expires>now() AT TIME ZONE 'UTC' AND NOT u."isAdmin"
            AND lower(u.email) NOT IN ('apple-review@leafread.ai','google-review@leafread.ai')))
        ON CONFLICT (installation_id) DO UPDATE
        SET session_id=excluded.session_id, user_id=excluded.user_id, account_id=excluded.account_id,
            version=excluded.version, signed_in_at=excluded.signed_in_at,
            bound_at=CASE WHEN d.user_id=excluded.user_id AND d.session_id IS NOT DISTINCT FROM excluded.session_id
                      AND ${device.sameUid} AND d.version=excluded.version THEN d.bound_at ELSE now() END,
            binding_id=CASE WHEN d.user_id=excluded.user_id AND d.session_id IS NOT DISTINCT FROM excluded.session_id
                      AND ${device.sameUid} AND d.version=excluded.version THEN d.binding_id ELSE gen_random_uuid() END
        WHERE (d.user_id=excluded.user_id AND d.session_id IS NOT DISTINCT FROM excluded.session_id)
           OR (excluded.session_id IS NOT NULL AND (d.session_id IS NULL OR d.signed_in_at < excluded.signed_in_at))`;
      if (!count) return false;
      await tx.$executeRaw`
        UPDATE device_installation SET att_status=${data.attStatus},appsflyer_uid=${data.uid},
          appsflyer_version=${data.version},appsflyer_updated_at=now(),os_version=coalesce(${osVersion},os_version),
          attribution=(CASE WHEN ${device.sameUid} THEN attribution ELSE '{}'::jsonb END)
            || ${JSON.stringify(data.attribution ?? {})}::jsonb
        WHERE installation_id=${installation}::uuid`;
      return true;
    });
    return Response.json(
      { ok: true, bound },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    return mobileAuthFailure(error);
  }
}

export const POST = observedRoute(
  'api.appsflyer.device',
  handlePOST,
  '/api/mobile/v1/appsflyer/device',
);
