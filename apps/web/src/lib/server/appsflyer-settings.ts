import 'server-only';
import { database } from '@/prisma/database';
import { androidPackage } from '@/expo-project.json';
import { appsFlyerEvents, campaignKey, type AttPromptTrigger } from '@/lib/appsflyer-events';
import { clientFields } from '@/api-client/request-metadata';
import { hkdfSync } from 'node:crypto';
import { CompactEncrypt, compactDecrypt } from 'jose';

const appIds = { ios: '6826089760', android: androidPackage };
type Platform = keyof typeof appIds;
type Key = 'sdk' | 's2s';

// Both Web and the billing worker have the runtime secret. Neither the worker
// nor the mobile client needs access to the users' AI encryption key.
function credentialKey(platform: Platform, kind: Key) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AppsFlyer credential encryption unavailable');
  const purpose = JSON.stringify([platform, appIds[platform], kind]);
  return new Uint8Array(hkdfSync('sha256', secret, 'leafread-appsflyer-v1', purpose, 32));
}

function seal(value: string, platform: Platform, kind: Key) {
  return new CompactEncrypt(new TextEncoder().encode(value))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(credentialKey(platform, kind));
}

async function unseal(value: string, platform: Platform, kind: Key) {
  const { plaintext } = await compactDecrypt(value, credentialKey(platform, kind), {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  });
  return new TextDecoder().decode(plaintext);
}

export async function appsFlyerConfig(
  platform: Platform,
  installationId?: string | null,
): Promise<
  | { enabled: false }
  | {
      enabled: true;
      devKey: string;
      appId: string;
      debug: boolean;
      version: number;
      s2sEnabled: boolean;
      attPromptTrigger: AttPromptTrigger;
    }
> {
  const id =
    installationId && clientFields.installationId[2].test(installationId) ? installationId : null;
  const [row] = await database.$queryRaw<
    {
      encrypted_dev_key: string | null;
      version: number;
      s2sEnabled: boolean;
      debug: boolean;
      attPromptTrigger: AttPromptTrigger;
    }[]
  >`
    SELECT encrypted_dev_key, version, att_prompt_trigger AS "attPromptTrigger",
      cardinality(events) > 0 AS "s2sEnabled",
      coalesce(${id}::uuid = ANY(debug_installations), false) AS debug
    FROM appsflyer_settings
    WHERE platform = ${platform} AND enabled`;
  if (!row?.encrypted_dev_key) return { enabled: false };
  const appId = appIds[platform];
  const devKey = await unseal(row.encrypted_dev_key, platform, 'sdk');
  return {
    enabled: true,
    appId,
    devKey,
    version: row.version,
    s2sEnabled: row.s2sEnabled,
    attPromptTrigger: row.attPromptTrigger,
    debug: row.debug,
  };
}

// OneLink supplies a campaign code only. Never forward a URL, text or a raw target from a link.
export async function resolveAppsFlyerStory(
  platform: Platform,
  campaign: string,
): Promise<string | null> {
  if (!campaignKey.test(campaign)) return null;
  const [row] = await database.$queryRaw<{ id: string }[]>`
    SELECT s.id FROM appsflyer_settings c
    JOIN "Story" s ON s.id = (c.deep_link_map ->> ${campaign}::text)
    WHERE c.platform=${platform} AND c.enabled AND s.id <> 'reader-continuation'
      AND s.published AND s.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM "StoryRevision" r WHERE r."storyId"=s.id AND r.published AND r.language IN ('zh', 'en'))`;
  return row?.id ?? null;
}

export async function appsFlyerStoryOptions() {
  return database.$queryRaw<{ id: string; zh: string | null; en: string | null }[]>`
    SELECT s.id,
      max(r.definition->>'title') FILTER (WHERE r.language='zh') AS zh,
      max(r.definition->>'title') FILTER (WHERE r.language='en') AS en
    FROM "Story" s JOIN "StoryRevision" r ON r."storyId"=s.id
    WHERE s.published AND s.deleted_at IS NULL AND s.id <> 'reader-continuation'
      AND r.published AND r.language IN ('zh', 'en')
    GROUP BY s.id ORDER BY s.sort, s.id`;
}

export async function appsFlyerS2SConfig(platform: Platform): Promise<
  | { enabled: false }
  | {
      enabled: true;
      api: 'api2' | 'api3';
      authentication: string;
      appId: string;
      events: string[];
      version: number;
    }
> {
  const [row] = await database.$queryRaw<
    {
      encrypted_dev_key: string;
      encrypted_s2s_key: string | null;
      events: string[];
      version: number;
    }[]
  >`
    SELECT encrypted_dev_key, encrypted_s2s_key, events, version FROM appsflyer_settings
    WHERE platform = ${platform} AND enabled AND cardinality(events) > 0`;
  if (!row?.encrypted_dev_key) return { enabled: false };
  // Choose the protocol only from the saved settings. A failed API3 request
  // or an invalid encrypted key must never trigger a second delivery via API2.
  const api = row.encrypted_s2s_key === null ? 'api2' : 'api3';
  const authentication = await unseal(
    row.encrypted_s2s_key ?? row.encrypted_dev_key,
    platform,
    api === 'api2' ? 'sdk' : 's2s',
  );
  return {
    enabled: true,
    appId: appIds[platform],
    api,
    authentication,
    events: row.events,
    version: row.version,
  };
}

type Status = {
  platform: Platform;
  enabled: boolean;
  events: string[];
  activationTurns: number;
  attPromptTrigger: AttPromptTrigger;
  deepLinkMap: Record<string, string>;
  debugInstallations: string[];
  hasDevKey: boolean;
  hasS2sKey: boolean;
  version: number;
};

export async function readAppsFlyerSettings() {
  const rows = await database.$queryRaw<Status[]>`
    SELECT platform, enabled, events, version,
           att_prompt_trigger AS "attPromptTrigger",
           activation_turns AS "activationTurns", deep_link_map AS "deepLinkMap",
           debug_installations::text[] AS "debugInstallations",
           encrypted_dev_key IS NOT NULL AS "hasDevKey",
           encrypted_s2s_key IS NOT NULL AS "hasS2sKey"
    FROM appsflyer_settings ORDER BY platform DESC`;
  return rows.map((row) => ({ ...row, appId: appIds[row.platform] }));
}

export async function saveAppsFlyerSettings(
  actor: string,
  input: Omit<Status, 'hasDevKey' | 'hasS2sKey'> & {
    devKey?: string | null;
    s2sKey?: string | null;
  },
) {
  const { platform, enabled, version, devKey, s2sKey } = input;
  const events = appsFlyerEvents
    .map((event) => event.name)
    .filter((name) => input.events.includes(name));
  if (events.length !== input.events.length) return { error: 'invalid_events' } as const;
  const debugInstallations = [...new Set(input.debugInstallations)];
  const appId = appIds[platform];
  const sdk = devKey ? await seal(devKey, platform, 'sdk') : null;
  const server = s2sKey ? await seal(s2sKey, platform, 's2s') : null;
  // A missing field preserves the stored value. Explicit null clears it.
  return database.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<
      { version: number; configured: boolean; links: Record<string, string> }[]
    >`
      SELECT version, encrypted_dev_key IS NOT NULL AS configured, deep_link_map AS links
      FROM appsflyer_settings WHERE platform = ${platform} FOR UPDATE`;
    if (!current || current.version !== version) return { error: 'conflict' } as const;
    if (enabled && !(devKey === undefined ? current.configured : sdk))
      return { error: 'missing_dev_key' } as const;
    // An unpublished destination must never prevent the operator from disabling attribution.
    const targets = [
      ...new Set(
        Object.entries(input.deepLinkMap)
          .filter(([campaign, id]) => enabled || current.links[campaign] !== id)
          .map(([, id]) => id),
      ),
    ];
    if (targets.length) {
      const matches = await tx.story.count({
        where: {
          id: { in: targets, not: 'reader-continuation' },
          published: true,
          deletedAt: null,
          revisions: { some: { published: true, language: { in: ['zh', 'en'] } } },
        },
      });
      if (matches !== targets.length) return { error: 'invalid_story' } as const;
    }
    const [saved] = await tx.$queryRaw<Status[]>`
      UPDATE appsflyer_settings SET
        enabled = ${enabled},
        events = ${events}::text[],
        activation_turns = ${input.activationTurns},
        att_prompt_trigger = ${platform === 'ios' ? input.attPromptTrigger : 'first_open'},
        deep_link_map = ${JSON.stringify(input.deepLinkMap)}::jsonb,
        debug_installations = ${debugInstallations}::text[]::uuid[],
        encrypted_dev_key = CASE WHEN ${devKey === undefined} THEN encrypted_dev_key ELSE ${sdk} END,
        encrypted_s2s_key = CASE WHEN ${s2sKey === undefined} THEN encrypted_s2s_key ELSE ${server} END,
        version = version + 1, updated_by = ${actor}, updated_at = now()
      WHERE platform = ${platform}
      RETURNING platform, enabled, events, version,
                att_prompt_trigger AS "attPromptTrigger",
                activation_turns AS "activationTurns", deep_link_map AS "deepLinkMap",
                debug_installations::text[] AS "debugInstallations",
                encrypted_dev_key IS NOT NULL AS "hasDevKey",
                encrypted_s2s_key IS NOT NULL AS "hasS2sKey"`;
    return { ...saved, appId };
  });
}
