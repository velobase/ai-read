import 'server-only';
import { z } from 'zod';
import { database } from '@/prisma/database';
import {
  exclusiveTarget,
  pageSize,
  publish,
  readChannels,
  readGroup,
  setPaused,
  type ExpoChannel,
  type ExpoRelease,
} from './expo-api';

const platform = z.enum(['ios', 'android']);
const runtime = z.string().trim().min(1);
const channel = z.enum(['preview', 'production']);
export type Channel = z.infer<typeof channel>;
export type Platform = z.infer<typeof platform>;
export const filters = z
  .object({
    platform: platform.default('ios'),
    runtime: runtime.optional(),
    offset: z.coerce.number().int().min(0).max(2147483647).default(0),
  })
  .strict();

const publishCommand = z
  .object({
    action: z.enum(['promote', 'republish', 'rollback', 'embedded']),
    channel,
    platform,
    runtime,
    group: z.uuid(),
    expectedHead: z.uuid().nullable(),
    branchId: z.uuid(),
    message: z.string().trim().min(1).max(500),
  })
  .strict()
  .refine(({ action, channel }) =>
    action === 'promote'
      ? channel === 'production'
      : action !== 'republish' || channel === 'preview',
  );
export const command = z.union([
  publishCommand,
  z
    .object({
      action: z.enum(['pause', 'resume']),
      channel,
      channelId: z.uuid(),
      branchId: z.uuid(),
    })
    .strict(),
]);
export type UpdateCommand = z.infer<typeof command>;

export class UpdatesConflict extends Error {}
function check(value: unknown): asserts value {
  if (!value) throw new UpdatesConflict('The release or channel state changed or is unsupported');
}

// Only a standard 1:1 mapping is writable. A rollout or a shared branch can target
// other readers and must be managed with Expo's own rollout tools.
function standardBranch(lane: ExpoChannel | null, name: Channel) {
  if (!lane || lane.name !== name || lane.updateBranches.length !== 1) return null;
  const [branch] = lane.updateBranches;
  const mapping = z.object({
    version: z.literal(0),
    data: z.tuple([
      z.object({ branchId: z.literal(branch.id), branchMappingLogic: z.literal('true') }),
    ]),
  });
  return branch.name === name && mapping.safeParse(JSON.parse(lane.branchMapping)).success
    ? branch
    : null;
}

function restriction(item: ExpoRelease): 'rollout' | 'signed' | 'custom' | null {
  if (item.rolloutControlUpdate || item.rolloutPercentage != null) return 'rollout';
  if (item.awaitingCodeSigningInfo || item.codeSigningInfo) return 'signed';
  if (item.manifestHostOverride || item.assetHostOverride) return 'custom';
  return null;
}

function release(item: ExpoRelease) {
  return {
    group: item.group,
    message: item.message,
    createdAt: item.createdAt,
    runtime: item.runtime.version,
    embedded: item.isRollBackToEmbedded,
    commit: item.gitCommitHash,
    environment: item.environment,
    dirty: item.isGitWorkingTreeDirty,
    restriction: restriction(item),
  };
}
export type Release = ReturnType<typeof release>;

function describe(lane: ExpoChannel | null, name: Channel) {
  if (!lane) return null;
  const branch = standardBranch(lane, name);
  return {
    id: lane.id,
    paused: lane.isPaused,
    protected: lane.isProtected,
    branchId: branch?.id ?? null,
    branches: lane.updateBranches.map((b) => b.name),
    latest: branch?.latest[0] ? release(branch.latest[0]) : null,
    history: branch?.history.slice(0, pageSize).map(release) ?? [],
    hasMore: !!branch && branch.history.length > pageSize,
  };
}

export function canPublish(userId: string) {
  return !!process.env.EXPO_UPDATE_PUBLISHERS?.split(',').some((id) => id.trim() === userId);
}

export function writableChannels(): Channel[] {
  const configured = process.env.EXPO_UPDATE_CHANNELS;
  if (configured === undefined) return ['preview'];
  const allowed = new Set(configured.split(',').map((value) => value.trim()));
  return channel.options.filter((name) => allowed.has(name));
}

export async function listUpdates(
  { platform, runtime, offset }: z.infer<typeof filters>,
  userId: string,
) {
  if (!process.env.EXPO_TOKEN?.trim()) return { configured: false, userId } as const;
  const app = await readChannels(platform, runtime, offset);
  const writable = canPublish(userId);
  return {
    configured: true,
    userId,
    writable,
    writableChannels: writable ? writableChannels() : [],
    platform,
    runtime,
    offset,
    pageSize,
    preview: describe(app.preview, 'preview'),
    production: describe(app.production, 'production'),
  } as const;
}
export type UpdatesPage = Awaited<ReturnType<typeof listUpdates>>;

async function publishRelease(
  input: z.infer<typeof publishCommand>,
  signal: AbortSignal,
  beforeWrite: () => Promise<void>,
) {
  const { platform, runtime, group, message, action } = input;
  const [app, items] = await Promise.all([
    readChannels(platform, runtime, 0, signal),
    action === 'embedded' ? [] : readGroup(group, signal),
  ]);
  const lane = app[input.channel];
  const target = standardBranch(lane, input.channel);
  check(lane && !lane.isPaused && target && target.id === input.branchId);
  const [head] = target.latest;
  check((head?.group ?? null) === input.expectedHead);
  if (head)
    check(!restriction(head) && head.runtime.version === runtime && head.platform === platform);

  const base = {
    branchId: target.id,
    runtimeVersion: runtime,
    message,
    awaitingCodeSigningInfo: false,
  };
  let contents: object;
  if (action === 'embedded') {
    check(head && head.group === group && !head.isRollBackToEmbedded);
    contents = { rollBackToEmbeddedInfoGroup: { [platform]: true } };
  } else {
    const source = action === 'promote' ? standardBranch(app.preview, 'preview') : target;
    if (action === 'promote') check(!app.preview?.isPaused);
    const item = items.find((item) => item.platform === platform);
    check(
      item &&
        source &&
        item.branch.id === source.id &&
        item.group === group &&
        item.runtime.version === runtime &&
        !item.isRollBackToEmbedded &&
        !restriction(item),
    );
    if (action === 'promote')
      check(input.channel === 'production' && item.environment === 'production');
    else if (action === 'republish') check(input.channel === 'preview' && head?.group === group);
    else
      check(
        head && head.group !== group && Date.parse(item.createdAt) < Date.parse(head.createdAt),
      );
    const { fingerprint, gitCommitHash, isGitWorkingTreeDirty, environment } = item;
    contents = {
      gitCommitHash,
      isGitWorkingTreeDirty,
      environment,
      updateInfoGroup: { [platform]: JSON.parse(item.manifestFragment) },
      fingerprintInfoGroup: fingerprint?.source
        ? {
            [platform]: {
              fingerprintHash: fingerprint.hash,
              fingerprintSource: fingerprint.source,
            },
          }
        : undefined,
    };
  }
  check(await exclusiveTarget(lane.id, target.id, signal));
  await beforeWrite();
  const result = await publish({ ...base, ...contents }, signal);
  if (
    result.branch.id !== target.id ||
    result.platform !== platform ||
    result.runtime.version !== runtime ||
    result.isRollBackToEmbedded !== (action === 'embedded')
  )
    throw Object.assign(new Error('Unexpected EAS publication receipt'), { result });
  return { group: result.group };
}

export async function changeUpdate(input: UpdateCommand) {
  check(writableChannels().includes(input.channel));
  // Serialize Web admin writes across processes. Re-read Expo after confirmation.
  // Never retry an ambiguous upstream write automatically.
  const signal = AbortSignal.timeout(45000);
  return database.$transaction(
    async (tx) => {
      const [guard] = await tx.$queryRaw<
        { locked: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(hashtextextended('leafread:updates', 0)) AS locked`;
      check(guard.locked);
      async function beforeWrite() {
        await tx.$queryRaw`SELECT 1`;
        signal.throwIfAborted();
      }
      if (!('channelId' in input)) return publishRelease(input, signal, beforeWrite);
      const lane = (await readChannels('ios', undefined, 0, signal))[input.channel];
      check(
        lane &&
          lane.id === input.channelId &&
          lane.isPaused === (input.action === 'resume') &&
          standardBranch(lane, input.channel)?.id === input.branchId,
      );
      await beforeWrite();
      await setPaused(lane.id, input.action === 'pause', signal);
      return { group: null };
    },
    { timeout: 60000 },
  );
}
