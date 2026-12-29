import 'server-only';
import { randomUUID } from 'node:crypto';
import { APICallError, generateText, Output, streamText, type ModelMessage } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { z } from 'zod';
import { normalizeAIUrl } from '@/api-client/ai-endpoint';
import { beginOperation, logException } from '@/logger';
import { database as db } from '@/prisma/database';

export type AgentRole = 'director' | 'narrator' | 'agency' | 'summarizer';

type RoleModelConfig = {
  role: AgentRole;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  reasoningEffort?: string;
  maxTokens?: number;
};

type UpstreamDiagnostics = {
  requestId: string;
  role: AgentRole;
  model: string;
  baseUrl: string;
  upstreamRequestId?: string | null;
  upstreamStatus?: number;
  upstreamHeaders?: Record<string, string>;
  upstreamErrorBody?: string;
};

const unsupportedReasoning = new Set<string>();
const unsupportedStructuredOutputs = new Set<string>();

async function loadRoleConfig(role: AgentRole): Promise<RoleModelConfig | null> {
  const apiKey = process.env.AI_API_KEY?.trim();
  if (!apiKey) return null;

  const rows = await db.storyModel.findMany({
    where: { role: { in: ['default', role] } },
  });
  let primary = rows.find((row) => row.role === 'default');
  if (!primary && process.env.AI_BASE_URL?.trim() && process.env.AI_MODEL?.trim()) {
    primary = await db.storyModel.upsert({
      where: { role: 'default' },
      update: {},
      create: {
        role: 'default',
        baseUrl: normalizeAIUrl(process.env.AI_BASE_URL),
        model: process.env.AI_MODEL.trim(),
      },
    });
  }
  if (!primary?.model?.trim()) return null;

  const baseUrl = normalizeAIUrl(primary.baseUrl);
  const selected = rows.find((row) => row.role === role) ?? primary;
  if (normalizeAIUrl(selected.baseUrl) !== baseUrl) {
    throw new Error(`StoryModel role "${role}" baseUrl does not match default endpoint.`);
  }

  return {
    role,
    baseUrl,
    apiKey,
    model: selected.model.trim(),
    temperature: selected.temperature ?? undefined,
    reasoningEffort: selected.reasoningEffort ?? 'none',
    maxTokens: selected.maxTokens ?? undefined,
  };
}

export async function isStoryModelAvailable(): Promise<boolean> {
  try {
    return Boolean(await loadRoleConfig('narrator'));
  } catch (error) {
    logException('fiction.model.config', error);
    return false;
  }
}

function createModelClient(
  config: RoleModelConfig,
  diagnostics: UpstreamDiagnostics,
  supportsStructuredOutputs: boolean,
) {
  const provider = createOpenAICompatible({
    name: 'leafread',
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
    headers: { 'X-Request-Id': diagnostics.requestId },
    includeUsage: true,
    supportsStructuredOutputs,
    async fetch(url, init) {
      const response = await fetch(url, {
        ...init,
        redirect: 'error',
        cache: 'no-store',
      });
      diagnostics.upstreamStatus = response.status;
      diagnostics.upstreamRequestId = response.headers.get('x-request-id');
      diagnostics.upstreamHeaders = Object.fromEntries(response.headers.entries());
      if (!response.ok) {
        const bodyText = await response.text();
        diagnostics.upstreamErrorBody = bodyText;
        return new Response(bodyText, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
      return response;
    },
  });
  return provider.chatModel(config.model);
}

function isUnsupportedParamError(error: unknown, pattern: RegExp): boolean {
  const check = (candidate: unknown): boolean => {
    if (!candidate || typeof candidate !== 'object') return false;
    if (APICallError.isInstance(candidate)) {
      const text = `${candidate.message}\n${candidate.responseBody ?? ''}`;
      if (candidate.statusCode === 400 && pattern.test(text)) return true;
    }
    if ('cause' in candidate && candidate.cause) return check(candidate.cause);
    return false;
  };
  return check(error);
}

function providerOptionsFor(config: RoleModelConfig, modelKey: string) {
  if (
    !config.reasoningEffort ||
    config.reasoningEffort === 'default' ||
    unsupportedReasoning.has(modelKey)
  ) {
    return { openaiCompatible: { strictJsonSchema: true } };
  }
  return {
    openaiCompatible: {
      reasoningEffort: config.reasoningEffort,
      strictJsonSchema: true,
    },
  };
}

function extractJsonText(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

export type CallUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
};

function summarizeUsage(usage: {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
  outputTokenDetails?: { reasoningTokens?: number };
}): CallUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens,
    reasoningTokens: usage.outputTokenDetails?.reasoningTokens,
  };
}

export async function generateStructured<T>(options: {
  role: Exclude<AgentRole, 'narrator'>;
  system: string;
  messages: ModelMessage[];
  schema: z.ZodType<T>;
  schemaName: string;
  requestId?: string;
  signal?: AbortSignal;
}): Promise<{ data: T; usage: CallUsage; durationMs: number }> {
  const config = await loadRoleConfig(options.role);
  if (!config) throw new Error(`Story model for role "${options.role}" is not configured.`);

  const requestId = options.requestId ?? randomUUID();
  const modelKey = `${config.baseUrl}:${config.model}`;
  const started = Date.now();
  const op = beginOperation('ai.completion');
  const diagnostics: UpstreamDiagnostics = {
    requestId,
    role: options.role,
    model: config.model,
    baseUrl: config.baseUrl,
  };

  return op.run(async () => {
    const attempt = async (): Promise<{ data: T; usage: CallUsage }> => {
      const useStructured = !unsupportedStructuredOutputs.has(modelKey);
      const model = createModelClient(config, diagnostics, useStructured);
      if (useStructured) {
        const result = await generateText({
          model,
          system: options.system,
          messages: options.messages,
          output: Output.object({ schema: options.schema, name: options.schemaName }),
          temperature: config.temperature,
          maxOutputTokens: config.maxTokens,
          maxRetries: 1,
          abortSignal: options.signal,
          providerOptions: providerOptionsFor(config, modelKey),
        });
        return { data: result.output, usage: summarizeUsage(result.usage) };
      }

      const fallback = await generateText({
        model,
        system: `${options.system}\n\nReturn strictly one valid JSON object with no Markdown fences or commentary.`,
        messages: options.messages,
        temperature: config.temperature,
        maxOutputTokens: config.maxTokens,
        maxRetries: 1,
        abortSignal: options.signal,
        providerOptions: providerOptionsFor(config, modelKey),
      });
      const parsed = options.schema.parse(JSON.parse(extractJsonText(fallback.text)));
      return { data: parsed, usage: summarizeUsage(fallback.usage) };
    };

    try {
      let outcome: { data: T; usage: CallUsage };
      try {
        outcome = await attempt();
      } catch (firstError) {
        let retried = false;
        if (
          !unsupportedReasoning.has(modelKey) &&
          isUnsupportedParamError(firstError, /reasoning/i)
        ) {
          unsupportedReasoning.add(modelKey);
          retried = true;
        }
        if (
          !unsupportedStructuredOutputs.has(modelKey) &&
          isUnsupportedParamError(firstError, /response_format|json_schema|structured/i)
        ) {
          unsupportedStructuredOutputs.add(modelKey);
          retried = true;
        }
        if (!retried) throw firstError;
        outcome = await attempt();
      }
      op.finish('ok', diagnostics.upstreamStatus ?? 200);
      return { ...outcome, durationMs: Date.now() - started };
    } catch (error) {
      logException('fiction.llm.structured', error, diagnostics);
      op.finish(options.signal?.aborted ? 'cancelled' : 'error', diagnostics.upstreamStatus, error);
      throw error;
    }
  });
}

export async function streamProse(options: {
  system: string;
  messages: ModelMessage[];
  requestId?: string;
  signal?: AbortSignal;
  onText: (accumulated: string) => void;
}): Promise<{ text: string; usage: CallUsage; ttftMs: number; durationMs: number }> {
  const config = await loadRoleConfig('narrator');
  if (!config) throw new Error('Story narrator model is not configured.');

  const requestId = options.requestId ?? randomUUID();
  const modelKey = `${config.baseUrl}:${config.model}`;
  const started = Date.now();
  const op = beginOperation('ai.completion');
  const diagnostics: UpstreamDiagnostics = {
    requestId,
    role: 'narrator',
    model: config.model,
    baseUrl: config.baseUrl,
  };

  return op.run(async () => {
    const runStream = async () => {
      const model = createModelClient(config, diagnostics, false);
      let streamError: unknown;
      const result = streamText({
        model,
        system: options.system,
        messages: options.messages,
        temperature: config.temperature,
        maxOutputTokens: config.maxTokens,
        maxRetries: 0,
        abortSignal: options.signal,
        providerOptions: providerOptionsFor(config, modelKey),
        onError({ error }) {
          streamError = error;
        },
      });

      let accumulated = '';
      let ttftMs = 0;
      for await (const delta of result.textStream) {
        if (!delta) continue;
        if (!ttftMs) ttftMs = Date.now() - started;
        accumulated += delta;
        options.onText(accumulated);
      }
      if (streamError) throw streamError;

      const [finishReason, usage] = await Promise.all([result.finishReason, result.usage]);
      if (finishReason !== 'stop') {
        throw new Error(`Narrator stream stopped early (${finishReason}).`);
      }
      return {
        text: accumulated,
        usage: summarizeUsage(usage),
        ttftMs: ttftMs || Date.now() - started,
      };
    };

    try {
      let outcome: Awaited<ReturnType<typeof runStream>>;
      try {
        outcome = await runStream();
      } catch (firstError) {
        if (
          !unsupportedReasoning.has(modelKey) &&
          isUnsupportedParamError(firstError, /reasoning/i)
        ) {
          unsupportedReasoning.add(modelKey);
          outcome = await runStream();
        } else {
          throw firstError;
        }
      }
      op.finish('ok', diagnostics.upstreamStatus ?? 200);
      return { ...outcome, durationMs: Date.now() - started };
    } catch (error) {
      logException('fiction.llm.stream', error, diagnostics);
      op.finish(options.signal?.aborted ? 'cancelled' : 'error', diagnostics.upstreamStatus, error);
      throw error;
    }
  });
}
