import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { fetch as nativeFetch } from 'expo/fetch';
import type { Book } from '@bypage/reading-core';
import {
  downloadStoreBook,
  type StoreBook,
  type StoreCatalog,
} from '../../../../packages/reading-core/src/storefront';
import { apiOrigin } from '../adapters/server-origin';
import { useApp } from '../context';
import { useLibrary } from '../library-context';
import { Cover } from './book-card';
import { Button, Chip, SearchBar, Sheet, styles } from './ui';

export function Storefront({
  downloaded,
  open,
  savedIds,
  refreshKey = 0,
  onLoaded,
}: {
  downloaded: (book: Book) => Promise<void>;
  open: (id: string) => void;
  savedIds: string[];
  refreshKey?: number;
  onLoaded?: () => void;
}) {
  const { colors, preferences } = useApp(),
    zh = preferences.locale === 'zh-CN';
  const library = useLibrary();
  const { width, fontScale } = useWindowDimensions();
  const columns = width < 350 || fontScale > 1.3 ? 2 : width > 700 ? 4 : 3;
  const coverWidth = (Math.min(width, 900) - 44 - (columns - 1) * 18) / columns;
  const [data, setData] = useState<StoreCatalog | null>(null),
    [error, setError] = useState(''),
    [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<StoreBook | null>(null),
    [query, setQuery] = useState(''),
    [category, setCategory] = useState(''),
    [collection, setCollection] = useState('');
  const [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(0),
    [downloadError, setDownloadError] = useState('');
  const download = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void nativeFetch(`${apiOrigin}/api/catalog`, {
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
        const value = await response.json();
        if (!controller.signal.aborted) setData(value);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.error('catalog.load', error);
          setError(
            zh
              ? '暂时无法连接书城，已下载的书仍可离线阅读。'
              : 'Unable to connect. Downloaded books are still available offline.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) onLoaded?.();
      });
    return () => controller.abort();
  }, [attempt, refreshKey, zh]);
  useEffect(() => () => download.current?.abort(), [library]);
  async function getBook(entry: StoreBook) {
    if (busy || !library.isCurrent()) return;
    if (savedIds.includes(entry.editionId)) {
      setSelected(null);
      open(entry.editionId);
      return;
    }
    const controller = new AbortController();
    download.current = controller;
    const abort = () => controller.abort();
    library.signal.addEventListener('abort', abort, { once: true });
    setBusy(true);
    setProgress(0);
    setDownloadError('');
    try {
      const response = await nativeFetch(
        `${apiOrigin}/api/catalog/${entry.slug}/download?edition=${entry.editionId}`,
        { signal: controller.signal, credentials: 'omit', redirect: 'error' },
      );
      const book = await downloadStoreBook(entry, response as unknown as Response, setProgress);
      if (!controller.signal.aborted && library.isCurrent()) {
        await downloaded(book);
        setSelected(null);
      }
    } catch (error) {
      console.error('catalog.download', { slug: entry.slug }, error);
      if (!controller.signal.aborted && library.isCurrent())
        setDownloadError(
          zh
            ? '下载未完成，请重试。若书目已更新，请刷新书城。'
            : 'Download failed. Retry, or refresh the bookstore if the edition changed.',
        );
    } finally {
      library.signal.removeEventListener('abort', abort);
      if (download.current === controller) {
        download.current = null;
        setBusy(false);
      }
    }
  }
  const collectionEntry = data?.collections.find((c) => c.id === collection);
  const categories = [...new Set(data?.books.map((book) => book.category))];
  const books = (
    data?.books.filter(
      (b) =>
        (!category || b.category === category) &&
        (!collection || b.collectionIds.includes(collection)) &&
        `${b.title} ${b.author}`.toLowerCase().includes(query.trim().toLowerCase()),
    ) || []
  ).sort((a, b) =>
    collectionEntry
      ? collectionEntry.items.findIndex((i) => i.bookId === a.id) -
        collectionEntry.items.findIndex((i) => i.bookId === b.id)
      : 0,
  );
  return (
    <View style={{ gap: 16 }}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.ink }]}>
        {zh ? '书城' : 'Bookstore'}
      </Text>
      <SearchBar
        label={zh ? '搜索书城' : 'Search bookstore'}
        placeholder={zh ? '搜索书名或作者' : 'Search title or author'}
        value={query}
        onChangeText={setQuery}
        surface="surface"
      />
      {categories.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8 }}
        >
          {['', ...categories].map((c) => (
            <Chip key={c} active={category === c} onPress={() => setCategory(c)}>
              {c || (zh ? '全部' : 'All')}
            </Chip>
          ))}
        </ScrollView>
      )}
      {!!data?.collections.length && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8 }}
        >
          <Chip active={!collection} onPress={() => setCollection('')}>
            {zh ? '全部书单' : 'All collections'}
          </Chip>
          {data.collections.map((c) => (
            <Chip key={c.id} active={collection === c.id} onPress={() => setCollection(c.id)}>
              {c.title}
            </Chip>
          ))}
        </ScrollView>
      )}
      {error ? (
        <View style={{ gap: 12 }}>
          <Text accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </Text>
          <Button secondary onPress={() => setAttempt((n) => n + 1)}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </View>
      ) : !data ? (
        <ActivityIndicator color={colors.accent} />
      ) : !books.length ? (
        <Text style={{ color: colors.muted }}>{zh ? '没有符合条件的书' : 'No matching books'}</Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 26 }}>
          {books.map((book) => (
            <Pressable
              key={book.id}
              accessibilityRole="button"
              accessibilityLabel={book.title}
              onPress={() => {
                setSelected(book);
                setDownloadError('');
              }}
              style={{ width: coverWidth, gap: 7 }}
            >
              <Cover
                book={{ ...book, cover: book.cover ? `${apiOrigin}${book.cover}` : undefined }}
                width={coverWidth}
              />
              <Text
                numberOfLines={2}
                style={{ color: colors.ink, fontSize: 12, fontWeight: '600', lineHeight: 17 }}
              >
                {book.title}
              </Text>
              <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 10 }}>
                {book.author}
              </Text>
              {savedIds.includes(book.editionId) && (
                <Text style={{ color: colors.muted, fontSize: 11 }}>
                  {zh ? '已下载' : 'Downloaded'}
                </Text>
              )}
            </Pressable>
          ))}
        </View>
      )}
      <Sheet
        visible={!!selected}
        tall
        title={zh ? '书籍详情' : 'Book details'}
        close={() => {
          download.current?.abort();
          setSelected(null);
        }}
        footer={
          selected ? (
            <View style={{ paddingHorizontal: 20, paddingVertical: 12 }}>
              <Button busy={busy} onPress={() => void getBook(selected)}>
                {busy
                  ? `${zh ? '下载中' : 'Downloading'} ${Math.round(progress * 100)}%`
                  : savedIds.includes(selected.editionId)
                    ? zh
                      ? '打开书籍'
                      : 'Open book'
                    : zh
                      ? '下载并打开'
                      : 'Download & open'}
              </Button>
            </View>
          ) : null
        }
      >
        {selected && (
          <View style={{ gap: 18 }}>
            <View style={{ flexDirection: 'row', gap: 18, alignItems: 'center' }}>
              <Cover
                book={{
                  ...selected,
                  cover: selected.cover ? `${apiOrigin}${selected.cover}` : undefined,
                }}
                width={104}
              />
              <View style={{ flex: 1, gap: 8 }}>
                <Text style={{ color: colors.ink, fontSize: 19, fontWeight: '600', lineHeight: 26 }}>
                  {selected.title}
                </Text>
                <Text style={{ color: colors.muted, fontSize: 14 }}>{selected.author}</Text>
                <Text style={{ color: colors.muted, fontSize: 12 }}>
                  {selected.chapterCount} {zh ? '个章节' : 'chapters'} ·{' '}
                  {(selected.byteLength / 1048576).toFixed(1)} MB · {selected.language}
                </Text>
              </View>
            </View>
            <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 25 }}>
              {selected.description}
            </Text>
            {!!downloadError && (
              <Text accessibilityRole="alert" style={{ color: colors.error, fontSize: 13 }}>
                {downloadError}
              </Text>
            )}
          </View>
        )}
      </Sheet>
    </View>
  );
}
