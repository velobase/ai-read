import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  createModels,
  createProvider,
  envApiKeyAuth,
  type Model,
  type Models,
  type MutableModels,
  type ProviderStreams,
} from '@earendil-works/pi-ai';
import { OPENROUTER_MODELS } from '@earendil-works/pi-ai/providers/openrouter.models';
import { contentText } from '@earendil-works/pi-ai/utils/text';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import type { ModelRef } from '@earendil-works/pi-durable';
import { z } from 'zod';
import { database as db } from '@/prisma/database';
import { normalizeAIUrl } from '@/api-client/ai-endpoint';
import { logException } from '@/logger';
import { agentStream, logStoryResponse, storyApi } from '../provider';

export { logStoryResponse } from '../provider';

const rates = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
});
const capabilities = z.object({
  model: z.string(),
  reasoning: z.boolean(),
  input: z.array(z.enum(['text', 'image'])),
  contextWindow: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
  cost: rates.extend({
    imageOutput: z.number().optional(),
    tiers: z.array(rates.extend({ inputTokensAbove: z.number() })).optional(),
  }),
});
const defaults = z.object({
  capabilities: capabilities.optional(),
  temperature: z.number().optional(),
  topP: z.number().optional(),
  topK: z.number().optional(),
  presencePenalty: z.number().optional(),
  frequencyPenalty: z.number().optional(),
  seed: z.number().int().optional(),
});
const snapshot = defaults.required({ capabilities: true });
const snapshotPrefix = 'fiction.model:';

type BackgroundRole = 'memory' | 'initiative';

async function configuredModel(role?: BackgroundRole) {
  if (!process.env.AI_API_KEY?.trim()) return null;
  // 初次使用沿用部署提供的初值。之后每次回合都读库，密钥只保留在服务端。
  const where = { id: 'fiction' };
  const rows = await db.storyModel.findMany({
    where: role ? { id: { in: [where.id, 'fiction-' + role] } } : where,
  });
  let config = rows.find((row) => row.id === where.id);
  if (!config && process.env.AI_BASE_URL && process.env.AI_MODEL) {
    config = await db.storyModel.upsert({
      where,
      update: {},
      create: {
        ...where,
        baseUrl: normalizeAIUrl(process.env.AI_BASE_URL),
        model: process.env.AI_MODEL,
      },
    });
  }
  if (!config?.model) return null;
  const baseUrl = normalizeAIUrl(config.baseUrl);
  // 允许角色选择同一服务上的其他型号或采样参数，不允许另一个端点复用密钥。
  if (role) {
    config = rows.find((row) => row.id === 'fiction-' + role) ?? config;
    if (normalizeAIUrl(config.baseUrl) !== baseUrl)
      throw new Error(`fiction-${role} 与主生成模型的服务地址不一致。`);
  }
  const { model: id, parameters } = config;
  const settings = defaults.safeParse(parameters);
  if (!settings.success) {
    logException('fiction.model', settings.error, { agent: config.id, model: id });
    return null;
  }
  const isOpenRouter = new URL(baseUrl).hostname === 'openrouter.ai';
  let metadata = settings.data.capabilities;
  if (metadata?.model !== id) {
    // 只在首次配置或切换型号时导入目录。自定义服务可直接在库中声明能力和费率。
    const entry = isOpenRouter && Object.values(OPENROUTER_MODELS).find((item) => item.id === id);
    if (!entry || !parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
      return null;
    }
    metadata = capabilities.parse({ ...entry, model: id });
    await db.storyModel.updateMany({
      where: {
        id: config.id,
        model: id,
        baseUrl: config.baseUrl,
        parameters: { equals: parameters },
      },
      data: { parameters: { ...parameters, capabilities: metadata } },
    });
  }
  return { baseUrl, model: id, parameters: { ...settings.data, capabilities: metadata } };
}

function piModel(baseUrl: string, settings: z.infer<typeof snapshot>): Model<'openai-completions'> {
  // maxTokens 是 Pi 的模型能力声明。请求不指定输出上限或思考预算。
  const { model: id, input, cost, contextWindow, maxTokens, reasoning } = settings.capabilities;
  const { temperature, topP, topK, presencePenalty, frequencyPenalty, seed } = settings;
  return {
    id,
    name: id,
    provider:
      baseUrl === 'https://openrouter.ai/api/v1'
        ? 'openrouter'
        : 'leafread-' + createHash('sha256').update(baseUrl).digest('hex'),
    api: 'openai-completions',
    baseUrl,
    input,
    cost,
    contextWindow,
    maxTokens,
    reasoning,
    thinkingLevelMap: { off: null },
    samplingParams: {
      temperature,
      top_p: topP,
      top_k: topK,
      presence_penalty: presencePenalty,
      frequency_penalty: frequencyPenalty,
      seed,
    },
  };
}

// 与常驻的 Harness 共用目录。更新模型配置只替换 provider，不重开存档连接。
const state = globalThis as typeof globalThis & {
  leafStoryModels?: MutableModels;
  leafStoryRefresh?: Promise<ModelRef | null>;
};
const models = (state.leafStoryModels ??= createModels());

// Pi 解析 ModelRef 和发请求之间可能已更换端点，禁止旧 Model 实例带着新密钥出站。
function atCurrentEndpoint(send: ProviderStreams['streamSimple']): ProviderStreams['streamSimple'] {
  return (model, context, options) => {
    if (models.getProvider(model.provider)?.baseUrl !== model.baseUrl) {
      const error = new Error('续写服务地址已更换。');
      logException('fiction.provider.endpoint', error, {
        model: model.id,
        sessionId: options?.sessionId,
      });
      throw error;
    }
    return send(model, context, options);
  };
}

async function loadModel() {
  const config = await configuredModel().catch((error) => {
    // 配置损坏时停用生成，读者仍可打开既有存档。
    logException('fiction.model.config', error);
    return null;
  });
  if (!config) {
    models.clearProviders();
    return null;
  }
  const model = piModel(config.baseUrl, config.parameters);
  const ref = { provider: model.provider, modelId: model.id };
  if (isDeepStrictEqual(models.getModel(model.provider, model.id), model)) return ref;
  if (models.getProvider(model.provider)?.baseUrl !== model.baseUrl) models.clearProviders();

  // 只保存白名单参数。Pi 按 provider 和 modelId 恢复任务，历史型号仅在原端点仍受信任时可用。
  const id = snapshotPrefix + JSON.stringify([model.baseUrl, model.id]);
  await db.storyModel.upsert({ where: { id }, create: { id, ...config }, update: config });
  const previous = await db.storyModel.findMany({
    where: { id: { startsWith: snapshotPrefix }, baseUrl: model.baseUrl, model: { not: model.id } },
  });
  const catalog = [model];
  for (const row of previous) {
    const settings = snapshot.safeParse(row.parameters);
    if (!settings.success) {
      logException('fiction.model.snapshot', settings.error, { model: row.model });
    } else if (settings.data.capabilities.model === row.model) {
      catalog.push(piModel(model.baseUrl, settings.data));
    }
  }
  models.setProvider(
    createProvider({
      id: model.provider,
      baseUrl: model.baseUrl,
      auth: { apiKey: envApiKeyAuth('AI API key', ['AI_API_KEY']) },
      models: catalog,
      api: {
        stream: atCurrentEndpoint(storyApi.stream),
        streamSimple: atCurrentEndpoint(storyApi.streamSimple),
      },
    }),
  );
  return ref;
}

// 并发读共享一次刷新，避免慢请求把已替换的端点重新注册。
export function storyModel() {
  return (state.leafStoryRefresh ??= loadModel().finally(() => {
    delete state.leafStoryRefresh;
  }));
}

// 重启后 Pi 可以先恢复已提交的任务，此时还没有新的 HTTP 请求。
export async function createStoryModels(): Promise<Models> {
  await storyModel();
  return models;
}

// 任务由 Pi Durable 持久化。独立请求直接用 pi-ai，不把后台回答写入读者会话。
export async function runAgent<T>(
  role: BackgroundRole,
  instructions: string,
  input: unknown,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  requestId: string,
): Promise<T> {
  signal.throwIfAborted();
  const config = await configuredModel(role);
  if (!config) throw new Error(`未找到可用的 ${role} 模型。`);
  const model = piModel(config.baseUrl, config.parameters);
  const context = normalizeContext({
    systemPrompt: instructions,
    messages: [{ role: 'user', content: JSON.stringify(input), timestamp: Date.now() }],
  });
  signal.throwIfAborted();
  const send = agentStream(role, schema, requestId);
  const message = await send(model, context, { signal, apiKey: process.env.AI_API_KEY }).result();
  signal.throwIfAborted();
  if (message.stopReason !== 'stop')
    throw new Error(message.errorMessage || `${role} 未完成（${message.stopReason}）。`, {
      cause: message,
    });
  try {
    return schema.parse(JSON.parse(contentText(message.content, '')));
  } catch (error) {
    logStoryResponse(error, message, { requestId, role });
    throw error;
  }
}
