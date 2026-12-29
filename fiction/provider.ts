import { randomUUID } from 'node:crypto';
import type { AssistantMessage, ProviderStreams } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { z } from 'zod';
import { logEvent, logException } from '@/logger';
import { responseFormat } from './output';

type ResponseLog = {
  requestId: string;
  agent: string;
  sessionId?: string;
  model: string;
  upstreamResponse?: { status: number; headers: Record<string, string> };
  body: string;
};

// Pi 的异常消息可能缩短响应。原文只跟随本次消息留在服务端，不进入 Pi 日志或存档。
const state = globalThis as typeof globalThis & {
  leafStoryResponses?: WeakMap<AssistantMessage, ResponseLog>;
};
const responses = (state.leafStoryResponses ??= new WeakMap<AssistantMessage, ResponseLog>());

export function logStoryResponse(
  error: unknown,
  message: AssistantMessage,
  fields: Record<string, unknown> = {},
) {
  logException('fiction.generate', error, { ...responses.get(message), ...fields, message });
}

type Stream = ProviderStreams['streamSimple'];

function withStoryOptions(
  send: Stream,
  output?: typeof responseFormat,
  requestId?: string,
): Stream {
  return (model, context, options) => {
    const format = output ?? responseFormat;
    const log: ResponseLog = {
      requestId: requestId ?? randomUUID(),
      agent: format.json_schema.name,
      sessionId: options?.sessionId,
      model: model.id,
      body: '',
    };
    // beforeRequest 异常时 Harness 会继续用原始历史。只允许发出本轮构造的上下文。
    const [system, user] = context.messages;
    if (
      context.messages.length !== 2 ||
      system.role !== 'system' ||
      system.sections ||
      system.toolsAdded ||
      system.toolsRemoved ||
      user.role !== 'user'
    ) {
      const error = new Error('续写上下文未准备完成。');
      logException('fiction.provider.context', error, log);
      throw error;
    }
    const events = send(model, context, {
      ...options,
      headers: { ...options?.headers, 'X-Request-Id': log.requestId },
      maxRetries: 0,
      async onPayload(payload, target) {
        try {
          const value = (await options?.onPayload?.(payload, target)) ?? payload;
          if (!value || typeof value !== 'object') throw new Error('无效的续写请求。');
          const body: Record<string, unknown> = { ...value, response_format: format };
          // streamSimple 会按上下文估算并填入上限。未指定长度时由上游决定。
          if (options?.maxTokens === undefined) {
            delete body.max_tokens;
            delete body.max_completion_tokens;
          }
          return body;
        } catch (error) {
          logException('fiction.provider.payload', error, log);
          throw error;
        }
      },
      async fetch(url, init) {
        try {
          const response = await fetch(url, { ...init, redirect: 'error', cache: 'no-store' });
          log.upstreamResponse = {
            status: response.status,
            headers: Object.fromEntries(response.headers),
          };
          if (!response.body) return response;
          const decoder = new TextDecoder();
          const capture = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              log.body += decoder.decode(chunk, { stream: true });
              controller.enqueue(chunk);
            },
            flush() {
              log.body += decoder.decode();
            },
          });
          void response.body.pipeTo(capture.writable).catch((error) => {
            // SDK 读到终帧就取消读取，pipeTo 会以 undefined 结束。真实异常仍保留上游原文。
            if (
              error === undefined &&
              response.ok &&
              log.body.trimEnd().endsWith('\ndata: [DONE]')
            ) {
              logEvent('ai.completion', { outcome: 'ok', status: response.status });
              return;
            }
            logException('fiction.provider.body', error, log);
          });
          return new Response(capture.readable, response);
        } catch (error) {
          logException('fiction.provider.fetch', error, log);
          throw error;
        }
      },
    });
    void events.result().then((message) => {
      responses.set(message, log);
      if (message.stopReason !== 'stop') {
        logStoryResponse(
          new Error(message.errorMessage || `${log.agent} 未完成（${message.stopReason}）。`),
          message,
        );
      }
    });
    return events;
  };
}

const api = openAICompletionsApi();

// 后台任务使用各自的输出协议和请求编号，不共享任何可变的请求选项。
export function agentStream(role: string, schema: z.ZodType, requestId: string) {
  return withStoryOptions(
    api.streamSimple,
    {
      type: 'json_schema',
      json_schema: {
        name: 'fiction_' + role,
        strict: true,
        schema: z.toJSONSchema(schema, { target: 'draft-7' }),
      },
    },
    requestId,
  );
}

export const storyApi: ProviderStreams = {
  stream: withStoryOptions(api.stream),
  streamSimple: withStoryOptions(api.streamSimple),
};
