import { onBalanceChange } from '@/api-client/billing-events';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import Storage from 'expo-sqlite/kv-store';
import type { FictionCatalog, FictionSave, FictionSession, FictionStory } from '@/api-client';
import { useAccount } from '../adapters/account';
import { fictionError, withFictionClient } from '../adapters/fiction';
import { useApp } from '../context';
import { FictionShelf } from '../components/fiction-shelf';
import { FictionReader } from './fiction-reader';

type Props = {
  active: boolean;
  onReading: (reading: boolean) => void;
};

export function FictionScreen(props: Props) {
  const { preferences, colors } = useApp();
  const account = useAccount();
  if (account.loading || account.busy) return <ActivityIndicator color={colors.accent} />;
  const owner = (account.session?.user.id ?? 'guest') + ':' + preferences.locale;
  return <FictionLibrary key={owner + ':' + account.revision} {...props} owner={owner} />;
}

function FictionLibrary({ onReading, owner, active }: Props & { owner: string }) {
  const { colors, preferences } = useApp();
  const language = preferences.locale === 'zh-CN' ? 'zh' : 'en';
  const [catalog, setCatalog] = useState<FictionCatalog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [session, setSession] = useState<FictionSession>();
  const [focusChoices, setFocusChoices] = useState(false);
  const request = useRef<AbortController | null>(null);
  const selectedKey = 'fiction-last:' + owner;
  const reading = !!session;
  useLayoutEffect(() => {
    onReading(reading);
    return () => onReading(false);
  }, [reading, onReading]);

  const load = useCallback(
    async (story?: FictionStory, save?: FictionSave) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setBusy(true);
      setError('');
      try {
        if (story) {
          const response = await withFictionClient(controller.signal, (client) =>
            save ? client.read(save.id) : client.start(story.id, language),
          );
          if (!controller.signal.aborted) remember(response);
        } else {
          const result = await withFictionClient(controller.signal, (client) =>
            client.catalog(language),
          );
          if (controller.signal.aborted) return;
          let selected: string | null = null;
          try {
            selected = Storage.getItemSync(selectedKey);
          } catch (cause) {
            console.error('fiction.last-session.read', cause);
          }
          const saves = result.saves.filter((item) => item.language === language);
          saves.sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
          setCatalog({ ...result, saves });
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
    [language, selectedKey],
  );
  function remember(value: FictionSession, branch = false) {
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
      Storage.setItemSync(selectedKey, save.id);
    } catch (cause) {
      console.error('fiction.last-session', cause);
    }
  }
  useEffect(() => {
    if (active && !reading) void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [active, load, reading]);

  useEffect(() => onBalanceChange(() => {
    if (active && !catalog?.canGenerate) void load();
  }), [active, catalog?.canGenerate, load]);

  const story = catalog?.stories.find((item) => item.id === session?.save.storyId);
  if (session && catalog && story) {
    return (
      <FictionReader
        key={session.save.id}
        focusChoices={focusChoices}
        active={active}
        story={story}
        session={session}
        saves={catalog.saves.filter((save) => save.storyId === story.id)}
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
      catalog={catalog ?? { stories: [], saves: [], canGenerate: false }}
      error={error}
      busy={busy}
      reload={() => void load()}
      open={(item, save) => void load(item, save)}
    />
  );
}
