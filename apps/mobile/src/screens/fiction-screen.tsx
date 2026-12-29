import { onBalanceChange } from '@/api-client/billing-events';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import Storage from 'expo-sqlite/kv-store';
import type {
  FictionCatalog,
  FictionSave,
  FictionSession,
  FictionStory,
} from '@/api-client/fiction';
import { useAccount } from '../adapters/account';
import { fictionError, withFictionClient } from '../adapters/fiction';
import { useApp } from '../context';
import { FictionShelf } from '../components/fiction-shelf';
import { FictionReader } from './fiction-reader';
import { usePush } from '../components/push-host';

type Props = {
  active: boolean;
  onReading: (reading: boolean) => void;
  target?: { id: string; user: string };
  onTargetHandled: () => void;
};

export function FictionScreen(props: Props) {
  const { preferences, colors } = useApp();
  const account = useAccount();
  if (account.loading || account.busy) return <ActivityIndicator color={colors.accent} />;
  return <FictionLibrary key={preferences.locale + ':' + account.revision} {...props} />;
}

function lastSaveKey(user: string | undefined, language: FictionSave['language']) {
  return 'fiction-last:' + (user ?? 'guest') + ':' + (language === 'zh' ? 'zh-CN' : 'en');
}

function FictionLibrary({ onReading, active, target, onTargetHandled }: Props) {
  const { colors, preferences, notify, openAccount } = useApp();
  const user = useAccount().session?.user.id;
  const push = usePush();
  const language = preferences.locale === 'zh-CN' ? 'zh' : 'en';
  const [catalog, setCatalog] = useState<FictionCatalog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [session, setSession] = useState<FictionSession>();
  const [story, setStory] = useState<FictionStory>();
  const [focusChoices, setFocusChoices] = useState(false);
  const request = useRef<AbortController | null>(null);
  const reading = !!session;
  useLayoutEffect(() => {
    onReading(reading);
    return () => onReading(false);
  }, [reading, onReading]);
  useEffect(() => {
    if (active && session?.save.id) void push.event('story', session.save.id);
  }, [active, push, session?.save.id]);

  const remember = useCallback(
    (value: FictionSession, branch = false) => {
      const { save } = value;
      setCatalog(
        (old) =>
          old && {
            ...old,
            saves: [save, ...old.saves.filter((item) => item.id !== save.id)],
          },
      );
      setFocusChoices(branch);
      setSession(value);
      try {
        Storage.setItemSync(lastSaveKey(user, save.language), save.id);
      } catch (cause) {
        console.error('fiction.last-session', cause);
      }
    },
    [user],
  );

  const load = useCallback(
    async (requested?: FictionStory, save?: FictionSave) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setBusy(true);
      setError('');
      try {
        if (requested || save) {
          // A reminder can point to a branch written in the other language.
          // Open that edition without changing the app language or the shelf.
          const entry =
            save && save.language !== language
              ? (
                  await withFictionClient(controller.signal, (client) =>
                    client.catalog(save.language),
                  )
                ).stories.find((item) => item.id === save.storyId)
              : requested;
          if (controller.signal.aborted) return;
          if (!entry) {
            setError(language === 'zh' ? '找不到这部作品。' : 'This story is unavailable.');
            return;
          }
          const response = await withFictionClient(controller.signal, (client) =>
            save ? client.read(save.id) : client.startStory(entry.id, language),
          );
          if (!controller.signal.aborted) {
            setStory(entry);
            remember(response);
          }
        } else {
          const result = await withFictionClient(controller.signal, (client) =>
            client.catalog(language),
          );
          if (controller.signal.aborted) return;
          let selected: string | null = null;
          try {
            selected = Storage.getItemSync(lastSaveKey(user, language));
          } catch (cause) {
            console.error('fiction.last-session.read', cause);
          }
          result.saves.sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
          setCatalog(result);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        console.error('fiction.library', cause);
        setError(fictionError(cause, language === 'zh'));
      } finally {
        if (controller === request.current) {
          request.current = null;
          setBusy(false);
        }
      }
    },
    [language, remember, user],
  );
  useEffect(() => {
    if (active && !reading) void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [active, load, reading]);

  useEffect(
    () =>
      onBalanceChange(() => {
        if (active && !catalog?.canGenerate) void load();
      }),
    [active, catalog?.canGenerate, load],
  );

  useEffect(() => {
    if (!active || !target?.id || !catalog || busy || request.current) return;
    onTargetHandled();
    if (target.user !== user) return;
    const save =
      catalog.saves.find((item) => item.id === target.id) ||
      catalog.saves.find((item) => item.storyId === target.id && item.language === language) ||
      catalog.saves.find((item) => item.storyId === target.id);
    const requested = catalog.stories.find((item) => item.id === (save?.storyId || target.id));
    if (requested || save) void load(requested, save);
    else
      notify(
        language === 'zh'
          ? '当前语言下找不到这部作品或存档。'
          : 'Story or save unavailable in this language.',
      );
  }, [active, busy, catalog, language, load, notify, onTargetHandled, target, user]);
  if (session && catalog && story) {
    return (
      <FictionReader
        key={session.save.id}
        focusChoices={focusChoices}
        active={active}
        story={story}
        signIn={openAccount}
        session={session}
        saves={catalog.saves.filter(
          (save) => save.storyId === story.id && save.language === session.save.language,
        )}
        canGenerate={catalog.canGenerate}
        commit={remember}
        back={() => setSession(undefined)}
      />
    );
  }
  if (!catalog && !error) {
    return (
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }
  return (
    <FictionShelf
      catalog={
        catalog
          ? { ...catalog, saves: catalog.saves.filter((save) => save.language === language) }
          : { stories: [], saves: [], canGenerate: false }
      }
      error={error}
      busy={busy}
      reload={() => void load()}
      open={(item, save) => void load(item, save)}
    />
  );
}
