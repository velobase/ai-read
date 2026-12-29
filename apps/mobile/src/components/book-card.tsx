import { useEffect, useState } from 'react';
import { getBookCover } from '../adapters/database';
import { Image, Pressable, Text, View } from 'react-native';
import type { Book } from '@/reading';
import { isBookCover } from '@/api-client/public-assets';
import type { ShelfBook } from '../adapters/database';
import { chineseSerifFont, serifFont, useApp } from '../context';
import { useLibrary } from '../library-context';
import { Icon, IconButton } from './ui';

type CoverBook = Pick<Book, 'id' | 'title'> & Partial<Pick<Book, 'author' | 'cover' | 'sample'>>;
/** Use book metadata when the edition has no cover image. */
export function Cover({ book, width = 64 }: { book: CoverBook; width?: number }) {
  const { colors } = useApp();
  const library = useLibrary();
  const identity = JSON.stringify([library.handle.key, library.epoch, book.id]);
  const [loadedCover, setLoadedCover] = useState<{ identity: string; uri: string } | null>(null);
  useEffect(() => {
    let active = true;
    if (library.isCurrent() && !book.cover && !book.sample)
      void getBookCover(library.handle, book.id)
        .then((uri) => {
          if (active && library.isCurrent() && uri) setLoadedCover({ identity, uri });
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [library, identity, book.id, book.cover, book.sample]);
  const cover = book.cover || (loadedCover?.identity === identity ? loadedCover.uri : undefined);
  const height = width * 1.45;
  const cjk = /[\u3400-\u9fff]/.test(book.title);
  const longestWord = cjk
    ? 0
    : book.title.split(/\s+/).reduce((max, word) => Math.max(max, word.length), 0);
  const titleRatio = cjk
    ? book.title.length > 26
      ? 0.115
      : book.title.length > 14
        ? 0.135
        : 0.155
    : longestWord > 11 || book.title.length > 34
      ? 0.105
      : longestWord > 8 || book.title.length > 20
        ? 0.12
        : 0.14;
  return (
    <View
      accessible={false}
      style={{
        width,
        height,
        borderRadius: 5,
        backgroundColor: colors.surface,
        borderWidth: 0.5,
        borderColor: colors.border,
        overflow: 'hidden',
      }}
    >
      {isBookCover(cover) ? (
        <Image
          source={{ uri: cover }}
          style={{ width: '100%', height: '100%' }}
          resizeMode="cover"
        />
      ) : (
        <View style={{ flex: 1, paddingHorizontal: width * 0.11, paddingVertical: height * 0.11 }}>
          <Text
            allowFontScaling={false}
            numberOfLines={5}
            lineBreakStrategyIOS="standard"
            style={{
              color: colors.ink,
              fontFamily: cjk ? chineseSerifFont : serifFont,
              fontSize: Math.max(10, Math.round(width * titleRatio)),
              lineHeight: Math.max(14, Math.round(width * titleRatio * 1.4)),
            }}
          >
            {book.title}
          </Text>
          {!!book.author && (
            <Text
              allowFontScaling={false}
              numberOfLines={2}
              style={{
                color: colors.muted,
                fontSize: Math.max(9, Math.round(width * 0.085)),
                marginTop: 'auto',
              }}
            >
              {book.author}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
type ShelfItemProps = {
  book: ShelfBook;
  open: () => void;
  more: () => void;
  selection?: boolean;
  selected?: boolean;
};
export function BookTile({
  book,
  width,
  open,
  more,
  selection,
  selected,
}: ShelfItemProps & { width: number }) {
  const { colors, t } = useApp();
  return (
    <View style={{ width, marginBottom: 26 }}>
      <Pressable
        onPress={open}
        onLongPress={more}
        accessibilityRole="button"
        accessibilityLabel={`${book.title}, ${t('progress', { n: Math.round(book.progress * 100) })}`}
        accessibilityState={{ selected }}
      >
        <Cover book={book} width={width} />
        {selection && (
          <View
            style={{
              position: 'absolute',
              right: 7,
              top: 7,
              backgroundColor: colors.surface,
              borderRadius: 15,
            }}
          >
            <Icon
              name={selected ? 'checkmark-circle' : 'ellipse-outline'}
              color={selected ? colors.accent : colors.muted}
              size={24}
            />
          </View>
        )}
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 7 }}>
        <Text numberOfLines={1} style={{ flex: 1, color: colors.ink, fontSize: 12 }}>
          {book.title}
        </Text>
        {!selection && (
          <Pressable
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`${t('more')}: ${book.title}`}
            onPress={more}
            style={{ paddingLeft: 4, paddingVertical: 5 }}
          >
            <Icon name="ellipsis-horizontal" size={15} color={colors.muted} />
          </Pressable>
        )}
      </View>
      <Text numberOfLines={1} style={{ fontSize: 10, color: colors.muted, marginTop: 2 }}>
        {book.finished
          ? t('finished')
          : book.lastOpened || book.hasPosition
            ? t('progress', { n: Math.round(book.progress * 100) })
            : book.author}
      </Text>
    </View>
  );
}
export function BookCard({
  book,
  open,
  more,
  selection,
  selected,
  showProgress = false,
}: ShelfItemProps & { showProgress?: boolean }) {
  const { colors, t } = useApp();
  const reading = !book.finished && (book.lastOpened > 0 || book.hasPosition);
  const percent = Math.round(book.progress * 100);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 15,
        gap: 14,
        borderBottomWidth: 0.5,
        borderColor: colors.border,
      }}
    >
      <Pressable
        onPress={open}
        onLongPress={more}
        accessibilityRole={selection ? 'checkbox' : 'button'}
        accessibilityState={selection ? { checked: selected } : undefined}
        style={{ flex: 1, flexDirection: 'row', gap: 14, alignItems: 'center' }}
      >
        <Cover book={book} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text numberOfLines={2} style={{ color: colors.ink, fontSize: 16, fontWeight: '500' }}>
            {book.title}
          </Text>
          {!!book.author && (
            <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>
              {book.author}
            </Text>
          )}
          {showProgress && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3 }}>
              {reading && (
                <View
                  style={{ width: 64, height: 4, borderRadius: 2, backgroundColor: colors.border }}
                >
                  <View
                    style={{
                      width: `${percent}%`,
                      height: 4,
                      borderRadius: 2,
                      backgroundColor: colors.accent,
                    }}
                  />
                </View>
              )}
              <Text
                style={{
                  fontSize: 12,
                  color: reading || book.finished ? colors.accent : colors.muted,
                }}
              >
                {book.finished
                  ? t('finished')
                  : reading
                    ? t('progress', { n: percent })
                    : t('unread')}
              </Text>
            </View>
          )}
        </View>
        {selection && (
          <Icon
            name={selected ? 'checkmark-circle' : 'ellipse-outline'}
            color={selected ? colors.accent : colors.muted}
            size={24}
          />
        )}
      </Pressable>
      {!selection && (
        <IconButton
          icon="ellipsis-horizontal"
          label={`${t('more')}: ${book.title}`}
          onPress={more}
        />
      )}
    </View>
  );
}
