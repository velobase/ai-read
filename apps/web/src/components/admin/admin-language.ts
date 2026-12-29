'use client';

import { useCallback } from 'react';
import { useI18n } from '@/lib/i18n/provider';

export function useAdminLanguage() {
  const { locale } = useI18n();
  return useCallback((zh: string, en: string) => (locale.startsWith('zh') ? zh : en), [locale]);
}

export type Translate = ReturnType<typeof useAdminLanguage>;
