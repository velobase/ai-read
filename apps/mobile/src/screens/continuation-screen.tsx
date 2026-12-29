import { naturalPrompt } from '@/api-client/fiction';
import { onBalanceChange } from '@/api-client/billing-events';
import type {
  ContinuationSource,
  FictionLanguage,
  FictionSave,
  FictionSession,
} from '@/api-client/fiction';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAccount } from '../adapters/account';
import { fictionError, withFictionClient } from '../adapters/fiction';
import { SignInSheet } from '../components/account-card';
import { usePush } from '../components/push-host';
import { Button, Chip, Icon, IconButton } from '../components/ui';
import { useApp } from '../context';
import { FictionReader, OriginalExcerpt } from './fiction-reader';

export type ContinuationRoute = {
  source?: ContinuationSource;
  language?: FictionLanguage;
  target?: { id: string; user: string; request: number };
};
type Props = {
  route: ContinuationRoute;
  close: () => void;
  openBook: (source: NonNullable<FictionSave['source']>) => void;
  onReading: (active: boolean) => void;
};

export function ContinuationScreen(props: Props) {
  const { colors, preferences } = useApp();
  const account = useAccount();
  const [signIn, setSignIn] = useState(false);
  const zh = preferences.locale === 'zh-CN';
  const waiting = account.loading || account.busy;
  useEffect(() => {
    if (!waiting) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      props.close();
      return true;
    });
    return () => listener.remove();
  }, [waiting, props.close]);
  return (
    <>
      {waiting ? (
        <ActivityIndicator color={colors.accent} />
      ) : (
        <Continuations key={account.revision} {...props} signIn={() => setSignIn(true)} />
      )}
      <SignInSheet
        visible={signIn}
        close={() => setSignIn(false)}
        reason={
          zh
            ? '登录后可使用账号续写。游客的续写记录仍保存在游客身份下。'
            : 'Sign in to write under your account. Guest saves stay with your guest identity.'
        }
      />
    </>
  );
}

function Continuations({
  route: { source, target, language },
  close,
  openBook,
  onReading,
  signIn,
}: Props & { signIn: () => void }) {
  const { colors, t, preferences } = useApp();
  const user = useAccount().session?.user.id;
  const push = usePush();
  const insets = useSafeAreaInsets();
  const zh = preferences.locale === 'zh-CN';
  const [saves, setSaves] = useState<FictionSave[]>();
  const [canGenerate, setCanGenerate] = useState(false);
  const [session, setSession] = useState<FictionSession>();
  const [focusChoices, setFocusChoices] = useState(false);
  const [draft, setDraft] = useState('');
  const [outputLanguage, setOutputLanguage] = useState<FictionLanguage>(
    language ?? (zh ? 'zh' : 'en'),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const targetHandled = useRef(false);
  const firstMove = useRef<FictionSession['pending']>(undefined);
  const takeFirstMove = useCallback((id: string) => {
    if (firstMove.current?.sessionId !== id) return;
    const move = firstMove.current;
    firstMove.current = undefined;
    return move;
  }, []);
  const reading = !!session;
  useLayoutEffect(() => {
    onReading(reading);
    return () => onReading(false);
  }, [reading, onReading]);
  useEffect(() => {
    if (reading) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => listener.remove();
  }, [reading, close]);

  const remember = useCallback((value: FictionSession, branch = false) => {
    const { save } = value;
    setSaves((old) => [save, ...(old || []).filter((item) => item.id !== save.id)]);
    setFocusChoices(branch);
    setSession(value);
  }, []);

  useEffect(() => {
    if (session?.save.id) void push.event('story', session.save.id);
  }, [push, session?.save.id]);

  const load = useCallback(
    async (action?: { save: FictionSave } | { direction: string; language: FictionLanguage }) => {
      if (request.current) return;
      const controller = new AbortController();
      const { signal } = controller;
      request.current = controller;
      setBusy(true);
      setError('');
      try {
        if (!action) {
          // Keep the book identifier and excerpt local until the reader confirms.
          const data = await withFictionClient(signal, (client) => client.continuations());
          if (signal.aborted) return;
          const list = source
            ? data.saves.filter((item) => item.source?.bookId === source.bookId)
            : data.saves;
          setSaves(list);
          setCanGenerate(data.canGenerate);
          if (!target?.id || targetHandled.current || target.user !== user) return;
          const save =
            list.find((item) => item.id === target.id) ||
            list.find((item) => item.storyId === target.id);
          if (!save) {
            setError(zh ? '找不到这条续写记录。' : 'This save is unavailable.');
            return;
          }
          action = { save };
        }
        const open = action;
        const next = await withFictionClient(signal, (client) => {
          if ('save' in open) return client.read(open.save.id);
          if (!source) throw new Error('missing_continuation_source');
          return client.start(source, open.language);
        });
        if (signal.aborted) return;
        targetHandled.current = true;
        if ('direction' in open && next.save.number === 0 && !next.pending) {
          // Only this explicit confirmation creates the initial generation request.
          firstMove.current = {
            text: open.direction,
            sessionId: next.save.id,
            headId: next.save.headId,
            actionId: randomUUID(),
          };
          setDraft('');
        }
        remember(next);
      } catch (cause) {
        if (signal.aborted) return;
        console.error('continuation.open', cause);
        setError(fictionError(cause, zh));
      } finally {
        if (request.current === controller) {
          request.current = null;
          setBusy(false);
        }
      }
    },
    [remember, source, target, user, zh],
  );
  useEffect(() => {
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load]);
  useEffect(
    () =>
      onBalanceChange(() => {
        if (!canGenerate) void load();
      }),
    [canGenerate, load],
  );

  if (session) {
    const original = session.save.source;
    return (
      <FictionReader
        key={session.save.id}
        focusChoices={focusChoices}
        takeFirstMove={takeFirstMove}
        session={session}
        saves={(saves || []).filter((save) => save.storyId === session.save.storyId)}
        canGenerate={canGenerate}
        signIn={signIn}
        commit={remember}
        back={() => {
          firstMove.current = undefined;
          setSession(undefined);
        }}
        original={original ? () => openBook(original) : undefined}
      />
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top}
    >
      <View style={s.bar}>
        <IconButton icon="chevron-back" label={t('back')} onPress={close} />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[s.heading, { color: colors.ink }]}
        >
          {t(source ? 'continueWriting' : 'continuationHistory')}
        </Text>
        <IconButton
          icon="refresh-outline"
          label={zh ? '刷新记录' : 'Refresh saves'}
          disabled={busy}
          onPress={() => void load()}
        />
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}
      >
        {source && (
          <>
            <View style={{ gap: 6 }}>
              <Text style={[s.title, { color: colors.ink }]}>{source.bookTitle}</Text>
              <Text style={[s.caption, { color: colors.muted }]}>{source.chapterTitle}</Text>
            </View>
            <OriginalExcerpt
              text={source.excerpt}
              label={zh ? '从这段原文后续写' : 'Continue after this paragraph'}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={[s.caption, { color: colors.muted, flex: 1 }]}>
                {zh ? '续写语言' : 'Write in'}
              </Text>
              {(['zh', 'en'] as const).map((item) => (
                <Chip
                  key={item}
                  disabled={busy}
                  active={item === outputLanguage}
                  onPress={() => setOutputLanguage(item)}
                >
                  {item === 'zh' ? '中文' : 'English'}
                </Chip>
              ))}
            </View>
            <TextInput
              style={[
                s.input,
                { borderColor: colors.border, backgroundColor: colors.surface, color: colors.ink },
              ]}
              placeholder={
                zh ? '可选，写下你希望的走向…' : 'Optional direction for the next passage…'
              }
              accessibilityLabel={zh ? '续写方向' : 'Writing direction'}
              placeholderTextColor={colors.muted}
              value={draft}
              onChangeText={setDraft}
              editable={!busy}
              multiline
            />
            <Text style={[s.caption, { color: colors.muted }]}>
              {zh
                ? '确认续写后，将把书名、章节信息、本章开头至当前段的原文和你的要求发送至服务器，由 AI 服务商生成后文。续写会自动单独保存，原书不变。创建存档和每次生成可能消耗积分。'
                : 'Once you confirm, the server receives the book and chapter details, the chapter text through this paragraph and your direction for AI generation. Continuations save separately and leave the book unchanged. Creating a save and each generation may cost credits.'}
            </Text>
            {canGenerate ? (
              <Button
                icon="sparkles-outline"
                busy={busy}
                onPress={() => {
                  Keyboard.dismiss();
                  void load({
                    direction: draft.trim() || naturalPrompt(outputLanguage),
                    language: outputLanguage,
                  });
                }}
              >
                {draft.trim()
                  ? zh
                    ? '按我的方向续写'
                    : 'Follow my direction'
                  : zh
                    ? '自然续写'
                    : 'Continue naturally'}
              </Button>
            ) : (
              saves &&
              (user ? (
                <Text style={[s.caption, { color: colors.muted }]}>
                  {zh
                    ? 'AI 续写暂不可用，仍可阅读存档。'
                    : 'AI writing is unavailable. You can still read your saves.'}
                </Text>
              ) : (
                <Button onPress={signIn}>{zh ? '登录后续写' : 'Sign in to continue'}</Button>
              ))
            )}
          </>
        )}
        {!!error && (
          <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 22 }}>
            {error}
          </Text>
        )}
        {!saves && busy && <ActivityIndicator color={colors.accent} />}
        {!!saves?.length && source && (
          <Text style={[s.title, { color: colors.ink, marginTop: 12 }]}>
            {zh ? '本书的续写记录' : 'Saved for this book'}
          </Text>
        )}
        {!source && saves?.length === 0 && !error && (
          <Text style={[s.caption, { color: colors.muted, textAlign: 'center', paddingTop: 44 }]}>
            {zh
              ? '还没有续写记录。打开一本书，在阅读工具栏点「AI 续写」。'
              : 'No saves yet. Open a book and tap “Continue with AI” in the reading toolbar.'}
          </Text>
        )}
        {saves?.map((save) => (
          <Pressable
            key={save.id}
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void load({ save })}
            style={({ pressed }) => [
              s.save,
              { borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[s.title, { color: colors.ink }]} numberOfLines={1}>
                {source ? save.source?.chapterTitle || save.title : save.title}
              </Text>
              <Text style={[s.caption, { color: colors.accent }]} numberOfLines={1}>
                {save.name} · {new Date(save.updatedAt).toLocaleDateString(preferences.locale)}
              </Text>
              <Text style={[s.caption, { color: colors.muted }]} numberOfLines={2}>
                {save.preview}
              </Text>
            </View>
            <Icon name="chevron-forward" color={colors.muted} size={18} />
          </Pressable>
        ))}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  bar: { minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 },
  heading: { flex: 1, textAlign: 'center', fontWeight: '600', fontSize: 17 },
  content: { maxWidth: 720, width: '100%', alignSelf: 'center', padding: 22, gap: 16 },
  title: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  caption: { fontSize: 14, lineHeight: 21 },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 14,
    fontSize: 16,
    minHeight: 82,
    maxHeight: 180,
    textAlignVertical: 'top',
  },
  save: {
    flexDirection: 'row',
    gap: 14,
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 16,
  },
});
