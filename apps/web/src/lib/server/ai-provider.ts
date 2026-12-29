import 'server-only';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createVertexMaas } from '@ai-sdk/google-vertex/maas';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModelUsage, JSONValue } from 'ai';
import { z } from 'zod';
import { normalizeAIUrl } from '@/api-client/ai-endpoint';
import type { Platform, ModelPrice } from '@/api-client/billing';
import { database } from '@/prisma/database';
import { currentRequestId, logException, observe } from '@/logger';
import { isLocalAI } from '../ai-availability';
import { vertexProject } from './billing/config';
import type { Usage } from './billing/charging';
import type { getConfig } from './billing/ledger';

export type BillingVersion = Awaited<ReturnType<typeof getConfig>>;
export const modelSchema = z.object({
  platform: z.enum(['web', 'ios', 'android']),
  provider: z.enum(['compatible', 'vertex', 'embedding']),
  model: z.string(),
  baseUrl: z.string(),
  settings: z.object({
    temperature: z.number().optional(),
    topP: z.number().optional(),
    topK: z.number().optional(),
    frequencyPenalty: z.number().optional(),
    presencePenalty: z.number().optional(),
    seed: z.number().int().optional(),
    reasoningEffort: z.string().optional(),
  }),
  cost: z
    .object({ inputCost: z.number(), outputCost: z.number(), cacheCost: z.number() })
    .optional(),
});
export type ModelConfig = z.infer<typeof modelSchema>;

export function vertexUrl() {
  const project = vertexProject();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(project))
    throw new Error('Vertex AI project is not configured.');
  return (
    'https://aiplatform.googleapis.com/v1/projects/' +
    project +
    '/locations/global/endpoints/openapi'
  );
}

// Only the server decides which credential belongs to a destination. Snapshots contain no keys.
function providerKey(config: ModelConfig) {
  const url = normalizeAIUrl(config.baseUrl);
  if (config.provider === 'vertex') {
    if (url !== vertexUrl()) throw new Error('Vertex AI project changed.');
    return;
  }
  if (config.provider === 'embedding') {
    if (new URL(url).origin !== 'https://openrouter.ai')
      throw new Error('Invalid embedding endpoint.');
    if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  }
  if (!process.env.AI_BASE_URL || normalizeAIUrl(process.env.AI_BASE_URL) !== url)
    throw new Error('Model endpoint does not match the configured credential.');
  const key = process.env.AI_API_KEY?.trim();
  if (!key && !isLocalAI(url)) throw new Error('Missing platform AI credential.');
  return key;
}

export function modelReady(config: ModelConfig) {
  if (!config.model || !config.baseUrl) return false;
  if (
    config.provider === 'compatible' &&
    !isLocalAI(config.baseUrl) &&
    !process.env.AI_API_KEY?.trim()
  )
    return false;
  providerKey(config);
  return true;
}

export function usageFor(u: LanguageModelUsage): Usage | undefined {
  const input = u.inputTokens,
    output = u.outputTokens;
  const cache = u.inputTokenDetails.cacheReadTokens ?? 0;
  if (input === undefined || output === undefined) return;
  const usage = { input: Math.max(0, input - cache), output, cache };
  if (Object.values(usage).every((n) => Number.isSafeInteger(n) && n >= 0)) return usage;
}

type Upstream = { status?: number; requestId?: string | null; body: string };
const diagnostics = new AsyncLocalStorage<Upstream>();
// The SDK can report a schema/stream failure after parsing the response. Retain its original
// bytes for protected error logs without copying request authorization into the database.
async function providerFetch(url: RequestInfo | URL, init?: RequestInit) {
  const response = await fetch(url, { ...init, redirect: 'error', cache: 'no-store' });
  const record = diagnostics.getStore();
  if (!record || !response.body) return response;
  record.status = response.status;
  record.requestId = response.headers.get('x-request-id');
  const decoder = new TextDecoder();
  return new Response(
    response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          record.body += decoder.decode(chunk, { stream: true });
          controller.enqueue(chunk);
        },
        flush() {
          record.body += decoder.decode();
        },
      }),
    ),
    response,
  );
}

let vertex: ReturnType<typeof createVertexMaas> | undefined;
function vertexProvider() {
  return (vertex ??= createVertexMaas({
    project: vertexProject(),
    location: 'global',
    async fetch(url, init) {
      // The MaaS adapter currently leaves stream_options unset.
      if (typeof init?.body === 'string') {
        const body = JSON.parse(init.body);
        delete body.max_tokens;
        if (body.stream) body.stream_options = { include_usage: true };
        init = { ...init, body: JSON.stringify(body) };
      }
      return providerFetch(url, init);
    },
  }));
}

export function compatibleProvider(config: ModelConfig) {
  return createOpenAICompatible({
    name: 'bypage',
    baseURL: normalizeAIUrl(config.baseUrl),
    apiKey: providerKey(config),
    supportsStructuredOutputs: true,
    includeUsage: true,
    fetch: providerFetch,
  });
}

export function modelOptions(
  config: ModelConfig,
  action: string,
  requestId: string,
  schema?: z.ZodType,
) {
  const { reasoningEffort, topK, ...settings } = config.settings;
  const options: Record<string, JSONValue> = {};
  if (reasoningEffort) options.reasoningEffort = reasoningEffort;
  if (topK !== undefined) options.top_k = topK;
  const maas = config.provider === 'vertex';
  if (maas) {
    providerKey(config);
    // Vertex MaaS currently defaults to json_object. Request constrained generation as well
    // as validating the completed result locally with Output.object.
    if (schema)
      options.response_format = {
        type: 'json_schema',
        json_schema: {
          name: action.replace(/[^a-zA-Z0-9_-]/g, '_'),
          strict: true,
          schema: z.toJSONSchema(schema, { target: 'draft-7' }) as JSONValue,
        },
      };
  }
  return {
    ...settings,
    model: (maas ? vertexProvider() : compatibleProvider(config)).chatModel(config.model),
    providerOptions: { [maas ? 'vertex' : 'bypage']: options },
    headers: { 'X-Request-Id': requestId },
    maxRetries: 0,
    telemetry: { functionId: action, recordInputs: false, recordOutputs: false },
  };
}

export function costFor(prices: ModelPrice[], id: string) {
  const price = prices.find((p) => p.model === id);
  if (!price) return;
  const { inputCost, outputCost, cacheCost } = price;
  return { inputCost, outputCost, cacheCost };
}

export function vertexConfig(
  billing: BillingVersion,
  platform: Platform,
  signedIn: boolean,
): ModelConfig | undefined {
  if (platform === 'web') return;
  const policy = billing.config.mobileAI[platform];
  if (!policy.free && (!signedIn || policy.model !== 'gcp-deepseek')) return;
  const { model, reasoningEffort } = billing.config.deepseek;
  return {
    provider: 'vertex',
    platform,
    model,
    baseUrl: vertexUrl(),
    settings: { reasoningEffort },
    cost: costFor(billing.config.models, model),
  };
}

export function trackRequest<T>(
  config: ModelConfig,
  action: string,
  subject: string,
  run: (requestId: string) => Promise<{ value: T; usage?: Usage }>,
) {
  return observe('ai.model', async () => {
    const id = randomUUID(),
      traceId = currentRequestId(),
      started = performance.now();
    const { model, provider, platform, cost } = config;
    const upstream: Upstream = { body: '' };
    let usage: Usage | undefined,
      status = 'error';
    try {
      const result = await diagnostics.run(upstream, () => run(id));
      usage = result.usage;
      status = 'ok';
      return result;
    } catch (error) {
      logException('ai.provider', error, {
        id,
        traceId,
        action,
        subject,
        model,
        provider,
        platform,
        upstream,
      });
      throw error;
    } finally {
      const durationMs = Math.round(performance.now() - started);
      const costUsd =
        usage && cost
          ? (usage.input * cost.inputCost +
              usage.cache * cost.cacheCost +
              usage.output * cost.outputCost) /
            1e6
          : null;
      if (process.env.DATABASE_URL) {
        await database.aiRequest
          .create({
            data: {
              id,
              traceId,
              action,
              subject,
              model,
              provider,
              platform,
              durationMs,
              status,
              usage,
              costUsd,
            },
          })
          .catch((error) =>
            logException('ai.request.record', error, {
              id,
              traceId,
              action,
              subject,
              model,
              provider,
              platform,
              durationMs,
              status,
              usage,
              costUsd,
            }),
          );
      }
    }
  });
}
