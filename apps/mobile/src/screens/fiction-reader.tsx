import { continuationDirection, naturalPrompt, type FictionStory } from '@/api-client/fiction';
import { memo, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { randomUUID } from 'expo-crypto';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type {
  FictionClient,
  FictionMove,
  FictionSave,
  FictionSession,
  FictionTurn,
} from '@/api-client';
import { chineseSerifFont, serifFont, useApp } from '../context';
import { fictionError, withFictionClient } from '../adapters/fiction';
import { useAccount } from '../adapters/account';
import { Button, Icon, IconButton } from '../components/ui';
import { FictionMenu, type FictionPanel } from '../components/fiction-menu';
import { useFictionPosition } from '../components/fiction-position';

type ReaderProps = {
  session: FictionSession;
  saves: FictionSave[];
  signIn: () => void;
  canGenerate: boolean;
  commit: (session: FictionSession, branch: boolean) => void;
  focusChoices: boolean;
  back: () => void;
} & (
  | { story: FictionStory; active: boolean; original?: never; takeFirstMove?: never }
  | {
      story?: never;
      active?: never;
      original?: () => void;
      takeFirstMove: (id: string) => FictionSession['pending'];
    }
);

const Passage = memo(function Passage({ text }: { text: string }) {
  const { preferences: p, colors } = useApp();
  const zh = p.locale === 'zh-CN';
  const style = {
    color: colors.ink,
    fontFamily: p.serif ? (zh ? chineseSerifFont : serifFont) : undefined,
    fontSize: p.fontSize,
    lineHeight: Math.round(p.fontSize * p.lineHeight),
    letterSpacing: zh ? 0.4 : 0,
  };
  return (
    <View style={{ gap: Math.round(p.fontSize * 0.75) }}>
      {text
        .trim()
        .split(/\n\s*\n/)
        .map((paragraph, index) => (
          <Text key={index} selectable style={style}>
            {paragraph}
          </Text>
        ))}
    </View>
  );
});

// Show the point where writing begins, with the complete source available on demand.
export const OriginalExcerpt = memo(function OriginalExcerpt({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  const { colors, preferences } = useApp();
  const zh = preferences.locale === 'zh-CN';
  const [expanded, setExpanded] = useState(false);
  const boundary = text.lastIndexOf('\n\n');
  return (
    <View style={[s.excerpt, { borderLeftColor: colors.accent, backgroundColor: colors.soft }]}>
      <Text style={{ fontSize: 14, lineHeight: 21, color: colors.accent }}>{label}</Text>
      <Passage text={expanded || boundary < 0 ? text : text.slice(boundary + 2)} />
      {boundary >= 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={[s.row, { minHeight: 40, gap: 6 }]}
        >
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.accent} size={16} />
          <Text style={{ fontSize: 14, color: colors.accent }}>
            {expanded
              ? zh
                ? '收起原文'
                : 'Collapse excerpt'
              : zh
                ? '查看本章前文'
                : 'Show full excerpt'}
          </Text>
        </Pressable>
      )}
    </View>
  );
});

function ActionLabel({ text, decision = false }: { text: string; decision?: boolean }) {
  const { colors, preferences } = useApp();
  // iOS 的单字尾行可能被裁掉。只在排版时用 Word Joiner 让末尾两个汉字一起换行。
  const label =
    Platform.OS === 'ios'
      ? text.replace(/([\u3400-\u9fff])([\u3400-\u9fff])$/, '$1\u2060$2')
      : text;
  return (
    <View style={s.actionLabel}>
      <Text
        accessibilityLabel={text}
        lineBreakStrategyIOS={label === text ? 'push-out' : undefined}
        style={[
          decision ? s.decisionText : s.choiceText,
          { color: colors.accent, letterSpacing: preferences.locale === 'zh-CN' ? 0.4 : 0 },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

function Decision({
  text,
  interactive,
  revisit,
}: {
  text: string;
  interactive: boolean;
  revisit?: () => void;
}) {
  const { colors, preferences } = useApp();
  const zh = preferences.locale === 'zh-CN';
  return (
    <View style={[s.decision, { borderTopColor: colors.border }]}>
      <Icon name="git-branch-outline" size={17} color={colors.accent} />
      <ActionLabel
        text={
          interactive
            ? text
            : (continuationDirection(text) ?? (zh ? '自然续写' : 'Natural continuation'))
        }
        decision
      />
      {revisit && (
        <Pressable
          onPress={revisit}
          accessibilityRole="button"
          accessibilityHint={
            zh ? '另开分支，保留原来的选择' : 'Keep this choice and start a new branch'
          }
          style={({ pressed }) => [s.revisit, { opacity: pressed ? 0.5 : 1 }]}
        >
          <Icon name="return-up-back-outline" size={16} color={colors.muted} />
          <Text style={{ color: colors.muted, fontSize: 13 }}>
            {interactive ? (zh ? '改选' : 'Revisit') : zh ? '新分支' : 'Branch'}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

type Pending = { move: FictionMove; action: string };
export function FictionReader({
  session,
  story,
  active = true,
  takeFirstMove,
  focusChoices,
  original,
  saves,
  signIn,
  canGenerate,
  commit,
  back,
}: ReaderProps) {
  const { colors, preferences, notify } = useApp();
  const user = useAccount().session?.user;
  const zh = preferences.locale === 'zh-CN';
  const { save, turns } = session;
  const head = turns[turns.length - 1];
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [stream, setStream] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [panel, setPanel] = useState<FictionPanel | null>(null);
  const [menuError, setMenuError] = useState('');
  const [viewport, setViewport] = useState(0);
  const request = useRef<AbortController | null>(null);
  const position = useFictionPosition(save, focusChoices);
  const sending = !!pending && busy && !error;
  const canAct = canGenerate && !busy && !conflict;
  const canSubmit = canAct && (!story || !!draft.trim());
  const title = story?.title || save.title;
  const name = zh ? '分支与存档' : 'Branches and saves';
  const keyboard = useRef(false);
  useEffect(() => {
    const open = Keyboard.addListener('keyboardDidShow', () => {
      if (keyboard.current) position.scroll.current?.scrollToEnd({ animated: true });
    });
    return () => {
      open.remove();
      request.current?.abort();
      request.current = null;
    };
  }, [position.scroll]);

  useEffect(() => {
    if (!active) return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (panel) setPanel(null);
      else back();
      return true;
    });
    return () => handler.remove();
  }, [active, back, panel]);

  function show(next: FictionPanel | null) {
    Keyboard.dismiss();
    setMenuError('');
    setPanel(next);
  }

  async function run(
    action: (client: FictionClient) => Promise<FictionSession>,
    submission?: Pending,
  ) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMenuError('');
    Keyboard.dismiss();
    if (submission) {
      setPending(submission);
      setError('');
      setStream('');
      position.begin();
    }
    try {
      const next = await withFictionClient(controller.signal, action);
      if (controller.signal.aborted) return;
      if (submission || next.save.headId !== save.headId || next.save.id !== save.id) {
        setDraft('');
        setPending(null);
        setStream('');
        setError('');
        setConflict(false);
      }
      setPanel(null);
      if (next.save.id !== save.id) {
        position.persist();
        notify(zh ? '已切换到「' + next.save.name + '」' : 'Now reading ' + next.save.name);
      }
      commit(next, panel?.kind === 'fork');
    } catch (cause) {
      if (controller.signal.aborted) return;
      console.error('fiction.reader', cause);
      const message = fictionError(cause, zh);
      if (submission || !panel) {
        setStream('');
        if (
          submission &&
          cause instanceof Error &&
          'code' in cause &&
          cause.code === 'turn_failed'
        ) {
          setPending({ ...submission, move: { ...submission.move, actionId: randomUUID() } });
        }
        setError(message);
        setConflict(cause instanceof Error && 'code' in cause && cause.code === 'story_changed');
      } else setMenuError(message);
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  function submit(attempt: Pending) {
    if (!canAct) return;
    void run((client) => client.advance(attempt.move, setStream), attempt);
  }
  useEffect(() => {
    if (!canGenerate) return;
    // Only consume an explicit start once, after mount. A server-side pending
    // turn reconnects with its existing action ID instead of creating a new one.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const move = session.pending ?? takeFirstMove?.(save.id);
      if (move) submit({ move, action: move.text });
    });
    return () => {
      cancelled = true;
    };
  }, [save.id, session.pending, takeFirstMove, canGenerate]);

  function choose(choice?: number) {
    const action =
      choice === undefined
        ? draft.trim() || (!story && naturalPrompt(save.language))
        : head.choices[choice];
    if (!action) return;
    const command = choice === undefined ? { text: action } : { choice };
    const retry =
      pending &&
      pending.move.headId === save.headId &&
      pending.action === action &&
      pending.move.choice === choice;
    submit(
      retry
        ? pending
        : {
            action,
            move: { sessionId: save.id, headId: save.headId, actionId: randomUUID(), ...command },
          },
    );
  }
  function restart() {
    if (story) void run((client) => client.startStory(story.id, save.language));
    else show({ kind: 'fork', turn: turns[0] });
  }
  function read(id: string) {
    void run((client) => client.read(id));
  }
  const sendLabel = story
    ? zh
      ? '发送'
      : 'Send'
    : draft.trim()
      ? zh
        ? '按此续写'
        : 'Write'
      : zh
        ? '继续'
        : 'Continue';

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top}
      style={{ flex: 1 }}
    >
      <View style={s.bar}>
        <IconButton
          icon="chevron-back"
          label={
            story
              ? zh
                ? '返回故事列表'
                : 'Back to stories'
              : zh
                ? '返回续写记录'
                : 'Back to saves'
          }
          onPress={back}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title + ' · ' + save.name}
          disabled={sending}
          onPress={() => show({ kind: 'saves' })}
          style={{ flex: 1, gap: 2 }}
        >
          <Text numberOfLines={1} style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
            {title}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: 12, color: colors.muted }}>
            {!story && (zh ? 'AI 续写 · ' : 'AI continuation · ')}
            {save.name}
          </Text>
        </Pressable>
        {original && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={zh ? '返回原书' : 'Return to book'}
            onPress={original}
            style={({ pressed }) => [
              s.revisit,
              { paddingHorizontal: 6, opacity: pressed ? 0.5 : 1 },
            ]}
          >
            <Icon name="book-outline" color={colors.accent} size={17} />
            <Text style={{ fontSize: 14, color: colors.accent }}>{zh ? '原书' : 'Book'}</Text>
          </Pressable>
        )}
        <IconButton
          icon="text-outline"
          label={zh ? '阅读设置' : 'Reading settings'}
          onPress={() => show({ kind: 'appearance' })}
        />
        <IconButton
          icon="bookmarks-outline"
          label={name}
          disabled={sending}
          onPress={() => show({ kind: 'saves' })}
        />
      </View>
      <ScrollView
        ref={position.scroll}
        style={{ flex: 1 }}
        onLayout={(e) => setViewport(e.nativeEvent.layout.height)}
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        scrollEventThrottle={64}
        onScroll={(event) => {
          position.y.current = Math.max(0, event.nativeEvent.contentOffset.y);
        }}
        onScrollEndDrag={position.persist}
        onMomentumScrollEnd={position.persist}
      >
        {turns.map((turn, i) => (
          <View key={turn.id} onLayout={(e) => position.layout(turn.id, e.nativeEvent.layout.y)}>
            {i === 0 && story?.cover && (
              <Image
                source={{ uri: story.cover }}
                style={[s.cover, { backgroundColor: colors.soft }]}
                resizeMode="cover"
              />
            )}
            {i > 0 && (
              <Decision
                interactive={!!story}
                text={turn.action || ''}
                revisit={() => {
                  if (!busy) show({ kind: 'fork', turn: turns[i - 1] });
                }}
              />
            )}
            {i === 0 && save.source ? (
              <OriginalExcerpt
                text={turn.content}
                label={(zh ? '原文 · ' : 'Original · ') + save.source.chapterTitle}
              />
            ) : (
              <Passage text={turn.content} />
            )}
          </View>
        ))}
        {sending && pending ? (
          <View
            key={pending.move.actionId}
            style={{ minHeight: viewport * 0.58 }}
            onLayout={(e) => position.layout('pending', e.nativeEvent.layout.y)}
          >
            <Decision interactive={!!story} text={pending.action} />
            {!!stream && <Passage text={stream} />}
            <View style={[s.row, { gap: 9, paddingTop: 16 }]}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={{ color: colors.muted, fontSize: 14 }}>
                {story
                  ? zh
                    ? '故事继续…'
                    : 'Continuing the story…'
                  : stream
                    ? zh
                      ? '正在续写…'
                      : 'Writing…'
                    : zh
                      ? '正在准备续写…'
                      : 'Preparing to write…'}
              </Text>
            </View>
          </View>
        ) : (
          <View
            style={{ gap: 11, marginTop: 23 }}
            onLayout={(e) => position.layout('choices', e.nativeEvent.layout.y)}
          >
            {!!error && (
              <View style={{ gap: 10, marginBottom: 8 }}>
                <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 22 }}>
                  {error}
                </Text>
                <Button
                  secondary
                  disabled={busy}
                  onPress={() => (conflict || !pending ? read(save.id) : submit(pending))}
                >
                  {conflict || !pending
                    ? zh
                      ? '刷新进度'
                      : 'Reload save'
                    : story
                      ? zh
                        ? '重试上次选择'
                        : 'Retry your choice'
                      : zh
                        ? '重试续写'
                        : 'Retry continuation'}
                </Button>
              </View>
            )}
            {save.ended ? (
              <View style={{ gap: 18 }}>
                <Text
                  style={{
                    color: colors.accent,
                    textAlign: 'center',
                    fontSize: 19,
                    fontWeight: '600',
                  }}
                >
                  {head.ending || (zh ? (story ? '故事完' : '全文完') : 'The end')}
                </Text>
                {turns.length > 1 && (
                  <Button
                    disabled={busy}
                    onPress={() => show({ kind: 'fork', turn: turns[turns.length - 2] })}
                  >
                    {story
                      ? zh
                        ? '换一个选择'
                        : 'Try a different choice'
                      : zh
                        ? '换个方向续写'
                        : 'Try a different direction'}
                  </Button>
                )}
                <Button secondary disabled={busy} onPress={restart}>
                  {story
                    ? zh
                      ? '从头开始'
                      : 'Start again'
                    : zh
                      ? '从开头另建分支'
                      : 'Branch from the beginning'}
                </Button>
              </View>
            ) : (
              <>
                {!!head.choices.length && (
                  <Text
                    style={{
                      color: colors.muted,
                      marginBottom: 2,
                      fontSize: 13,
                      fontWeight: '500',
                    }}
                  >
                    {story
                      ? zh
                        ? '接下来，你会怎么做？'
                        : 'What do you do next?'
                      : zh
                        ? '也可以选择一个续写方向'
                        : 'Or choose a direction'}
                  </Text>
                )}
                {head.choices.map((text, index) => (
                  <Pressable
                    key={index}
                    disabled={!canAct}
                    ph-label={story ? 'fiction_choice' : 'continuation_direction'}
                    onPress={() => choose(index)}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      s.choice,
                      {
                        backgroundColor: pressed ? colors.soft : colors.surface,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <ActionLabel text={text} />
                    <Icon name="arrow-forward" size={17} color={colors.accent} />
                  </Pressable>
                ))}
              </>
            )}
          </View>
        )}
      </ScrollView>
      <View style={{ paddingBottom: Math.max(8, insets.bottom), paddingHorizontal: 18 }}>
        {!save.ended &&
          (canGenerate ? (
            <View style={[s.composer, { backgroundColor: colors.soft }]}>
              <TextInput
                key={sending ? 'waiting' : 'composer'}
                multiline
                editable={!busy && !conflict}
                value={sending ? '' : draft}
                onChangeText={setDraft}
                onFocus={() => {
                  keyboard.current = true;
                }}
                onBlur={() => {
                  keyboard.current = false;
                }}
                placeholder={
                  story
                    ? zh
                      ? '写下你想做的事…'
                      : 'Choose your own action…'
                    : zh
                      ? '给个方向，或直接继续…'
                      : 'Optional direction…'
                }
                accessibilityLabel={
                  story ? (zh ? '自由行动' : 'Your action') : zh ? '续写方向' : 'Writing direction'
                }
                placeholderTextColor={colors.muted}
                style={[s.input, { color: colors.ink }]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={sendLabel}
                disabled={!canSubmit}
                style={
                  story
                    ? s.sendAction
                    : [s.send, { backgroundColor: canSubmit ? colors.accent : colors.muted }]
                }
                ph-label={story ? 'fiction_continue' : 'continuation_write'}
                onPress={() => choose()}
              >
                {story ? (
                  <Icon
                    name="arrow-up-circle"
                    size={36}
                    color={canSubmit ? colors.accent : colors.muted}
                  />
                ) : (
                  <Text style={{ color: colors.background, fontWeight: '600', fontSize: 15 }}>
                    {sendLabel}
                  </Text>
                )}
              </Pressable>
            </View>
          ) : user ? (
            <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 22 }}>
              {story
                ? zh
                  ? '故事生成暂不可用，仍可阅读存档。'
                  : 'Story generation is unavailable. You can still read your saves.'
                : zh
                  ? 'AI 续写暂不可用，仍可阅读存档。'
                  : 'AI writing is unavailable. You can still read your saves.'}
            </Text>
          ) : (
            <Button onPress={signIn}>
              {zh ? (story ? '登录后继续故事' : '登录后续写') : 'Sign in to continue'}
            </Button>
          ))}
      </View>
      <FictionMenu
        panel={active ? panel : null}
        setPanel={show}
        busy={busy}
        current={save}
        head={head}
        saves={saves}
        error={menuError}
        open={read}
        restart={restart}
        rename={(name) =>
          void run(async (client) => {
            const renamed = await client.rename(save.id, name);
            return renamed.headId === save.headId
              ? { ...session, save: renamed }
              : client.read(save.id);
          })
        }
        fork={(turn, name) => void run((client) => client.fork(save.id, turn.id, name))}
      />
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 6, gap: 3 },
  content: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    paddingHorizontal: 23,
    paddingBottom: 26,
  },
  excerpt: { borderLeftWidth: 3, paddingVertical: 12, paddingHorizontal: 16, gap: 8 },
  cover: { width: '100%', aspectRatio: 2.55, borderRadius: 12, marginTop: 8, marginBottom: 24 },
  decision: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 13,
    marginVertical: 14,
    minHeight: 71,
  },
  revisit: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 4 },
  actionLabel: { flex: 1, minWidth: 0, paddingEnd: Platform.OS === 'ios' ? 8 : 0 },
  choiceText: { fontSize: 16, lineHeight: 24 },
  decisionText: { fontSize: 15, lineHeight: 23, fontWeight: '500' },
  choice: {
    flexDirection: 'row',
    minHeight: 52,
    alignItems: 'center',
    gap: 12,
    borderRadius: 13,
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    borderRadius: 22,
    paddingRight: 3,
    marginTop: 6,
  },
  input: { fontSize: 16, lineHeight: 22, flex: 1, paddingVertical: 12, maxHeight: 122 },
  sendAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  send: {
    minHeight: 44,
    borderRadius: 22,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
