import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  createContentsOutline,
  normalizeSearch,
  visibleContentsOutline,
} from '@bypage/reading-core';
import { useApp } from '../context';
import { useLibrary } from '../library-context';
import { useLibraryController } from '../library-controller';
import { Chip, Icon, IconButton, Sheet } from './ui';

export type ContentsEntry = {
  key: string;
  title: string;
  depth: number;
  order: number;
  chapter: number;
  paragraphId: string;
  sourcePage?: number;
};

type Props = {
  visible?: boolean;
  onShow?: () => void;
  onDismiss?: () => void;
  entries: ContentsEntry[];
  activeKey?: string;
  query: string;
  setQuery: (value: string) => void;
  collapsedKeys: ReadonlySet<string>;
  onCollapsedKeysChange: (keys: ReadonlySet<string>) => void;
  initialLocate: boolean;
  hasPdfContents: boolean;
  pdfPages: boolean;
  setPdfPages: (value: boolean) => void;
  close: () => void;
  search: () => void;
  navigate: (chapter: number, paragraph: string) => void;
};

type ContentsRow = ReturnType<typeof visibleContentsOutline<ContentsEntry>>['rows'][number];

export function ContentsSheet(props: Props) {
  const { t } = useApp();
  const [locateSignal, setLocateSignal] = useState(0);

  return (
    <Sheet
      visible={props.visible ?? true}
      onShow={props.onShow}
      onDismiss={props.onDismiss}
      tall
      scrollable={false}
      title={t('chapters')}
      close={props.close}
      headerRight={
        <>
          {!!props.activeKey && (
            <IconButton
              icon="locate-outline"
              label={t('contentsLocate')}
              onPress={() => {
                Keyboard.dismiss();
                props.setQuery('');
                setLocateSignal((n) => n + 1);
              }}
            />
          )}
          <IconButton
            icon="search-outline"
            label={t('searchBook')}
            onPress={props.search}
          />
        </>
      }
    >
      <ContentsBody
        key={props.hasPdfContents && props.pdfPages ? 'pages' : 'chapters'}
        {...props}
        locateSignal={locateSignal}
      />
    </Sheet>
  );
}

function ContentsBody({
  visible = true,
  entries,
  activeKey,
  query,
  setQuery,
  collapsedKeys,
  onCollapsedKeysChange,
  initialLocate,
  hasPdfContents,
  pdfPages,
  setPdfPages,
  navigate,
  locateSignal,
}: Props & { locateSignal: number }) {
  const { colors, t } = useApp();
  const library = useLibrary();
  const { blocked } = useLibraryController();
  const { fontScale } = useWindowDimensions();
  const outline = useMemo(() => createContentsOutline(entries), [entries]);
  const projection = useMemo(
    () => visibleContentsOutline(outline, { collapsedKeys, query, activeKey }),
    [outline, collapsedKeys, query, activeKey],
  );
  const normalized = normalizeSearch(query.trim());
  const searching = projection.searching;
  const branchKeys = useMemo(
    () => outline.nodes.filter((node) => node.hasChildren).map((node) => node.key),
    [outline],
  );
  const hierarchical = !pdfPages && branchKeys.length > 0;
  const allCollapsed = hierarchical && branchKeys.every((key) => collapsedKeys.has(key));
  const rowHeight = Math.max(48, Math.ceil(48 * Math.min(fontScale, 1.35)));
  const rows = projection.rows;
  const activeIndex = rows.findIndex((row) => row.isActive);
  const visibleAncestorIndex = rows.findIndex((row) => row.collapsed && row.isActiveAncestor);
  const initialIndex = useRef(
    searching ? 0 : Math.max(0, activeIndex >= 0 ? activeIndex : visibleAncestorIndex),
  );
  const list = useRef<FlatList<ContentsRow>>(null);
  const mounted = useRef(true);
  const access = useRef({ visible, blocked, library });
  access.current = { visible, blocked, library };
  const isCurrent = () =>
    mounted.current &&
    access.current.visible &&
    !access.current.blocked &&
    access.current.library === library &&
    library.isCurrent();
  const currentCollapsed = useRef(collapsedKeys);
  currentCollapsed.current = collapsedKeys;
  const firstOpen = useRef(initialLocate);
  const pendingLocate = useRef(initialLocate && !searching);
  const contentHeight = useRef(0);
  const previousQuery = useRef(normalized);
  const handledLocate = useRef(locateSignal);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingLocate.current = false;
    };
  }, []);

  function updateCollapsed(next: ReadonlySet<string>) {
    if (!isCurrent()) return;
    currentCollapsed.current = next;
    onCollapsedKeysChange(next);
  }
  function cancelLocate() {
    pendingLocate.current = false;
    handledLocate.current = locateSignal;
  }
  function expandCurrent(markOpened = false) {
    const next = new Set(currentCollapsed.current);
    let changed = false;
    for (const key of projection.activeAncestorKeys) if (next.delete(key)) changed = true;
    if (changed || markOpened) updateCollapsed(next);
    return changed;
  }
  function locate() {
    if (!isCurrent() || searching || activeIndex < 0 || !pendingLocate.current) return;
    if (!list.current || contentHeight.current < rows.length * rowHeight - 1) return;
    pendingLocate.current = false;
    list.current.scrollToIndex({ index: activeIndex, viewPosition: 0.35, animated: false });
  }

  useEffect(() => {
    if (!isCurrent()) return;
    let expanding = false;
    if (firstOpen.current) {
      firstOpen.current = false;
      if (!searching) expanding = expandCurrent(true);
      else updateCollapsed(new Set(currentCollapsed.current));
    }
    if (previousQuery.current !== normalized) {
      previousQuery.current = normalized;
      pendingLocate.current = false;
      if (searching) list.current?.scrollToOffset({ offset: 0, animated: false });
    }
    if (handledLocate.current !== locateSignal) {
      handledLocate.current = locateSignal;
      pendingLocate.current = true;
      expanding = expandCurrent() || expanding;
    }
    if (!expanding) locate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, locateSignal, projection, visible, blocked]);

  const changeQuery = (value: string) => {
    if (isCurrent()) setQuery(value);
  };

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{
          paddingHorizontal: 18,
          paddingTop: 10,
          paddingBottom: 8,
          gap: 8,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View
            style={{
              flex: 1,
              height: 36,
              borderRadius: 10,
              backgroundColor: colors.background,
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 10,
              gap: 6,
            }}
          >
            <Icon name="search-outline" size={15} color={colors.muted} />
            <TextInput
              accessibilityLabel={t('contentsSearch')}
              value={query}
              onChangeText={changeQuery}
              placeholder={t('contentsSearch')}
              placeholderTextColor={colors.muted}
              editable={visible && !blocked}
              style={{
                flex: 1,
                color: colors.ink,
                fontSize: 13.5,
                paddingVertical: 0,
              }}
            />
            {!!query && (
              <Pressable hitSlop={8} onPress={() => changeQuery('')}>
                <Icon name="close-circle" size={15} color={colors.muted} />
              </Pressable>
            )}
          </View>
          {hierarchical && !searching && (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (!isCurrent()) return;
                cancelLocate();
                updateCollapsed(allCollapsed ? new Set() : new Set(branchKeys));
              }}
              style={{ paddingHorizontal: 8, paddingVertical: 6 }}
            >
              <Text style={{ color: colors.muted, fontSize: 12.5 }}>
                {t(allCollapsed ? 'contentsExpandAll' : 'contentsCollapseAll')}
              </Text>
            </Pressable>
          )}
        </View>
        {hasPdfContents && (
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {[false, true].map((pages) => (
              <Chip
                key={String(pages)}
                active={pages === pdfPages}
                onPress={() => {
                  if (!isCurrent() || pages === pdfPages) return;
                  cancelLocate();
                  setQuery('');
                  setPdfPages(pages);
                }}
              >
                {t(pages ? 'pdfPageContents' : 'pdfChapterContents')}
              </Chip>
            ))}
          </View>
        )}
        {searching && (
          <Text style={{ color: colors.muted, fontSize: 12 }}>
            {t('contentsSearchMatches', { n: projection.directMatchCount })}
          </Text>
        )}
      </View>
      <FlatList
        ref={list}
        style={{ flex: 1 }}
        data={rows}
        keyExtractor={(row) => row.key}
        initialScrollIndex={
          rows.length ? Math.min(initialIndex.current, rows.length - 1) : undefined
        }
        getItemLayout={(_data, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        onLayout={locate}
        onContentSizeChange={(_width, height) => {
          if (!isCurrent()) return;
          contentHeight.current = height;
          locate();
        }}
        onScrollBeginDrag={cancelLocate}
        contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 20 }}
        ListEmptyComponent={
          <Text style={{ paddingVertical: 28, textAlign: 'center', color: colors.muted }}>
            {t('noResults')}
          </Text>
        }
        renderItem={({ item: row }) => {
          const entry = row.entry;
          const containsCurrent =
            !searching && projection.activeHidden && row.collapsed && row.isActiveAncestor;
          const indent = Math.min(row.depth, 4) * 14;
          return (
            <View
              style={{
                height: rowHeight,
                flexDirection: 'row',
                alignItems: 'center',
                paddingLeft: indent,
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderColor: colors.border,
              }}
            >
              {row.isActive && (
                <View
                  style={{
                    width: 2.5,
                    height: 18,
                    borderRadius: 1.5,
                    backgroundColor: colors.accent,
                    marginRight: 8,
                  }}
                />
              )}
              {hierarchical && !searching && row.hasChildren && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    row.collapsed ? 'contentsExpandBranch' : 'contentsCollapseBranch',
                    { title: entry.title },
                  )}
                  accessibilityState={{ expanded: !row.collapsed, disabled: blocked }}
                  disabled={blocked}
                  onPress={() => {
                    if (!isCurrent()) return;
                    cancelLocate();
                    const next = new Set(currentCollapsed.current);
                    if (!next.delete(row.key)) next.add(row.key);
                    updateCollapsed(next);
                  }}
                  hitSlop={6}
                  style={{
                    width: 26,
                    height: rowHeight,
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginRight: 2,
                  }}
                >
                  <Icon
                    name={row.collapsed ? 'chevron-forward' : 'chevron-down'}
                    size={14}
                    color={colors.muted}
                  />
                </Pressable>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  entry.order +
                  1 +
                  '. ' +
                  entry.title +
                  (entry.sourcePage ? ', ' + t('pdfPage', { n: entry.sourcePage }) : '') +
                  (containsCurrent ? ', ' + t('contentsContainsCurrent') : '')
                }
                accessibilityState={{ selected: row.isActive, disabled: blocked }}
                disabled={blocked}
                onPress={() => {
                  if (isCurrent()) navigate(entry.chapter, entry.paragraphId);
                }}
                style={({ pressed }) => ({
                  flex: 1,
                  height: rowHeight,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  opacity: pressed ? 0.55 : 1,
                })}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    color: row.isActive
                      ? colors.accent
                      : row.isContext || row.depth > 0
                        ? colors.muted
                        : colors.ink,
                    fontWeight: row.isActive ? '600' : row.depth === 0 ? '500' : '400',
                    fontSize: row.depth === 0 ? 14.5 : 13.5,
                  }}
                >
                  {entry.title}
                </Text>
                {(containsCurrent || !!entry.sourcePage) && (
                  <Text style={{ color: containsCurrent ? colors.accent : colors.muted, fontSize: 11 }}>
                    {containsCurrent ? '•' : `${entry.sourcePage}`}
                  </Text>
                )}
              </Pressable>
            </View>
          );
        }}
      />
    </View>
  );
}
