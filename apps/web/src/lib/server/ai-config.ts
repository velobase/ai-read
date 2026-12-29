import 'server-only';
import { authEnabled } from './auth-config';
import { database } from '@/prisma/database';
import { effectiveTranslationPrompt } from '../translation-prompt';
import { normalizeAIUrl } from '@/api-client/ai-endpoint';
import type { Platform } from '@/api-client/billing';
import { getConfig } from './billing/ledger';
import {
  costFor,
  modelReady,
  modelSchema,
  vertexConfig,
  type BillingVersion,
  type ModelConfig,
} from './ai-provider';

export type ServerAIConfig = ModelConfig & {
  translationPrompt: string;
  accountManaged: true;
  billing?: BillingVersion;
};

export async function defaultModel(
  id: 'reading' | 'fiction',
  platform: Platform,
  billing?: BillingVersion,
) {
  const original = {
    baseUrl: process.env.AI_BASE_URL || '',
    model: process.env.AI_MODEL || '',
    parameters: {},
  };
  let row = process.env.DATABASE_URL ? await database.aiModel.findUnique({ where: { id } }) : null;
  if (!row && process.env.DATABASE_URL && original.baseUrl && original.model) {
    row = await database.aiModel.upsert({
      where: { id },
      update: {},
      create: { id, ...original, baseUrl: normalizeAIUrl(original.baseUrl) },
    });
  }
  return configuredModel(row ?? original, platform, billing);
}

export function configuredModel(
  row: { baseUrl: string; model: string; parameters: unknown },
  platform: Platform,
  billing?: BillingVersion,
): ModelConfig {
  return modelSchema.parse({
    provider: 'compatible',
    platform,
    baseUrl: row.baseUrl,
    model: row.model,
    settings: row.parameters,
    cost: costFor(billing?.config.models ?? [], row.model),
  });
}

export async function serverAIConfig(
  userId?: string,
  platform: Platform = 'web',
): Promise<ServerAIConfig> {
  if (authEnabled() && !userId)
    return {
      platform: 'web',
      model: '',
      baseUrl: '',
      provider: 'compatible',
      settings: {},
      translationPrompt: effectiveTranslationPrompt(''),
      accountManaged: true,
    };
  const [user, billing] = await Promise.all([
    userId
      ? database.user.findUniqueOrThrow({
          where: { id: userId },
          select: { translationPrompt: true },
        })
      : null,
    userId && process.env.DATABASE_URL ? getConfig() : undefined,
  ]);
  const model =
    (billing && vertexConfig(billing, platform, !!user)) ??
    (await defaultModel('reading', platform, billing));
  return {
    ...model,
    billing,
    translationPrompt: effectiveTranslationPrompt(user?.translationPrompt),
    accountManaged: true,
  };
}
export async function publicAIConfig(userId?: string) {
  const config = await serverAIConfig(userId);
  return {
    baseUrl: config.baseUrl,
    model: config.model,
    translationPrompt: config.translationPrompt,
    hasKey: modelReady(config),
    accountManaged: true,
    updatedAt: null,
  };
}
