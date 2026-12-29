import 'server-only';
import { after } from 'next/server';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import type { RequestAttributes } from './request-metadata';

// Coalesce repeated reads on this replica. The SQL time condition below is
// authoritative across replicas and restarts. A new login bypasses the cache.
const recent = new Map<string, { until: number; session?: string }>();
const fiveMinutes = 300_000;
const maxCached = 4096;

// Anonymous clients can rotate UUIDs freely. Bound only their database work,
// without sampling out any request logs, traces or authenticated associations.
const guestBurst = 120;
let guestBudget = guestBurst;
let lastRefill = performance.now();
function admitGuestWrite() {
  const now = performance.now();
  guestBudget = Math.min(guestBurst, guestBudget + (now - lastRefill) / 100);
  lastRefill = now;
  if (guestBudget < 1) return false;
  guestBudget--;
  return true;
}

export function recordInstallation(attrs: RequestAttributes, authSessionId?: string) {
  const id = attrs['app.installation.id'];
  const platform = attrs['app.platform'];
  if (typeof id !== 'string' || typeof platform !== 'string') return;
  const key = platform + ':' + id;
  const existing = recent.get(key);
  if (
    existing &&
    existing.until > Date.now() &&
    (!authSessionId || existing.session === authSessionId)
  )
    return;
  if (!authSessionId && !admitGuestWrite()) return;
  const entry = { until: Date.now() + fiveMinutes, session: authSessionId };
  after(async () => {
    try {
      await persist(attrs, id, platform, authSessionId);
    } catch (error) {
      if (recent.get(key) === entry) recent.delete(key);
      logException('installation.persist', error, { installationId: id });
    }
  });
  recent.delete(key);
  if (recent.size >= maxCached) recent.delete(recent.keys().next().value!);
  recent.set(key, entry);
}

async function persist(a: RequestAttributes, id: string, platform: string, session?: string) {
  const model = a['device.model.identifier'] ?? a['device.model.name'];
  await database.$executeRaw`
    INSERT INTO device_installation AS d
      (installation_id, platform, device_id, device_model, os_version, app_version, build_number, country, timezone)
    VALUES (${id}::uuid, ${platform}, ${a['leafread.device.id'] ?? null}, ${model ?? null},
      ${a['os.version'] ?? null}, ${a['app.version'] ?? null}, ${a['app.build'] ?? null},
      ${a['geo.country.iso_code'] ?? null}, ${a['geo.timezone'] ?? null})
    ON CONFLICT (installation_id) DO UPDATE SET
      last_seen_at = now(),
      device_id = coalesce(EXCLUDED.device_id, d.device_id),
      device_model = coalesce(EXCLUDED.device_model, d.device_model),
      os_version = coalesce(EXCLUDED.os_version, d.os_version),
      app_version = coalesce(EXCLUDED.app_version, d.app_version),
      build_number = coalesce(EXCLUDED.build_number, d.build_number),
      country = coalesce(EXCLUDED.country, d.country),
      timezone = coalesce(EXCLUDED.timezone, d.timezone)
    WHERE d.platform = EXCLUDED.platform AND d.last_seen_at <= now() - interval '5 minutes'
  `;
  if (!session || !a['user.id']) return;
  // Read the login time from the authenticated session, never from the client.
  // Lock against concurrent revocation. Late requests cannot reopen a logged-out session.
  await database.$executeRaw`
    WITH verified AS (
      SELECT s.id, s."userId", s."createdAt" AT TIME ZONE 'UTC' AS login_at
      FROM "Session" s
      JOIN device_installation d ON d.installation_id = ${id}::uuid AND d.platform = ${platform}
      WHERE s.id = ${session} AND s."userId" = ${a['user.id']}
        AND s.expires > now() AT TIME ZONE 'UTC'
        AND s.kind = CASE WHEN d.platform = 'web' THEN 'web' ELSE 'mobile' END
      FOR KEY SHARE OF s
    )
    INSERT INTO user_installation AS u
      (user_id, installation_id, auth_session_id, first_login_at, last_login_at)
    SELECT "userId", ${id}::uuid, id, login_at, login_at FROM verified
    ON CONFLICT (user_id, installation_id) DO UPDATE SET
      auth_session_id = EXCLUDED.auth_session_id, last_login_at = EXCLUDED.last_login_at, logout_at = NULL
    WHERE u.last_login_at < EXCLUDED.last_login_at
  `;
}
