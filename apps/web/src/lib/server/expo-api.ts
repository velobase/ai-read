import 'server-only';
import { z } from 'zod';
import project from '../../../../../expo-project.json';

// Keep Expo's GraphQL surface (eas-cli 28.5) isolated from the admin UI.
// Never forward user-provided operations, credentials, hosts or manifests.
async function expo<T>(
  query: string,
  variables: object,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
) {
  const token = process.env.EXPO_TOKEN?.trim();
  if (!token) throw new Error('EXPO_TOKEN is not configured');
  const response = await fetch('https://api.expo.dev/graphql', {
    method: 'POST',
    redirect: 'error',
    signal,
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.text();
  try {
    const result = JSON.parse(body);
    if (!response.ok || result.errors?.length) throw new Error('Expo rejected the request');
    return schema.parse(result.data);
  } catch (cause) {
    throw Object.assign(new Error('EAS Update request failed', { cause }), {
      status: response.status,
      upstreamResponse: body,
      upstreamRequestId: response.headers.get('x-request-id'),
    });
  }
}

const identity = z.object({
  id: z.uuid(),
  group: z.uuid(),
  platform: z.enum(['ios', 'android']),
  runtime: z.object({ version: z.string().min(1) }),
  branch: z.object({ id: z.uuid() }),
  isRollBackToEmbedded: z.boolean(),
});
const release = identity.extend({
  createdAt: z.string(),
  message: z.string().nullable(),
  gitCommitHash: z.string().nullable(),
  isGitWorkingTreeDirty: z.boolean(),
  environment: z.string().nullable(),
  rolloutControlUpdate: z.object({ id: z.string() }).nullable(),
  rolloutPercentage: z.number().nullable(),
  awaitingCodeSigningInfo: z.boolean(),
  codeSigningInfo: z.object({ keyid: z.string() }).nullable(),
  manifestHostOverride: z.string().nullable(),
  assetHostOverride: z.string().nullable(),
});
const channel = z.object({
  id: z.uuid(),
  name: z.string(),
  branchMapping: z.string(),
  isPaused: z.boolean(),
  isProtected: z.boolean(),
  updateBranches: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      latest: z.array(release),
      history: z.array(release),
    }),
  ),
});
export type ExpoRelease = z.infer<typeof release>;
export type ExpoChannel = z.infer<typeof channel>;

const fields = `fragment Release on Update {
  id group platform runtime { version } branch { id } isRollBackToEmbedded
  createdAt message gitCommitHash isGitWorkingTreeDirty environment
  rolloutControlUpdate { id } rolloutPercentage awaitingCodeSigningInfo codeSigningInfo { keyid }
  manifestHostOverride assetHostOverride
}`;

export const pageSize = 12;
export async function readChannels(
  platform: string,
  runtime?: string,
  offset = 0,
  signal?: AbortSignal,
) {
  const data = await expo(
    `query LeafChannels($appId: String!, $filter: UpdatesFilter!, $offset: Int!, $limit: Int!) {
    app { byId(appId: $appId) {
      id
      preview: updateChannelByName(name: "preview") { ...Channel }
      production: updateChannelByName(name: "production") { ...Channel }
    } }
  }
  fragment Channel on UpdateChannel {
    id name isPaused isProtected branchMapping
    updateBranches(offset: 0, limit: 2) {
      id name
      latest: updates(offset: 0, limit: 1, filter: $filter) { ...Release }
      history: updates(offset: $offset, limit: $limit, filter: $filter) { ...Release }
    }
  }
  ${fields}`,
    {
      appId: project.projectId,
      offset,
      limit: pageSize + 1,
      filter: {
        platform: platform.toUpperCase(),
        runtimeVersions: runtime ? [runtime] : undefined,
      },
    },
    z.object({
      app: z.object({
        byId: z.object({
          id: z.literal(project.projectId),
          preview: channel.nullable(),
          production: channel.nullable(),
        }),
      }),
    }),
    signal,
  );
  return data.app.byId;
}

// Channel names alone cannot tell us whether a production branch also serves other channels.
export async function exclusiveTarget(channelId: string, branchId: string, signal: AbortSignal) {
  const routes = z.array(channel.pick({ id: true, branchMapping: true }));
  const mapping = z.object({
    version: z.literal(0),
    data: z.array(z.object({ branchId: z.uuid() })),
  });
  let found = false;
  const limit = 50;
  for (let offset = 0; ; offset += limit) {
    const results = await expo(
      `query LeafRoutes($appId:String!,$offset:Int!,$limit:Int!) {
      app { byId(appId:$appId) { updateChannels(offset:$offset,limit:$limit) { id branchMapping } } }
    }`,
      { appId: project.projectId, offset, limit },
      z.object({ app: z.object({ byId: z.object({ updateChannels: routes }) }) }),
      signal,
    );
    const list = results.app.byId.updateChannels;
    for (const route of list) {
      const { data } = mapping.parse(JSON.parse(route.branchMapping));
      if (data.some((ref) => ref.branchId === branchId)) {
        if (route.id !== channelId || data.length !== 1) return false;
        found = true;
      }
    }
    if (list.length < limit) return found;
  }
}

// Expo signs asset URLs separately. Fetch only the stored manifest, and only for a write.
export async function readGroup(group: string, signal: AbortSignal) {
  const data = await expo(
    `query LeafSource($group: ID!) {
    updatesByGroup(group: $group) {
      ...Release app { id } manifestFragment
      fingerprint { hash source { type bucketKey isDebugFingerprint } }
    }
  }
  ${fields}`,
    { group },
    z.object({
      updatesByGroup: z.array(
        release.extend({
          app: z.object({ id: z.literal(project.projectId) }),
          manifestFragment: z.string(),
          fingerprint: z
            .object({
              hash: z.string(),
              source: z
                .object({
                  type: z.string(),
                  bucketKey: z.string(),
                  isDebugFingerprint: z.boolean().nullable(),
                })
                .nullable(),
            })
            .nullable(),
        }),
      ),
    }),
    signal,
  );
  return data.updatesByGroup;
}

export async function publish(input: object, signal: AbortSignal) {
  const data = await expo(
    `mutation LeafPublish($input: [PublishUpdateGroupInput!]!) {
    updateBranch { publishUpdateGroups(publishUpdateGroupsInput: $input) {
      id group platform branch { id } runtime { version } isRollBackToEmbedded
    } }
  }`,
    { input: [input] },
    z.object({
      updateBranch: z.object({ publishUpdateGroups: z.array(identity).length(1) }),
    }),
    signal,
  );
  return data.updateBranch.publishUpdateGroups[0];
}

export async function setPaused(channelId: string, paused: boolean, signal: AbortSignal) {
  const field = paused ? 'pauseUpdateChannel' : 'resumeUpdateChannel';
  await expo(
    `mutation LeafPause($channelId: ID!) {
    updateChannel { changed: ${field}(channelId: $channelId) { id isPaused } }
  }`,
    { channelId },
    z.object({
      updateChannel: z.object({
        changed: z.object({ id: z.literal(channelId), isPaused: z.literal(paused) }),
      }),
    }),
    signal,
  );
}
