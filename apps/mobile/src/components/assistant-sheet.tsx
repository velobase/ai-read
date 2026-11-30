import { accountRevision, subscribeAccount, useAccount } from '../adapters/account';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { Book, NoteAnchor, Position, ReadingScope } from '@bypage/reading-core';
import { effectiveBookLanguage, readingScopeParagraphs } from '@bypage/reading-core';
import type { MobileCapabilities } from '@bypage/api-client';
import { apiOrigin, askReading, checkConnection } from '../adapters/api';
import {
  assistantHistoryPartition,
  captureAssistantHistoryFocus,
  hydrateAssistantHistoryTurn,
  listAssistantHistory,
  markAssistantTurnSaved,
  sameAssistantHistoryPartition,
  saveAssistantTurn,
  type AssistantHistoryCursor,
  type AssistantHistoryPartition,
  type AssistantHistoryTurn,
} from '../adapters/assistant-history';
import { readExactTranslation, readExactTranslations } from '../adapters/database';
import {
  originalEvidenceWindow,
  readingEvidence,
  validEvidenceSelection,
  type EvidenceSource,
} from '../adapters/reading-evidence';
import { shareAssistantAnswer } from '../adapters/assistant-share';
import { useApp } from '../context';
import { useLibrary } from '../library-context';
import type { LibraryLease } from '../adapters/library-scope';
import { Button, Icon, Sheet } from './ui';
import type { PassageSelection } from './passage';
import { FormattedAnswer, type InlineCitation } from './formatted-answer';

type Turn = {
  lease: LibraryLease;
  record: AssistantHistoryTurn;
  sources: EvidenceSource[];
  focus: PassageSelection | null;
  pending: boolean;
  persisted: boolean;
  saveError?: boolean;
};

const identityKey = (partition: AssistantHistoryPartition) =>
  JSON.stringify([partition.origin, partition.accountId]);
const scopeKeys = { chapter: 'aiScopeChapter', read: 'aiScopeRead', book: 'aiScopeBook' } as const;

function starterChips(hasExplicitSelection: boolean, zh: boolean) {
  if (hasExplicitSelection) {
    return zh
      ? [
          { label: '讲透这段', prompt: '用简洁直白的话讲清楚这段文字的核心意思和语境。' },
          { label: '拆解长句', prompt: '帮我拆解这段文字的句子结构、关键词和表达细节。' },
          { label: '联系前文', prompt: '这段文字和前文是什么关系？承接或回应了什么？' },
        ]
      : [
          { label: 'Explain clearly', prompt: 'Explain the core meaning of this passage clearly in context.' },
          { label: 'Break down phrasing', prompt: 'Break down the sentence structure and key nuances in this passage.' },
          { label: 'Connect context', prompt: 'How does this passage connect to what came before?' },
        ];
  }
  return zh
    ? [
        { label: '梳理本章', prompt: '简明梳理这一章的核心脉络和主要论点。' },
        { label: '关键概念', prompt: '列出这一章出现的关键概念或人物及其作用。' },
        { label: '核心论点', prompt: '作者在这一章最核心的观点和前提是什么？' },
      ]
    : [
        { label: 'Chapter overview', prompt: 'Summarize the main thread and key points of this chapter.' },
        { label: 'Key concepts', prompt: 'List the key concepts or figures in this chapter and their roles.' },
        { label: 'Core argument', prompt: 'What is the author’s central claim and underlying premise here?' },
      ];
}

export function AssistantSheet({
  book,
  position,
  focus,
  hasExplicitSelection = false,
  visible,
  onShow,
  onDismiss,
  close,
  onCollapseForCitation,
  open,
  save,
}: {
  book: Book;
  position: Position;
  focus: PassageSelection;
  hasExplicitSelection?: boolean;
  visible: boolean;
  onShow?: () => void;
  onDismiss?: () => void;
  close: () => void;
  /** Called after jumping to a cited passage so the sheet folds into a compact pill instead of closing. */
  onCollapseForCitation?: () => void;
  open: (
    chapter: number,
    paragraph: string,
    anchor: NoteAnchor,
    signal: AbortSignal,
  ) => Promise<boolean>;
  save: (answer: string, focus: PassageSelection) => Promise<boolean>;
}) {
  const { colors, preferences, t, openAccount } = useApp();
  const zh = preferences.locale.startsWith('zh');
  const lease = useLibrary();
  const account = useAccount();
  const origin = apiOrigin;
  const [capabilities, setCapabilities] = useState<MobileCapabilities | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [question, setQuestion] = useState('');
  const [scope, setScope] = useState<ReadingScope>('chapter');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadedIdentity, setHistoryLoadedIdentity] = useState<{
    lease: LibraryLease;
    bookId: string;
    identity: string;
  } | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [cursor, setCursor] = useState<AssistantHistoryCursor | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const [openingCitation, setOpeningCitation] = useState<string | null>(null);
  const [citationError, setCitationError] = useState<string | null>(null);

  const citationOperation = useRef<AbortController | null>(null);
  const operation = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const currentScope = useRef({ lease, bookId: book.id });
  currentScope.current = { lease, bookId: book.id };
  const connectionSequence = useRef(0);
  const historySequence = useRef(0);
  const writes = useRef(new Map<string, Promise<void>>());
  const savingRef = useRef(false);
  const sharingRef = useRef(false);
  const scrollView = useRef<ScrollView | null>(null);
  const userScrolled = useRef(false);
  const isVisible = useRef(visible);
  isVisible.current = visible;

  const partition = assistantHistoryPartition(origin, capabilities?.aiContextKey);
  const identity = partition ? identityKey(partition) : null;
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;

  const focusEntry = useMemo(() => {
    for (const [chapterIndex, chapter] of book.chapters.entries()) {
      const paragraph = chapter.paragraphs.find((item) => item.id === focus.paragraph.id);
      if (paragraph) return { paragraph, chapterIndex };
    }
    return null;
  }, [book, focus.paragraph.id]);

  const evidencePosition = useMemo(
    () =>
      focusEntry && scope !== 'read'
        ? { ...position, chapter: focusEntry.chapterIndex, paragraph: focusEntry.paragraph.id }
        : position,
    [focusEntry, position, scope],
  );

  const entries = useMemo(
    () => (visible ? readingScopeParagraphs(book, evidencePosition, scope) : []),
    [book, evidencePosition, scope, visible],
  );
  const allowedIds = useMemo(() => new Set(entries.map((entry) => entry.paragraph.id)), [entries]);

  const selected = useMemo<PassageSelection | null>(() => {
    if (
      focusEntry &&
      allowedIds.has(focus.paragraph.id) &&
      validEvidenceSelection(focus) &&
      focus.paragraph.text === focusEntry.paragraph.text &&
      (focus.source === 'original'
        ? focus.text === focusEntry.paragraph.text
        : focus.source === 'translation' &&
          !!focus.language &&
          /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(focus.language))
    )
      return focus;
    return null;
  }, [allowedIds, focusEntry, focus]);

  const selectionError = !selected
    ? 'aiSelectionUnavailable'
    : selected.end - selected.start > 4000
      ? 'aiSelectionTooLong'
      : null;

  const visibleTurns = turns.filter(
    (turn) =>
      turn.lease === lease &&
      turn.record.bookId === book.id &&
      identityKey(turn.record.partition) === identity,
  );
  const historyLoadedHere =
    historyLoadedIdentity?.lease === lease &&
    historyLoadedIdentity.bookId === book.id &&
    historyLoadedIdentity.identity === identity;
  const historyReady = !!identity && historyLoadedHere && !historyLoading && !historyError;

  function ownsView() {
    return (
      mounted.current &&
      lease.isCurrent() &&
      currentScope.current.lease === lease &&
      currentScope.current.bookId === book.id
    );
  }
  function ownsTurn(turn: Turn) {
    return (
      ownsView() &&
      turn.lease === lease &&
      turn.record.bookId === book.id &&
      identityKey(turn.record.partition) === currentIdentity.current
    );
  }
  function scrollToEnd(animated = true) {
    if (!ownsView() || !isVisible.current || userScrolled.current) return;
    requestAnimationFrame(() => {
      scrollView.current?.scrollToEnd({ animated });
    });
  }
  function replaceTurn(id: string, change: (turn: Turn) => Turn) {
    if (ownsView())
      setTurns((old) => old.map((turn) => (turn.record.id === id ? change(turn) : turn)));
  }

  async function persist(turn: Turn) {
    const writeKey = JSON.stringify([turn.lease.handle.key, turn.record.bookId, turn.record.id]);
    const existing = writes.current.get(writeKey);
    if (existing) return existing;
    const task = (async () => {
      try {
        const stored = await saveAssistantTurn(turn.lease.handle, book, turn.record);
        replaceTurn(stored.id, (current) => ({
          ...current,
          record: stored,
          persisted: true,
          saveError: false,
        }));
      } catch {
        replaceTurn(turn.record.id, (current) => ({
          ...current,
          persisted: false,
          saveError: true,
        }));
      }
    })();
    writes.current.set(writeKey, task);
    try {
      await task;
    } finally {
      if (writes.current.get(writeKey) === task) writes.current.delete(writeKey);
    }
  }

  async function loadHistory(older = false) {
    const captured = assistantHistoryPartition(origin, capabilities?.aiContextKey);
    if (!ownsView() || !captured || (older && (!cursor || !historyLoadedHere))) return;
    if (older) userScrolled.current = true;
    const key = identityKey(captured);
    const ticket = ++historySequence.current;
    setHistoryLoading(true);
    setHistoryError(false);
    try {
      await Promise.allSettled([...writes.current.values()]);
      if (!ownsView() || ticket !== historySequence.current || currentIdentity.current !== key)
        return;
      const page = await listAssistantHistory(lease.handle, book, {
        identity: captured,
        ...(older && cursor ? { before: cursor } : {}),
        limit: 20,
      });
      const translations: Record<string, string> = Object.create(null);
      const exact = await readExactTranslations(lease.handle, book.id, [
        ...new Set(
          page.turns.flatMap((turn) =>
            turn.focus.source === 'translation' ? [turn.focus.translationKey] : [],
          ),
        ),
      ]);
      for (const version of Object.values(exact)) translations[version.key] = version.text;
      if (!ownsView() || ticket !== historySequence.current || currentIdentity.current !== key)
        return;
      const loaded: Turn[] = page.turns.map((record) => ({
        lease,
        record,
        ...hydrateAssistantHistoryTurn(book, record, translations),
        pending: false,
        persisted: true,
      }));
      setTurns((old) => {
        const items = new Map(
          old
            .filter(
              (turn) =>
                turn.lease === lease &&
                turn.record.bookId === book.id &&
                identityKey(turn.record.partition) === key &&
                (older || turn.pending || !turn.persisted),
            )
            .map((turn) => [turn.record.id, turn]),
        );
        for (const turn of loaded) {
          const previous = items.get(turn.record.id);
          if (!previous?.pending && !previous?.saveError)
            items.set(
              turn.record.id,
              previous?.record.saved ? { ...turn, record: { ...turn.record, saved: true } } : turn,
            );
        }
        return [...items.values()].sort(
          (a, b) =>
            a.record.createdAt - b.record.createdAt || a.record.id.localeCompare(b.record.id),
        );
      });
      setCursor(page.nextCursor);
      setHistoryLoadedIdentity({ lease, bookId: book.id, identity: key });
      if (!older) {
        userScrolled.current = false;
        scrollToEnd(false);
      }
    } catch {
      if (ownsView() && ticket === historySequence.current && currentIdentity.current === key)
        setHistoryError(true);
    } finally {
      if (ownsView() && ticket === historySequence.current) setHistoryLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    let revision = accountRevision();
    const unsubscribe = subscribeAccount(() => {
      if (revision !== accountRevision()) {
        revision = accountRevision();
        operation.current?.abort();
        citationOperation.current?.abort();
        connectionSequence.current++;
      }
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        operation.current?.abort();
        citationOperation.current?.abort();
      }
    });
    return () => {
      mounted.current = false;
      historySequence.current++;
      connectionSequence.current++;
      operation.current?.abort();
      citationOperation.current?.abort();
      subscription.remove();
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const revoke = () => {
      historySequence.current++;
      connectionSequence.current++;
      operation.current?.abort();
      citationOperation.current?.abort();
    };
    lease.signal.addEventListener('abort', revoke, { once: true });
    if (!lease.isCurrent()) revoke();
    return () => {
      lease.signal.removeEventListener('abort', revoke);
      revoke();
    };
  }, [lease, book.id]);

  // Silently pre-warm connection capabilities when the reader opens so tapping AI is instant.
  useEffect(() => {
    if (!lease.isCurrent() || account.loading || account.busy || !origin) return;
    let alive = true;
    const controller = new AbortController();
    setConnecting(true);
    void checkConnection(origin, controller.signal)
      .then((value) => {
        if (alive && ownsView()) {
          setCapabilities(value);
          setError('');
        }
      })
      .catch(() => {
        if (alive && ownsView() && isVisible.current) setError(t('serverUnavailable'));
      })
      .finally(() => {
        if (alive && ownsView()) setConnecting(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [lease, origin, account.revision, account.loading, account.busy]);

  useEffect(() => {
    if (!visible || !identity || !lease.isCurrent()) return;
    if (!historyLoadedHere) void loadHistory();
    else {
      userScrolled.current = false;
      scrollToEnd(false);
    }
    return () => {
      historySequence.current++;
    };
  }, [lease, book.id, visible, identity]);

  useEffect(() => {
    operation.current?.abort();
    citationOperation.current?.abort();
    setError('');
  }, [origin, account.revision]);

  const closeSheet = () => {
    operation.current?.abort();
    citationOperation.current?.abort();
    close();
  };

  async function readCitation(source: EvidenceSource, key: string) {
    if (!ownsView() || citationOperation.current) return;
    const controller = new AbortController();
    citationOperation.current = controller;
    setOpeningCitation(key);
    setCitationError(null);
    try {
      const opened = await open(
        source.chapterIndex,
        source.id,
        { source: 'original', start: source.start, end: source.start + source.text.length },
        controller.signal,
      );
      if (opened && !controller.signal.aborted && ownsView()) {
        onCollapseForCitation?.();
      } else if (!opened && !controller.signal.aborted && ownsView()) {
        setCitationError(key);
      }
    } catch {
      if (!controller.signal.aborted && ownsView()) setCitationError(key);
    } finally {
      if (citationOperation.current === controller) {
        citationOperation.current = null;
        if (ownsView()) setOpeningCitation(null);
      }
    }
  }

  async function connect() {
    if (!ownsView()) return;
    const ticket = ++connectionSequence.current;
    const revision = accountRevision();
    const owns = () =>
      ownsView() && ticket === connectionSequence.current && revision === accountRevision();
    setConnecting(true);
    setError('');
    try {
      const next = await checkConnection(origin);
      if (!owns()) return;
      setCapabilities(next);
    } catch {
      if (owns()) setError(t('serverUnavailable'));
    } finally {
      if (ownsView() && ticket === connectionSequence.current) setConnecting(false);
    }
  }

  async function send(value = question) {
    const capturedPartition = assistantHistoryPartition(origin, capabilities?.aiContextKey);
    if (
      !ownsView() ||
      !value.trim() ||
      busy ||
      operation.current ||
      !capabilities?.nativeAI ||
      !historyReady ||
      !capturedPartition ||
      !selected ||
      selectionError ||
      !entries.length
    )
      return;
    Keyboard.dismiss();
    userScrolled.current = false;
    const controller = new AbortController();
    operation.current = controller;
    const revision = accountRevision();
    const key = identityKey(capturedPartition);
    const owns = () =>
      ownsView() &&
      operation.current === controller &&
      revision === accountRevision() &&
      currentIdentity.current === key;
    setBusy(true);
    if (selected.source === 'translation') {
      try {
        const version = selected.translationKey
          ? await readExactTranslation(lease.handle, book.id, selected.translationKey)
          : null;
        if (!owns() || controller.signal.aborted) throw new Error('cancelled');
        if (
          !version ||
          version.language !== selected.language ||
          version.paragraphId !== selected.paragraph.id ||
          version.text !== selected.text
        )
          throw new Error('selection_changed');
      } catch {
        if (owns() && !controller.signal.aborted) setError(t('aiSelectionUnavailable'));
        if (operation.current === controller) {
          operation.current = null;
          if (ownsView()) setBusy(false);
        }
        return;
      }
    }
    const createdAt = Date.now();
    let turn: Turn;
    try {
      turn = {
        lease,
        record: {
          id: Crypto.randomUUID(),
          bookId: book.id,
          createdAt,
          updatedAt: createdAt,
          partition: capturedPartition,
          ...(capabilities.aiModel ? { model: capabilities.aiModel.slice(0, 200) } : {}),
          scope,
          question: value.trim().slice(0, 3000),
          answer: '',
          status: 'stopped',
          saved: false,
          focus: captureAssistantHistoryFocus(selected),
          sources: [],
        },
        sources: [],
        focus: selected,
        pending: true,
        persisted: false,
      };
    } catch {
      operation.current = null;
      setBusy(false);
      setError(t('aiFocusUnavailable'));
      return;
    }
    setError('');
    setQuestion('');
    setTurns((old) => [
      ...old.filter(
        (item) =>
          item.lease === lease &&
          item.record.bookId === book.id &&
          identityKey(item.record.partition) === key,
      ),
      turn,
    ]);
    scrollToEnd(true);
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const evidence = await readingEvidence(
        entries,
        evidencePosition,
        selected,
        value,
        controller.signal,
      );
      if (!owns() || controller.signal.aborted) throw new Error('cancelled');
      turn = {
        ...turn,
        sources: evidence.sources,
        record: {
          ...turn.record,
          sources: evidence.sources.map((source) => ({
            paragraphId: source.id,
            start: source.start,
            end: source.start + source.text.length,
          })),
          context: { totalParagraphs: evidence.totalParagraphs, partial: evidence.partial },
        },
      };
      replaceTurn(turn.record.id, () => turn);
      const answer = await askReading(
        origin,
        {
          title: book.title,
          bookLanguage: effectiveBookLanguage(book),
          language: preferences.locale === 'zh-CN' ? 'Simplified Chinese' : 'English',
          question: turn.record.question,
          selection: selected.text.slice(selected.start, selected.end),
          readingPassage:
            evidence.sources.find((source) => source.id === selected.paragraph.id)?.text ||
            originalEvidenceWindow(
              selected.paragraph.text,
              selected.source === 'original' ? selected : undefined,
            ).text,
          scope,
          context: turn.record.context,
          ...(capturedPartition.contextKey ? { aiContextKey: capturedPartition.contextKey } : {}),
          sources: evidence.sources.map(({ id, text, chapter }) => ({ id, text, chapter })),
          history: visibleTurns
            .filter(
              (item) =>
                item.record.status === 'complete' &&
                !item.pending &&
                !!item.record.answer.trim() &&
                item.record.sources.length > 0 &&
                sameAssistantHistoryPartition(item.record.partition, capturedPartition) &&
                item.record.sources.every((source) => allowedIds.has(source.paragraphId)),
            )
            .slice(-3)
            .flatMap((item) => [
              { role: 'user' as const, content: item.record.question },
              { role: 'assistant' as const, content: item.record.answer.slice(0, 4000) },
            ]),
        },
        controller.signal,
        (partialAnswer) => {
          turn = { ...turn, record: { ...turn.record, answer: partialAnswer } };
          if (owns()) {
            replaceTurn(turn.record.id, () => turn);
            scrollToEnd(false);
          }
        },
      );
      turn = { ...turn, record: { ...turn.record, answer, status: 'complete' } };
    } catch (failure) {
      turn = {
        ...turn,
        record: { ...turn.record, status: controller.signal.aborted ? 'stopped' : 'error' },
      };
      if (owns()) {
        setQuestion(value);
        if (failure instanceof Error && failure.message === 'native_ai_configuration_changed') {
          setCapabilities(null);
          setConnecting(true);
          setError(t('aiConfigurationChanged'));
          try {
            const next = await checkConnection(origin, controller.signal);
            if (owns()) setCapabilities(next);
          } catch {
            /* Keep the question and visible explanation. */
          } finally {
            if (owns()) setConnecting(false);
          }
        } else
          setError(
            controller.signal.aborted
              ? t('aiStopped')
              : failure instanceof Error &&
                  ![
                    'Network request failed',
                    'incomplete_response',
                    'empty_response',
                    'cancelled',
                  ].includes(failure.message)
                ? failure.message
                : t('aiError'),
          );
      }
    } finally {
      clearTimeout(timer);
      turn = { ...turn, pending: false };
      replaceTurn(turn.record.id, () => turn);
      await persist(turn);
      if (operation.current === controller) {
        operation.current = null;
        if (ownsView()) setBusy(false);
      }
    }
  }

  async function saveThought(turn: Turn) {
    if (!ownsTurn(turn) || savingRef.current) return;
    if (!turn.focus || turn.record.answer.length > 50000) {
      setActionError({
        id: turn.record.id,
        text: t(turn.focus ? 'aiThoughtTooLong' : 'aiFocusUnavailable'),
      });
      return;
    }
    savingRef.current = true;
    setSaving(turn.record.id);
    setActionError(null);
    try {
      if (!(await save(turn.record.answer, turn.focus))) throw new Error('note_not_saved');
      replaceTurn(turn.record.id, (item) => ({ ...item, record: { ...item.record, saved: true } }));
      try {
        await markAssistantTurnSaved(turn.lease.handle, turn.record.bookId, turn.record.id);
      } catch {
        if (ownsView()) setActionError({ id: turn.record.id, text: t('aiHistorySaveStateError') });
      }
    } catch {
      if (ownsView()) setActionError({ id: turn.record.id, text: t('noteSavedError') });
    } finally {
      savingRef.current = false;
      if (ownsView()) setSaving(null);
    }
  }

  async function shareTurn(turn: Turn) {
    if (!ownsTurn(turn) || sharingRef.current) return;
    sharingRef.current = true;
    const revision = accountRevision();
    const isCurrent = () => ownsTurn(turn) && isVisible.current && revision === accountRevision();
    setSharing(turn.record.id);
    setActionError(null);
    try {
      await shareAssistantAnswer(
        lease,
        {
          bookTitle: book.title,
          question: turn.record.question,
          answer: turn.record.answer,
          createdAt: turn.record.createdAt,
          scope: turn.record.scope,
          status: turn.record.status,
          sources: turn.sources,
          locale: preferences.locale,
        },
        isCurrent,
      );
    } catch {
      if (ownsView()) setActionError({ id: turn.record.id, text: t('aiExportError') });
    } finally {
      sharingRef.current = false;
      if (ownsView()) setSharing(null);
    }
  }

  const starters = starterChips(hasExplicitSelection, zh);
  const canSend =
    Boolean(question.trim()) &&
    Boolean(capabilities?.nativeAI) &&
    historyReady &&
    !selectionError &&
    !busy;

  const scopeSelector = capabilities?.nativeAI ? (
    <View
      style={{
        flexDirection: 'row',
        backgroundColor: colors.background,
        borderRadius: 16,
        padding: 2,
      }}
    >
      {(['chapter', 'read', 'book'] as const).map((item) => {
        const active = scope === item;
        return (
          <Pressable
            key={item}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (!busy) setScope(item);
            }}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 14,
              backgroundColor: active ? colors.surface : 'transparent',
            }}
          >
            <Text
              style={{
                fontSize: 11.5,
                color: active ? colors.ink : colors.muted,
                fontWeight: active ? '600' : '400',
              }}
            >
              {t(scopeKeys[item])}
            </Text>
          </Pressable>
        );
      })}
    </View>
  ) : null;

  const composer = capabilities?.nativeAI ? (
    <View style={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: 10, gap: 8 }}>
      {!question.trim() && !busy && !selectionError && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 8 }}
        >
          {starters.map((chip) => (
            <Pressable
              key={chip.label}
              disabled={!historyReady}
              onPress={() => void send(chip.prompt)}
              style={({ pressed }) => ({
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 15,
                backgroundColor: colors.background,
                opacity: !historyReady ? 0.45 : pressed ? 0.65 : 1,
              })}
            >
              <Text style={{ fontSize: 12.5, color: colors.ink }}>{chip.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
        <TextInput
          accessibilityLabel={t('aiQuestion')}
          value={question}
          onChangeText={setQuestion}
          multiline
          maxLength={3000}
          placeholder={t('aiQuestion')}
          placeholderTextColor={colors.muted}
          style={{
            flex: 1,
            minHeight: 40,
            maxHeight: 110,
            borderRadius: 20,
            backgroundColor: colors.background,
            color: colors.ink,
            paddingHorizontal: 15,
            paddingVertical: 10,
            fontSize: 15,
            lineHeight: 20,
          }}
        />
        {busy ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('aiStop')}
            onPress={() => operation.current?.abort()}
            style={{
              width: 38,
              height: 38,
              borderRadius: 19,
              backgroundColor: colors.soft,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="stop" size={16} color={colors.accent} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('aiSend')}
            disabled={!canSend}
            onPress={() => void send()}
            style={{
              width: 38,
              height: 38,
              borderRadius: 19,
              backgroundColor: canSend ? colors.accent : colors.border,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="arrow-up" size={18} color={canSend ? colors.background : colors.muted} />
          </Pressable>
        )}
      </View>
    </View>
  ) : null;

  return (
    <Sheet
      visible={visible}
      onShow={onShow}
      onDismiss={onDismiss}
      title={t('aiCompanion')}
      close={closeSheet}
      scrollRef={scrollView}
      onScrollBeginDrag={() => {
        userScrolled.current = true;
      }}
      detents={['half', 'full']}
      initialDetent="half"
      backdrop="none"
      headerRight={scopeSelector}
      footer={composer}
    >
      {hasExplicitSelection && !!selected && (
        <View
          style={{
            borderLeftWidth: 2,
            borderColor: colors.accent,
            paddingLeft: 10,
            paddingVertical: 2,
          }}
        >
          <Text numberOfLines={2} style={{ color: colors.muted, fontSize: 13, lineHeight: 20 }}>
            {selected.text.slice(selected.start, selected.end)}
          </Text>
        </View>
      )}
      {!capabilities?.nativeAI && (
        <View style={{ gap: 14, paddingVertical: 8 }}>
          <Text style={{ color: colors.muted, lineHeight: 22 }}>
            {t(account.session ? 'nativeAiUnavailable' : 'nativeAiSetup')}
          </Text>
          {account.session ? (
            <Button busy={connecting} onPress={() => void connect()}>
              {t('retry')}
            </Button>
          ) : (
            <Button
              icon="person-outline"
              onPress={() => {
                closeSheet();
                openAccount();
              }}
            >
              {t('accountConnect')}
            </Button>
          )}
        </View>
      )}
      {!!selectionError && capabilities?.nativeAI && (
        <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 22 }}>
          {t(selectionError)}
        </Text>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 22 }}>
          {error}
        </Text>
      )}
      {((historyLoading && !!identity && !visibleTurns.length) ||
        account.loading ||
        account.busy) && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={{ color: colors.muted, fontSize: 13 }}>{t('aiHistoryLoading')}</Text>
        </View>
      )}
      {historyError && (
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="alert" style={{ color: colors.error }}>
            {t('aiHistoryLoadError')}
          </Text>
          <Button secondary onPress={() => void loadHistory()}>
            {t('retry')}
          </Button>
        </View>
      )}
      {!!cursor && historyLoadedHere && (
        <Pressable
          disabled={historyLoading}
          onPress={() => void loadHistory(true)}
          style={{ alignSelf: 'center', paddingVertical: 6, paddingHorizontal: 14 }}
        >
          <Text style={{ color: colors.accent, fontSize: 13 }}>
            {historyLoading ? t('loading') : t('aiHistoryOlder')}
          </Text>
        </Pressable>
      )}
      {visible &&
        visibleTurns.map((turn) => {
          const record = turn.record;
          const inlineCitations: InlineCitation[] = turn.sources.map((source, idx) => ({
            id: source.id,
            chapter: source.chapter,
            label: `${idx + 1}`,
            onPress: () => void readCitation(source, `${record.id}:${source.id}`),
          }));
          return (
            <View key={record.id} style={{ gap: 10 }}>
              <View
                style={{
                  alignSelf: 'flex-end',
                  maxWidth: '86%',
                  backgroundColor: colors.soft,
                  borderRadius: 16,
                  borderBottomRightRadius: 4,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                }}
              >
                <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 22 }}>
                  {record.question}
                </Text>
              </View>
              <View style={{ gap: 8 }}>
                {record.answer ? (
                  <FormattedAnswer text={record.answer} citations={inlineCitations} />
                ) : turn.pending ? (
                  <ActivityIndicator size="small" color={colors.accent} style={{ alignSelf: 'flex-start' }} />
                ) : null}
                {openingCitation?.startsWith(`${record.id}:`) && (
                  <ActivityIndicator size="small" color={colors.accent} style={{ alignSelf: 'flex-start' }} />
                )}
                {citationError?.startsWith(`${record.id}:`) && (
                  <Text style={{ color: colors.error, fontSize: 12 }}>
                    {t('aiCitationPositionError')}
                  </Text>
                )}
                {!turn.pending && record.status !== 'complete' && (
                  <Text style={{ color: colors.muted, fontSize: 12 }}>
                    {t(record.answer ? 'aiPartial' : 'aiNoAnswer')}
                  </Text>
                )}
                {turn.saveError && (
                  <Pressable onPress={() => void persist(turn)}>
                    <Text style={{ color: colors.error, fontSize: 12 }}>
                      {t('aiHistorySaveError')} · {t('aiHistoryRetrySave')}
                    </Text>
                  </Pressable>
                )}
                {!turn.pending && record.status === 'complete' && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingTop: 2 }}>
                    {!!turn.focus && (
                      <Pressable
                        disabled={record.saved || saving === record.id}
                        onPress={() => void saveThought(turn)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 }}
                      >
                        <Icon
                          name={record.saved ? 'checkmark' : 'bookmark-outline'}
                          size={14}
                          color={record.saved ? colors.muted : colors.accent}
                        />
                        <Text
                          style={{
                            fontSize: 12,
                            color: record.saved ? colors.muted : colors.accent,
                          }}
                        >
                          {t(record.saved ? 'saved' : 'aiSave')}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      disabled={sharing === record.id}
                      onPress={() => void shareTurn(turn)}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 }}
                    >
                      <Icon name="share-outline" size={14} color={colors.muted} />
                      <Text style={{ fontSize: 12, color: colors.muted }}>{t('export')}</Text>
                    </Pressable>
                  </View>
                )}
                {actionError?.id === record.id && (
                  <Text style={{ color: colors.error, fontSize: 12 }}>{actionError.text}</Text>
                )}
              </View>
            </View>
          );
        })}
      {capabilities?.nativeAI && !visibleTurns.length && !historyLoading && (
        <Text style={{ color: colors.muted, fontSize: 12.5, lineHeight: 20 }}>
          {t('aiPrivacy')}
        </Text>
      )}
    </Sheet>
  );
}
