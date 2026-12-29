import { createContext, useContext } from 'react';
import { Platform } from 'react-native';
import { NativePageView } from './components/native-page-view';
import type { Locale, TextKey } from './i18n';

export const serifFont = Platform.OS === 'android' ? 'serif' : 'Georgia';
export const chineseSerifFont = Platform.OS === 'android' ? 'serif' : 'SongtiSC-Regular';
export const codeFont = Platform.OS === 'android' ? 'monospace' : 'Menlo';
export type Preferences = {
  locale: Locale;
  shelfView: 'grid' | 'list';
  theme: 'paper' | 'night';
  fontSize: number;
  lineHeight: number;
  serif: boolean;
  mode: 'original' | 'bilingual' | 'translation';
  language: string;
  speechRate: number;
  turnMode: 'paged' | 'scroll';
  pageEffect: 'curl' | 'slide' | 'none';
  scrollFlow: 'continuous' | 'chapter';
};
export const defaultPreferences: Preferences = {
  locale: 'en',
  shelfView: 'grid',
  theme: 'paper',
  fontSize: 19,
  lineHeight: 1.75,
  serif: true,
  mode: 'bilingual',
  language: 'zh-CN',
  speechRate: 0.9,
  turnMode: NativePageView ? 'paged' : 'scroll',
  pageEffect: 'curl',
  scrollFlow: 'continuous',
};
export function cleanPreferences(raw: Partial<Preferences>): Preferences {
  return {
    locale: raw.locale === 'zh-CN' ? 'zh-CN' : 'en',
    shelfView: raw.shelfView === 'list' ? 'list' : defaultPreferences.shelfView,
    theme: raw.theme === 'night' ? 'night' : 'paper',
    fontSize: Number.isFinite(raw.fontSize) ? Math.max(15, Math.min(30, raw.fontSize!)) : 19,
    lineHeight: Number.isFinite(raw.lineHeight)
      ? Math.max(1.4, Math.min(2.2, raw.lineHeight!))
      : 1.75,
    serif: raw.serif !== false,
    mode: ['original', 'bilingual', 'translation'].includes(raw.mode || '')
      ? raw.mode!
      : defaultPreferences.mode,
    language:
      typeof raw.language === 'string' && /^[a-zA-Z-]{2,20}$/.test(raw.language)
        ? raw.language
        : 'zh-CN',
    turnMode: raw.turnMode === 'scroll' ? 'scroll' : defaultPreferences.turnMode,
    pageEffect: raw.pageEffect === 'slide' || raw.pageEffect === 'none' ? raw.pageEffect : 'curl',
    scrollFlow: raw.scrollFlow === 'chapter' ? 'chapter' : 'continuous',
    speechRate: Number.isFinite(raw.speechRate)
      ? Math.max(0.5, Math.min(1.5, raw.speechRate!))
      : 0.9,
  };
}
export const palettes = {
  paper: {
    background: '#F8F6F0',
    surface: '#FDFBF7',
    ink: '#22211E',
    muted: '#7C7870',
    border: '#E6E1D6',
    accent: '#245E46',
    soft: '#ECE8DF',
    highlight: '#F0E3B4',
    error: '#A63D3D',
  },
  night: {
    background: '#151617',
    surface: '#1D1E20',
    ink: '#D9D8D3',
    muted: '#878580',
    border: '#2C2D30',
    accent: '#75AC92',
    soft: '#26282A',
    highlight: '#463E23',
    error: '#E28C88',
  },
};
export const AppContext = createContext<{
  preferences: Preferences;
  patch: (value: Partial<Preferences>) => void;
  colors: typeof palettes.paper;
  t: (key: TextKey, values?: Record<string, string | number>) => string;
  notify: (text: string) => void;
  openAccount: () => void;
}>(null!);
export const useApp = () => useContext(AppContext);
