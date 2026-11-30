import type { ComponentType } from 'react';
import { Platform, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';

type Event<T> = (event: NativeSyntheticEvent<T>) => void;

export type SelectionRect = { x: number; y: number; width: number; height: number };

export type NativePageChangeEvent = {
  chapterIndex: number;
  page: number;
  totalPages: number;
  paragraph: string;
  textOffset: number;
  textSource: 'original' | 'translation';
  visibleParagraphs: string[];
  references: { id: string; label: string; paragraph: string; start: number }[];
  userTurn: boolean;
};

export type NativeSelectionEvent =
  | { active: false }
  | {
      active: true;
      paragraph: string;
      source: 'original' | 'translation';
      start: number;
      end: number;
      rect: SelectionRect;
    };

export type NativeHighlightPressEvent = {
  noteId: string;
  paragraph: string;
  source: 'original' | 'translation';
  start: number;
  end: number;
  rect: SelectionRect;
};

export type NativePageProps = ViewProps & {
  chapterJSON: string;
  anchorJSON: string;
  effect: 'curl' | 'slide' | 'none';
  clearSelectionNonce: number;
  onPageChange: Event<NativePageChangeEvent>;
  onInteractionChange: Event<{ active: boolean }>;
  onCenterTap: Event<Record<string, never>>;
  onSelect: Event<NativeSelectionEvent>;
  onHighlightPress: Event<NativeHighlightPressEvent>;
  onBoundary: Event<{ direction: -1 | 1 }>;
  onImagePress: Event<{ placementId: string }>;
  onImageError: Event<{ placementId: string }>;
  onReferencePress: Event<{ id: string; paragraph: string; start: number }>;
};

const nativeReader = requireOptionalNativeModule<{
  layoutVersion?: number;
  inlineSelectionVersion?: number;
  mediaVersion?: number;
  referencesVersion?: number;
}>('ByPageReader');

export const nativeReaderSupportsNativeLayout = (nativeReader?.layoutVersion || 0) >= 2;
export const nativeReaderSupportsImages = (nativeReader?.mediaVersion || 0) >= 1;
export const nativeReaderSupportsReferences = (nativeReader?.referencesVersion || 0) >= 1;

export const NativePageView: ComponentType<NativePageProps> | null =
  Platform.OS === 'ios' && nativeReader
    ? requireNativeViewManager<NativePageProps>('ByPageReader')
    : null;
