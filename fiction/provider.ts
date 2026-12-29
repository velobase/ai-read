import 'server-only';
import { embedMany, generateText, Output } from 'ai';
import { z } from 'zod';
import type { Platform } from '@/api-client/billing';
import { database as db } from '@/prisma/database';
import { configuredModel, defaultModel } from '@/lib/server/ai-config';
import {
  compatibleProvider,
  modelOptions,
  modelReady,
  modelSchema,
  trackRequest,
  usageFor,
  vertexConfig,
  type BillingVersion,
  type ModelConfig,
} from '@/lib/server/ai-provider';

export const modelsSchema = z.object({
  writer: modelSchema,
  memory: modelSchema,
  initiative: modelSchema,
});
export async function storyModels(billing: BillingVersion, platform: Platform, signedIn: boolean) {
  const vertex = vertexConfig(billing, platform, signedIn);
  if (vertex) return { writer: vertex, memory: vertex, initiative: vertex };
  const writer = await defaultModel('fiction', platform, billing);
  if (!modelReady(writer)) return null;
  const roles = await db.aiModel.findMany({
    where: { id: { in: ['fiction-memory', 'fiction-initiative'] } },
  });
  const resolve = (role: string) => {
    const row = roles.find((r) => r.id === role);
    return row ? configuredModel(row, platform, billing) : writer;
  };
  return { writer, memory: resolve('fiction-memory'), initiative: resolve('fiction-initiative') };
}

export async function runAgent<T>(
  role: 'memory' | 'initiative',
  system: string,
  input: unknown,
  schema: z.ZodType<T>,
  saveId: string,
  actionId: string,
): Promise<T> {
  const row = await db.storyAction.findUniqueOrThrow({
    where: { saveId_actionId: { saveId, actionId } },
    select: { models: true },
  });
  const config = modelsSchema.parse(row.models)[role];
  const action = 'fiction.' + role;
  const result = await trackRequest(config, action, actionId, async (id) => {
    const response = await generateText({
      ...modelOptions(config, action, id, schema),
      system,
      prompt: JSON.stringify(input),
      output: Output.object({ schema }),
    });
    return { value: response.output, usage: usageFor(response.totalUsage) };
  });
  return result.value;
}

async function embedding() {
  return db.aiModel.findUniqueOrThrow({ where: { id: 'fiction-embedding' } });
}
export async function embeddingModel() {
  return (await embedding()).model;
}
export async function embedTexts(input: string[], requestId: string) {
  const { model, baseUrl, parameters } = await embedding();
  const { cost } = z
    .object({ cost: z.object({ input: z.number(), output: z.number() }).optional() })
    .parse(parameters);
  const config: ModelConfig = {
    model,
    baseUrl,
    settings: {},
    provider: 'embedding',
    platform: 'web',
    cost: cost && { inputCost: cost.input, outputCost: cost.output, cacheCost: 0 },
  };
  const result = await trackRequest(config, 'fiction.embedding', requestId, async (id) => {
    const response = await embedMany({
      model: compatibleProvider(config).embeddingModel(model),
      values: input,
      headers: { 'X-Request-Id': id },
      maxRetries: 0,
      telemetry: { functionId: 'fiction.embedding', recordInputs: false, recordOutputs: false },
    });
    return {
      value: response.embeddings,
      usage: { input: response.usage.tokens, cache: 0, output: 0 },
    };
  });
  return { model, vectors: result.value };
}
