import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type { Book, Note } from '@bypage/reading-core';
import { effectiveBookLanguage } from '@bypage/reading-core';
import { apiOrigin, askReading } from '../adapters/api';
import { useAccount } from '../adapters/account';
import { useApp } from '../context';
import type { SelectionRect } from './native-page-view';
import type { PassageSelection } from './passage';
import { FormattedAnswer } from './formatted-answer';
import { Button, Icon, Sheet } from './ui';

/** Compact floating toolbar anchored directly above/below an inline selection on the page. */
export function SelectionFloatingBar({
  rect,
  showTranslate,
  hasInlineTranslation,
  translating,
  onExplain,
  onHighlight,
  onNote,
  onAsk,
  onTranslate,
}: {
  rect: SelectionRect;
  showTranslate: boolean;
  hasInlineTranslation: boolean;
  translating: boolean;
  onExplain: () => void;
  onHighlight: () => void;
  onNote: () => void;
  onAsk: () => void;
  onTranslate: () => void;
}) {
  const { colors, preferences } = useApp();
  const zh = preferences.locale.startsWith('zh');
  const { width } = useWindowDimensions();
  const barWidth = Math.min(width - 24, showTranslate ? 336 : 272);
  const centerX = rect.x + rect.width / 2;
  const left = Math.max(12, Math.min(width - barWidth - 12, centerX - barWidth / 2));
  const preferAbove = rect.y > 88;
  const top = preferAbove ? Math.max(8, rect.y - 66) : rect.y + rect.height + 18;

  const actions = [
    { key: 'explain', label: zh ? '释义' : 'Define', onPress: onExplain },
    { key: 'highlight', label: zh ? '划线' : 'Mark', onPress: onHighlight },
    { key: 'note', label: zh ? '笔记' : 'Note', onPress: onNote },
    { key: 'ask', label: zh ? '问 AI' : 'Ask AI', onPress: onAsk },
    ...(showTranslate
      ? [
          {
            key: 'translate',
            label: translating
              ? zh
                ? '译中…'
                : '…'
              : hasInlineTranslation
                ? zh
                  ? '收译文'
                  : 'Hide'
                : zh
                  ? '译这段'
                  : 'Translate',
            onPress: onTranslate,
          },
        ]
      : []),
  ];

  return (
    <View
      style={{
        position: 'absolute',
        left,
        top,
        width: barWidth,
        zIndex: 20,
        backgroundColor: colors.surface,
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: colors.border,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-around',
        paddingHorizontal: 6,
        height: 44,
        shadowColor: '#000000',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.14,
        shadowRadius: 12,
        elevation: 10,
      }}
    >
      {actions.map((item, idx) => (
        <View key={item.key} style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
          {idx > 0 && (
            <View
              style={{
                width: StyleSheet.hairlineWidth,
                height: 16,
                backgroundColor: colors.border,
              }}
            />
          )}
          <Pressable
            accessibilityRole="button"
            onPress={item.onPress}
            style={({ pressed }) => ({
              flex: 1,
              height: 44,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.55 : 1,
            })}
          >
            <Text
              numberOfLines={1}
              style={{
                fontSize: 13,
                fontWeight: '500',
                color: colors.ink,
              }}
            >
              {item.label}
            </Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

/** Compact popover when tapping an existing highlight directly on the page. */
export function HighlightFloatingBar({
  note,
  rect,
  onEdit,
  onAsk,
  onDelete,
  onClose,
}: {
  note: Note;
  rect: SelectionRect;
  onEdit: () => void;
  onAsk: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { colors, preferences } = useApp();
  const zh = preferences.locale.startsWith('zh');
  const { width } = useWindowDimensions();
  const cardWidth = Math.min(width - 28, 300);
  const centerX = rect.x + rect.width / 2;
  const left = Math.max(14, Math.min(width - cardWidth - 14, centerX - cardWidth / 2));
  const preferAbove = rect.y > (note.text ? 130 : 76);
  const top = preferAbove ? Math.max(8, rect.y - (note.text ? 116 : 56)) : rect.y + rect.height + 12;

  return (
    <>
      <Pressable onPress={onClose} style={[StyleSheet.absoluteFill, { zIndex: 18 }]} />
      <View
        style={{
          position: 'absolute',
          left,
          top,
          width: cardWidth,
          zIndex: 20,
          backgroundColor: colors.surface,
          borderRadius: 14,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          paddingHorizontal: 14,
          paddingVertical: 10,
          gap: 8,
          shadowColor: '#000000',
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: 0.14,
          shadowRadius: 12,
          elevation: 10,
        }}
      >
        {!!note.text.trim() && (
          <Text numberOfLines={3} style={{ color: colors.ink, fontSize: 13.5, lineHeight: 20 }}>
            {note.text}
          </Text>
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Pressable onPress={onEdit} style={{ paddingVertical: 4, paddingHorizontal: 6 }}>
            <Text style={{ color: colors.ink, fontSize: 13, fontWeight: '500' }}>
              {note.text.trim() ? (zh ? '编辑笔记' : 'Edit note') : zh ? '写想法' : 'Add note'}
            </Text>
          </Pressable>
          <Pressable onPress={onAsk} style={{ paddingVertical: 4, paddingHorizontal: 6 }}>
            <Text style={{ color: colors.accent, fontSize: 13, fontWeight: '600' }}>
              {zh ? '问 AI' : 'Ask AI'}
            </Text>
          </Pressable>
          <Pressable onPress={onDelete} style={{ paddingVertical: 4, paddingHorizontal: 6 }}>
            <Text style={{ color: colors.error, fontSize: 13 }}>
              {zh ? '删除' : 'Remove'}
            </Text>
          </Pressable>
        </View>
      </View>
    </>
  );
}

/** Lightweight bottom card for contextual word/phrase lookup without leaving the page. */
export function ExplainSheet({
  book,
  chapterTitle,
  selection,
  visible,
  close,
  onSaveNote,
  onContinueAsk,
}: {
  book: Book;
  chapterTitle: string;
  selection: PassageSelection | null;
  visible: boolean;
  close: () => void;
  onSaveNote: (explanation: string, selection: PassageSelection) => Promise<boolean>;
  onContinueAsk: (selection: PassageSelection) => void;
}) {
  const { colors, preferences, t, openAccount } = useApp();
  const zh = preferences.locale.startsWith('zh');
  const account = useAccount();
  const [answer, setAnswer] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  const snippet = selection ? selection.text.slice(selection.start, selection.end).trim() : '';

  useEffect(() => {
    controllerRef.current?.abort();
    setAnswer('');
    setError('');
    setSaved(false);
    if (!visible || !selection || !snippet) {
      setLoading(false);
      return;
    }
    if (!account.session) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    void askReading(
      apiOrigin,
      {
        title: book.title,
        bookLanguage: effectiveBookLanguage(book),
        language: zh ? 'Simplified Chinese' : 'English',
        mode: 'explain',
        question: snippet.slice(0, 600),
        selection: snippet.slice(0, 1200),
        readingPassage: selection.paragraph.text.slice(0, 3000),
        scope: 'chapter',
        sources: [
          {
            id: selection.paragraph.id,
            chapter: chapterTitle,
            text: selection.paragraph.text.slice(0, 3500),
          },
        ],
        history: [],
      },
      controller.signal,
      (partial) => {
        if (!controller.signal.aborted) setAnswer(partial);
      },
    )
      .then((finalText) => {
        if (!controller.signal.aborted) setAnswer(finalText);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error && err.message && err.message !== 'Network request failed'
            ? err.message
            : t('aiError'),
        );
      })
      .finally(() => {
        if (controllerRef.current === controller) setLoading(false);
      });

    return () => controller.abort();
  }, [visible, selection, snippet, account.session, book, chapterTitle, zh, t]);

  const footer =
    selection && answer.trim() ? (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 18,
          paddingVertical: 10,
          gap: 12,
        }}
      >
        <Pressable
          disabled={saved || saving}
          onPress={async () => {
            if (!selection || saving || saved) return;
            setSaving(true);
            try {
              if (await onSaveNote(answer.trim(), selection)) setSaved(true);
            } finally {
              setSaving(false);
            }
          }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 }}
        >
          <Icon
            name={saved ? 'checkmark' : 'bookmark-outline'}
            size={16}
            color={saved ? colors.muted : colors.accent}
          />
          <Text style={{ color: saved ? colors.muted : colors.accent, fontSize: 14, fontWeight: '500' }}>
            {saved ? (zh ? '已存为笔记' : 'Saved') : zh ? '存为笔记' : 'Save note'}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => onContinueAsk(selection)}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderRadius: 16,
            backgroundColor: colors.soft,
          }}
        >
          <Icon name="sparkles-outline" size={15} color={colors.accent} />
          <Text style={{ color: colors.accent, fontSize: 13.5, fontWeight: '600' }}>
            {zh ? '继续问 AI' : 'Continue in AI'}
          </Text>
        </Pressable>
      </View>
    ) : null;

  return (
    <Sheet
      visible={visible && !!selection}
      title={snippet.length > 26 ? `${snippet.slice(0, 26)}…` : snippet || (zh ? '释义' : 'Lookup')}
      close={close}
      backdrop="none"
      footer={footer}
    >
      {!account.session ? (
        <View style={{ gap: 12 }}>
          <Text style={{ color: colors.muted, lineHeight: 22 }}>
            {zh ? '登录后可查看结合上下文的语境释义。' : 'Sign in for contextual explanations.'}
          </Text>
          <Button
            icon="person-outline"
            onPress={() => {
              close();
              openAccount();
            }}
          >
            {t('accountConnect')}
          </Button>
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {answer ? (
            <FormattedAnswer text={answer} compact />
          ) : loading ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 }}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={{ color: colors.muted, fontSize: 13 }}>
                {zh ? '正在结合语境释义…' : 'Explaining in context…'}
              </Text>
            </View>
          ) : null}
          {!!error && <Text style={{ color: colors.error, fontSize: 13 }}>{error}</Text>}
        </View>
      )}
    </Sheet>
  );
}
