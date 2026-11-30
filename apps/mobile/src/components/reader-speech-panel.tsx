import { Pressable, Text, View } from 'react-native';
import { safeReadingQuote } from '@bypage/reading-core';
import { useApp } from '../context';
import type { SpeechPlan, SpeechScope, SpeechSource } from '../adapters/speech-plan';
import type { useReaderSpeech } from './use-reader-speech';
import { Button, Chip, IconButton } from './ui';

export function ReaderSpeechPanel({
  speech,
  plan,
  scope,
  source,
  selectionAvailable = false,
  onScope,
  onSource,
  onStart,
  onShowPassage,
}: {
  speech: ReturnType<typeof useReaderSpeech>;
  plan: SpeechPlan;
  scope: SpeechScope;
  source: SpeechSource;
  targetLanguage: string;
  selectionAvailable?: boolean;
  onScope: (scope: SpeechScope) => void;
  onSource: (source: SpeechSource) => void;
  onStart: () => void;
  onShowPassage: () => void;
}) {
  const { colors, t, preferences, patch } = useApp();
  const state = speech.state;
  const active = ['loading', 'speaking', 'paused'].includes(state.status);
  const current = state.current;
  const ready = plan.segments.filter((segment) => segment.chunks.length > 0).length;
  const preview = current && state.status !== 'idle' ? current : plan.segments[0];
  const previewStart = preview?.startOffset || 0;
  const previewEnd = preview?.endOffset || 0;
  const rangeLength = current ? current.endOffset - current.startOffset : 0;
  const progress =
    current && rangeLength > 0
      ? Math.round(
          Math.max(0, Math.min(1, (current.textOffset - current.startOffset) / rangeLength)) * 100,
        )
      : 0;

  return (
    <View style={{ gap: 16 }}>
      {!!preview?.text && (
        <Pressable
          disabled={!current || state.status === 'idle'}
          onPress={onShowPassage}
          style={{
            gap: 8,
            backgroundColor: colors.background,
            borderRadius: 12,
            padding: 14,
          }}
        >
          <Text numberOfLines={3} style={{ color: colors.ink, fontSize: 14.5, lineHeight: 22 }}>
            {safeReadingQuote(
              preview.text,
              previewStart,
              Math.min(400, previewEnd - previewStart),
            )}
          </Text>
          {current && state.status !== 'idle' && (
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
              <View style={{ height: 2.5, flex: 1, backgroundColor: colors.border, borderRadius: 2 }}>
                <View
                  style={{
                    height: 2.5,
                    width: `${progress}%`,
                    backgroundColor: colors.accent,
                    borderRadius: 2,
                  }}
                />
              </View>
              <Text style={{ fontSize: 11, color: colors.muted }}>
                {state.ordinal}/{state.total}
              </Text>
            </View>
          )}
        </Pressable>
      )}

      {state.reason === 'speech-error' && (
        <Text accessibilityRole="alert" style={{ color: colors.error, fontSize: 13 }}>
          {t('speechError')}
        </Text>
      )}
      {state.reason === 'missing-translation' && (
        <Text accessibilityRole="alert" style={{ color: colors.muted, fontSize: 13 }}>
          {t('speechMissingStopped')}
        </Text>
      )}

      {!active && (
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{t('speed')}</Text>
            <View style={{ flexDirection: 'row', gap: 4 }}>
              {[0.7, 0.9, 1.1, 1.3].map((speechRate) => (
                <Chip
                  key={speechRate}
                  active={preferences.speechRate === speechRate}
                  onPress={() => patch({ speechRate })}
                >{`${speechRate}×`}</Chip>
              ))}
            </View>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{t('speechSource')}</Text>
            <View style={{ flexDirection: 'row', gap: 4 }}>
              <Chip active={source === 'original'} onPress={() => onSource('original')}>
                {t('original')}
              </Chip>
              <Chip active={source === 'translation'} onPress={() => onSource('translation')}>
                {t('translation')}
              </Chip>
            </View>
          </View>
          {selectionAvailable && (
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Chip active={scope === 'selection'} onPress={() => onScope('selection')}>
                {t('speechSelectedText')}
              </Chip>
              <Chip active={scope === 'chapter'} onPress={() => onScope('chapter')}>
                {t('speechRestOfChapter')}
              </Chip>
            </View>
          )}
        </View>
      )}

      {active ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <IconButton
            icon="play-skip-back"
            label={t('speechPrevious')}
            disabled={!state.canPrevious}
            onPress={() => void speech.previous()}
          />
          <View style={{ flex: 1 }}>
            <Button
              icon={state.status === 'paused' ? 'play' : 'pause'}
              onPress={() =>
                void (state.status === 'paused' ? speech.resume() : speech.pause())
              }
            >
              {t(state.status === 'paused' ? 'speechResume' : 'speechPause')}
            </Button>
          </View>
          <IconButton
            icon="play-skip-forward"
            label={t('speechNext')}
            disabled={!state.canNext}
            onPress={() => void speech.next()}
          />
          <IconButton icon="stop" label={t('stop')} onPress={() => void speech.stop()} />
        </View>
      ) : (
        <Button icon="headset-outline" disabled={!ready} onPress={onStart}>
          {t('speechStart')}
        </Button>
      )}
    </View>
  );
}
