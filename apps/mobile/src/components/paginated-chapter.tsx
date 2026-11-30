import { useEffect, useMemo, useRef } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import {
  isPdfBook,
  type Book,
  type Chapter,
  type Note,
  type Position,
} from '@bypage/reading-core';
import { useApp } from '../context';
import { useLibrary } from '../library-context';
import {
  NativePageView,
  type NativeHighlightPressEvent,
  type NativeSelectionEvent,
  type SelectionRect,
} from './native-page-view';
import { HighlightedPassage, passageRanges, type PassageSelection } from './passage';
import {
  referencesByParagraph,
  type ReadingReference,
  type ReferenceOrigin,
} from '../adapters/book-references';
import { bookImages, useBookImageFiles, type BookImageReference } from '../adapters/book-media';

type Source = 'original' | 'translation';

export type InlineSelectionState = {
  selection: PassageSelection;
  rect: SelectionRect;
};

export type HighlightTapState = {
  noteId: string;
  paragraph: string;
  source: Source;
  start: number;
  end: number;
  rect: SelectionRect;
};

type Props = {
  book: Book;
  chapterIndex: number;
  translations: Record<string, string>;
  translationKeys: Record<string, string>;
  inlineTranslations: Record<string, string>;
  readingMode: 'original' | 'bilingual' | 'translation';
  readingLanguage?: string;
  showPendingTranslation?: boolean;
  anchor: Position;
  anchorCommandId: number;
  startAtEnd?: boolean;
  clearSelectionNonce: number;
  notes: Note[];
  onChapterChange: (chapterIndex: number) => void;
  onPosition: (id: string, textOffset: number, source: Source, chapterIndex: number) => void;
  onVisibleParagraphs: (ids: string[]) => void;
  onInteractionChange: (active: boolean) => void;
  onReadyChange?: (ready: boolean) => void;
  onPage: (page: number, total: number) => void;
  onTap: () => void;
  onInlineSelect: (selection: InlineSelectionState | null) => void;
  onHighlightPress: (hit: HighlightTapState) => void;
  onBoundary: (direction: -1 | 1) => void;
  onImage: (image: BookImageReference) => void;
  onReference: (id: string, origin: ReferenceOrigin) => void;
  onReferences: (references: ReadingReference[]) => void;
};

function noteHighlightsForParagraph(
  notes: Note[],
  paragraphId: string,
  originalText: string,
  translatedText: string | undefined,
  translationKey: string | undefined,
) {
  const result: { id: string; start: number; end: number; source: Source }[] = [];
  for (const note of notes) {
    if (note.paragraphId !== paragraphId || !note.quote) continue;
    const anchor = note.anchor;
    if (anchor) {
      const targetText = anchor.source === 'translation' ? translatedText : originalText;
      if (!targetText || targetText.slice(anchor.start, anchor.end) !== note.quote) continue;
      if (
        anchor.source === 'translation' &&
        (!translationKey || anchor.translationKey !== translationKey)
      )
        continue;
      result.push({
        id: note.id,
        start: anchor.start,
        end: anchor.end,
        source: anchor.source,
      });
    } else {
      const start = originalText.indexOf(note.quote);
      if (start >= 0 && originalText.indexOf(note.quote, start + 1) < 0)
        result.push({
          id: note.id,
          start,
          end: start + note.quote.length,
          source: 'original',
        });
    }
  }
  return result;
}

/**
 * Native TextKit paginator host.
 * Never unmounts on chapter boundaries, translation arrivals, or typography updates:
 * Swift synchronously paginates previous/current/next chapters and anchors the visible line.
 */
export function PaginatedChapter(props: Props) {
  const {
    book,
    chapterIndex,
    translations,
    translationKeys,
    inlineTranslations,
    readingMode,
    readingLanguage,
    showPendingTranslation = true,
    anchor,
    anchorCommandId,
    startAtEnd = false,
    clearSelectionNonce,
    notes,
  } = props;
  const { colors, preferences: prefs, t } = useApp();
  const library = useLibrary();
  const pdf = isPdfBook(book);
  const language = readingLanguage || prefs.language;

  const callbacks = useRef(props);
  callbacks.current = props;
  const repairedImages = useRef(new Set<string>());

  const activeIndices = useMemo(() => {
    const indices: number[] = [];
    if (chapterIndex > 0) indices.push(chapterIndex - 1);
    if (chapterIndex >= 0 && chapterIndex < book.chapters.length) indices.push(chapterIndex);
    if (chapterIndex + 1 < book.chapters.length) indices.push(chapterIndex + 1);
    return indices;
  }, [book.chapters.length, chapterIndex]);

  const activeChapterIds = useMemo(
    () => new Set(activeIndices.map((index) => book.chapters[index]?.id).filter(Boolean)),
    [book.chapters, activeIndices],
  );

  const nearbyImages = useMemo(
    () => bookImages(book).filter((img) => activeChapterIds.has(img.placement.chapterId)),
    [book, activeChapterIds],
  );

  const imageAssets = useMemo(
    () => [...new Map(nearbyImages.map(({ asset }) => [asset.id, asset])).values()],
    [nearbyImages],
  );
  const imageFiles = useBookImageFiles(library, imageAssets);

  const imagesByParagraph = useMemo(() => {
    const map = new Map<string, BookImageReference[]>();
    for (const img of nearbyImages) {
      const list = map.get(img.placement.paragraphId) || [];
      list.push(img);
      map.set(img.placement.paragraphId, list);
    }
    return map;
  }, [nearbyImages]);

  const references = useMemo(() => referencesByParagraph(book), [book]);

  const paragraphLookup = useMemo(() => {
    const map = new Map<string, { chapterIndex: number; paragraph: Chapter['paragraphs'][number] }>();
    for (const idx of activeIndices) {
      const ch = book.chapters[idx];
      if (!ch) continue;
      for (const p of ch.paragraphs) map.set(p.id, { chapterIndex: idx, paragraph: p });
    }
    return map;
  }, [book.chapters, activeIndices]);

  const serializeChapter = (index: number) => {
    const ch = book.chapters[index];
    if (!ch) return undefined;
    const first = ch.paragraphs[0];
    const showTitle =
      !pdf &&
      readingMode !== 'translation' &&
      (first?.kind !== 'heading' || first.text.trim() !== ch.title.trim());
    return {
      chapterIndex: index,
      id: ch.id,
      title: ch.title,
      showTitle,
      paragraphs: ch.paragraphs.map((p) => {
        const trans = readingMode === 'original' ? undefined : translations[p.id];
        const inlineTrans = readingMode === 'original' ? inlineTranslations[p.id] : undefined;
        const effectiveTrans = trans || inlineTrans;
        const imgs = (imagesByParagraph.get(p.id) || [])
          .map((img) => {
            const uri = imageFiles.uris[img.asset.id];
            if (!uri) return null;
            return {
              placementId: img.placement.id,
              uri,
              width: img.asset.width,
              height: img.asset.height,
              position: img.placement.position,
              label: img.placement.alt || t('bookImage'),
              hint: t('openBookImage'),
              errorLabel: t('bookImageError'),
            };
          })
          .filter(Boolean);
        const links = (references.get(p.id) || []).map((link) => ({
          id: link.id,
          start: link.start,
          end: link.end,
          label: t('bookReferenceOpen', { label: link.label }),
        }));
        const highlights = noteHighlightsForParagraph(
          notes,
          p.id,
          p.text,
          effectiveTrans,
          translationKeys[p.id],
        );
        return {
          id: p.id,
          text: p.text,
          kind: p.kind,
          ...(p.spans?.length ? { spans: p.spans } : {}),
          ...(trans ? { translation: trans } : {}),
          ...(inlineTrans ? { inlineTranslation: inlineTrans } : {}),
          ...(highlights.length ? { highlights } : {}),
          ...(links.length ? { links } : {}),
          ...(imgs.length ? { images: imgs } : {}),
        };
      }),
    };
  };

  const chapterJSON = useMemo(
    () =>
      JSON.stringify({
        bookId: book.id,
        totalChapters: book.chapters.length,
        current: serializeChapter(chapterIndex),
        previous: chapterIndex > 0 ? serializeChapter(chapterIndex - 1) : undefined,
        next: chapterIndex + 1 < book.chapters.length ? serializeChapter(chapterIndex + 1) : undefined,
        style: {
          fontSize: prefs.fontSize,
          lineHeight: prefs.lineHeight,
          serif: prefs.serif,
          background: colors.background,
          ink: colors.ink,
          muted: colors.muted,
          accent: colors.accent,
          highlight: colors.highlight,
          rtl: book.pageDirection === 'rtl',
          readingMode,
          pendingLabel: showPendingTranslation ? t('translationPending') : '',
        },
      }),
    [
      book,
      chapterIndex,
      translations,
      translationKeys,
      inlineTranslations,
      readingMode,
      showPendingTranslation,
      prefs.fontSize,
      prefs.lineHeight,
      prefs.serif,
      colors,
      notes,
      imagesByParagraph,
      imageFiles.uris,
      references,
      t,
    ],
  );

  const anchorJSON = useMemo(
    () =>
      JSON.stringify({
        commandId: anchorCommandId,
        chapterIndex,
        paragraphId: anchor.paragraph,
        textOffset: anchor.textOffset || 0,
        textSource: anchor.textSource || 'original',
        startAtEnd,
      }),
    [anchorCommandId, chapterIndex, anchor.paragraph, anchor.textOffset, anchor.textSource, startAtEnd],
  );

  useEffect(() => {
    callbacks.current.onReadyChange?.(true);
    return () => callbacks.current.onReadyChange?.(false);
  }, []);

  const handleNativeSelect = (event: NativeSelectionEvent) => {
    if (!event.active) {
      callbacks.current.onInlineSelect(null);
      return;
    }
    const found = paragraphLookup.get(event.paragraph);
    if (!found) return;
    const text =
      event.source === 'translation'
        ? translations[event.paragraph] || inlineTranslations[event.paragraph] || ''
        : found.paragraph.text;
    if (!text) return;
    const start = Math.max(0, Math.min(event.start, text.length));
    const end = Math.max(start, Math.min(event.end, text.length));
    if (end <= start) return;
    callbacks.current.onInlineSelect({
      selection: {
        paragraph: found.paragraph,
        source: event.source,
        text,
        start,
        end,
        language,
        ...(event.source === 'translation'
          ? { translationKey: translationKeys[event.paragraph] }
          : {}),
      },
      rect: event.rect,
    });
  };

  const handleHighlightPress = (event: NativeHighlightPressEvent) => {
    callbacks.current.onHighlightPress({
      noteId: event.noteId,
      paragraph: event.paragraph,
      source: event.source,
      start: event.start,
      end: event.end,
      rect: event.rect,
    });
  };

  if (NativePageView) {
    return (
      <NativePageView
        style={{ flex: 1 }}
        chapterJSON={chapterJSON}
        anchorJSON={anchorJSON}
        effect={prefs.pageEffect}
        clearSelectionNonce={clearSelectionNonce}
        onPageChange={({ nativeEvent }) => {
          if (nativeEvent.chapterIndex !== chapterIndex) {
            callbacks.current.onChapterChange(nativeEvent.chapterIndex);
          }
          callbacks.current.onPage(nativeEvent.page, nativeEvent.totalPages);
          callbacks.current.onVisibleParagraphs(nativeEvent.visibleParagraphs || []);
          callbacks.current.onReferences(
            (nativeEvent.references || []).map((ref) => ({
              id: ref.id,
              label: ref.label,
              origin: {
                paragraph: ref.paragraph,
                textOffset: ref.start,
                textSource: 'original' as const,
              },
            })),
          );
          if (nativeEvent.paragraph && nativeEvent.userTurn) {
            callbacks.current.onPosition(
              nativeEvent.paragraph,
              nativeEvent.textOffset || 0,
              nativeEvent.textSource || 'original',
              nativeEvent.chapterIndex,
            );
          }
        }}
        onInteractionChange={({ nativeEvent }) =>
          callbacks.current.onInteractionChange(nativeEvent.active)
        }
        onCenterTap={() => callbacks.current.onTap()}
        onSelect={({ nativeEvent }) => handleNativeSelect(nativeEvent)}
        onHighlightPress={({ nativeEvent }) => handleHighlightPress(nativeEvent)}
        onBoundary={({ nativeEvent }) => callbacks.current.onBoundary(nativeEvent.direction)}
        onImagePress={({ nativeEvent }) => {
          const img = nearbyImages.find((entry) => entry.placement.id === nativeEvent.placementId);
          if (img) callbacks.current.onImage(img);
        }}
        onImageError={({ nativeEvent }) => {
          const img = nearbyImages.find((entry) => entry.placement.id === nativeEvent.placementId);
          if (!img || repairedImages.current.has(img.asset.id)) return;
          repairedImages.current.add(img.asset.id);
          imageFiles.repair(img.asset.id);
        }}
        onReferencePress={({ nativeEvent }) => {
          callbacks.current.onReference(nativeEvent.id, {
            paragraph: nativeEvent.paragraph,
            textOffset: nativeEvent.start,
            textSource: 'original',
          });
        }}
      />
    );
  }

  // Minimal JS fallback when native module is unavailable (e.g. non-iOS).
  const chapter = book.chapters[chapterIndex];
  return (
    <FlatList
      data={chapter?.paragraphs || []}
      keyExtractor={(p) => p.id}
      contentContainerStyle={{ paddingHorizontal: 26, paddingVertical: 16, gap: 18 }}
      renderItem={({ item }) => (
        <Pressable
          onPress={() => callbacks.current.onTap()}
          onLongPress={() =>
            callbacks.current.onInlineSelect({
              selection: {
                paragraph: item,
                source: 'original',
                text: item.text,
                start: 0,
                end: item.text.length,
                language,
              },
              rect: { x: 26, y: 120, width: 200, height: 32 },
            })
          }
        >
          <Text
            style={{
              color: colors.ink,
              fontSize: prefs.fontSize,
              lineHeight: prefs.fontSize * prefs.lineHeight,
              fontFamily: prefs.serif ? 'Georgia' : undefined,
            }}
          >
            <HighlightedPassage
              text={item.text}
              ranges={passageRanges(notes, item.id, item.text, 'original')}
            />
          </Text>
        </Pressable>
      )}
    />
  );
}
