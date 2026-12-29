import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import type { FictionCatalog, FictionSave, FictionStory } from '@/api-client';
import { apiOrigin } from '../adapters/server-origin';
import { useApp } from '../context';
import { Button, Empty, Icon, Sheet, styles } from './ui';

function artwork(story: FictionStory) {
  return { uri: apiOrigin + story.cover };
}

export function FictionShelf({
  catalog,
  busy,
  error,
  reload,
  open,
}: {
  catalog: FictionCatalog;
  busy: boolean;
  error: string;
  reload: () => void;
  open: (story: FictionStory, save?: FictionSave) => void;
}) {
  const { preferences, colors, patch, t } = useApp();
  const zh = preferences.locale === 'zh-CN';
  const { width } = useWindowDimensions();
  const [page, setPage] = useState(0);
  const [history, setHistory] = useState(false);
  const { stories, saves } = catalog;
  const featured = stories[page] || stories[0];
  const recent = saves[0];
  const recentStory = stories.find((item) => item.id === recent?.storyId);
  const pageWidth = Math.min(width, 744) - 44;
  const serif = zh ? 'SongtiSC-Bold' : 'Georgia';
  const resume = (story: FictionStory) => saves.find((save) => save.storyId === story.id);
  const enter = (story: FictionStory, save = resume(story)) => {
    if (busy) return;
    setHistory(false);
    open(story, save);
  };

  return (
    <>
      <ScrollView
        contentContainerStyle={[
          styles.page,
          { alignSelf: 'center', width: '100%', maxWidth: 744, gap: 0 },
        ]}
        refreshControl={
          <RefreshControl refreshing={false} onRefresh={reload} tintColor={colors.accent} />
        }
      >
        <View style={[s.row, { flexWrap: 'wrap', columnGap: 8, marginBottom: 14 }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.ink }]}>
            {t('fiction')}
          </Text>
          <View style={[s.row, s.actions]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                zh ? '将界面和故事切换为英文' : 'Switch interface and stories to Simplified Chinese'
              }
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => patch({ locale: zh ? 'en' : 'zh-CN' })}
              style={({ pressed }) => [s.action, { opacity: busy || pressed ? 0.5 : 1 }]}
            >
              <Icon name="globe-outline" size={17} color={colors.accent} />
              <Text style={{ color: colors.accent, fontWeight: '600' }}>
                {zh ? 'English' : '中文'}
              </Text>
            </Pressable>
            {busy ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              !!saves.length && (
                <Pressable
                  accessibilityRole="button"
                  ph-label="fiction_saves"
                  onPress={() => setHistory(true)}
                  style={({ pressed }) => [s.action, { opacity: pressed ? 0.5 : 1 }]}
                >
                  <Icon name="bookmarks-outline" size={17} color={colors.accent} />
                  <Text style={{ color: colors.accent, fontWeight: '600' }}>
                    {zh ? '我的存档' : 'My saves'}
                  </Text>
                </Pressable>
              )
            )}
          </View>
        </View>
        {!!error && (
          <View style={{ gap: 12, marginBottom: 12 }}>
            <Text style={{ color: colors.error }}>{error}</Text>
            <Button secondary onPress={reload}>
              {t('retry')}
            </Button>
          </View>
        )}
        {!stories.length && !error && (
          <Empty title={zh ? '还没有上架的故事' : 'No stories available yet'} />
        )}
        <ScrollView
          horizontal
          pagingEnabled
          directionalLockEnabled
          showsHorizontalScrollIndicator={false}
          key={pageWidth}
          contentOffset={{ x: page * pageWidth, y: 0 }}
          onMomentumScrollEnd={(event) =>
            setPage(Math.round(event.nativeEvent.contentOffset.x / pageWidth))
          }
          style={{ borderRadius: 19, overflow: 'hidden' }}
        >
          {stories.map((story) => (
            <Pressable
              key={story.id}
              accessibilityRole="button"
              disabled={busy}
              accessibilityLabel={story.title}
              ph-label="fiction_open"
              onPress={() => enter(story)}
              style={({ pressed }) => [
                s.hero,
                {
                  width: pageWidth,
                  minHeight: Math.max(265, pageWidth * 0.7),
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Image source={artwork(story)} style={StyleSheet.absoluteFill} resizeMode="cover" />
              <View style={[StyleSheet.absoluteFill, s.shade]} />
              <View style={[s.row, { gap: 9 }]}>
                <View style={{ height: 1, width: 22, backgroundColor: '#E3C697' }} />
                <Text
                  style={{ color: '#F4E7CE', fontSize: 13, fontWeight: '600', letterSpacing: 1 }}
                >
                  {story.genre}
                </Text>
              </View>
              <Text
                style={{
                  fontFamily: serif,
                  color: 'white',
                  fontSize: 31,
                  lineHeight: 40,
                  marginVertical: 7,
                  fontWeight: '700',
                  letterSpacing: zh ? 1.5 : 0,
                }}
              >
                {story.title}
              </Text>
              <View style={[s.row, { gap: 14 }]}>
                <Text
                  numberOfLines={2}
                  style={{ color: '#FAF7ED', fontSize: 14, lineHeight: 22, flex: 1 }}
                >
                  {story.blurb}
                </Text>
                <View style={s.jump}>
                  <Icon name="arrow-forward" size={21} color="#1B3730" />
                </View>
              </View>
            </Pressable>
          ))}
        </ScrollView>
        {stories.length > 1 && (
          <View
            style={[s.row, { gap: 6, justifyContent: 'center', marginTop: 13, marginBottom: 2 }]}
          >
            {stories.map((item) => (
              <View
                key={item.id}
                style={{
                  width: item === featured ? 17 : 5,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: item === featured ? colors.accent : colors.muted,
                  opacity: item === featured ? 1 : 0.4,
                }}
              />
            ))}
          </View>
        )}
        {recent && recentStory && (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            ph-label="fiction_resume"
            onPress={() => enter(recentStory, recent)}
            style={({ pressed }) => [
              s.row,
              {
                backgroundColor: colors.soft,
                borderRadius: 13,
                padding: 13,
                marginTop: 18,
                gap: 12,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <Icon name="bookmark" size={19} color={colors.accent} />
            <View style={{ flex: 1, gap: 5 }}>
              <Text
                numberOfLines={1}
                style={{ color: colors.ink, fontSize: 15, fontWeight: '600' }}
              >
                {recent.ended ? (zh ? '回顾结局' : 'Revisit ending') : zh ? '继续阅读' : 'Continue'}
                {' · '}
                {recentStory.title}
              </Text>
              <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>
                {recent.name} · {recent.preview}
              </Text>
            </View>
            <Icon name="chevron-forward" size={16} color={colors.muted} />
          </Pressable>
        )}
        {stories.length > 1 && (
          <Text style={[styles.subtitle, { marginTop: 24, color: colors.ink, marginBottom: 4 }]}>
            {zh ? '更多故事' : 'More stories'}
          </Text>
        )}
        {stories
          .filter((story) => story !== featured)
          .map((story, index) => (
            <Pressable
              accessibilityRole="button"
              key={story.id}
              disabled={busy}
              accessibilityLabel={story.title}
              ph-label="fiction_open"
              onPress={() => enter(story)}
              style={({ pressed }) => [
                s.row,
                {
                  paddingVertical: 16,
                  borderTopColor: colors.border,
                  borderTopWidth: index ? StyleSheet.hairlineWidth : 0,
                  gap: 16,
                  opacity: pressed ? 0.6 : 1,
                },
              ]}
            >
              <Image
                source={artwork(story)}
                resizeMode="cover"
                style={{
                  width: '34%',
                  aspectRatio: 1.2,
                  borderRadius: 11,
                  backgroundColor: colors.soft,
                }}
              />
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={{ color: colors.accent, fontWeight: '500', fontSize: 12 }}>
                  {story.genre}
                  {resume(story) && (zh ? ' · 已在读' : ' · Started')}
                </Text>
                <Text
                  style={{ color: colors.ink, fontFamily: serif, fontWeight: '700', fontSize: 19 }}
                >
                  {story.title}
                </Text>
                <Text
                  style={{ color: colors.muted, fontSize: 14, lineHeight: 21 }}
                  numberOfLines={2}
                >
                  {story.blurb}
                </Text>
              </View>
            </Pressable>
          ))}
      </ScrollView>
      <Sheet visible={history} close={() => setHistory(false)} title={zh ? '我的存档' : 'My saves'}>
        {saves.map((save) => {
          const story = stories.find((item) => item.id === save.storyId);
          if (!story) return null;
          return (
            <Pressable
              key={save.id}
              accessibilityRole="button"
              ph-label="fiction_load_save"
              onPress={() => enter(story, save)}
              style={[s.row, { gap: 14, paddingVertical: 12 }]}
            >
              <Image source={artwork(story)} style={{ width: 68, height: 64, borderRadius: 8 }} />
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={{ color: colors.ink, fontSize: 16, fontWeight: '600' }}>
                  {story.title} · {save.name}
                </Text>
                <Text numberOfLines={2} style={{ color: colors.muted, lineHeight: 19 }}>
                  {save.preview}
                </Text>
              </View>
              <Icon name="chevron-forward" size={17} color={colors.muted} />
            </Pressable>
          );
        })}
      </Sheet>
    </>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  actions: { flexWrap: 'wrap', columnGap: 14, marginLeft: 'auto', maxWidth: '100%' },
  action: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 6 },
  hero: { backgroundColor: '#1B3730', justifyContent: 'flex-end', padding: 21, overflow: 'hidden' },
  shade: {
    experimental_backgroundImage:
      'linear-gradient(180deg, rgba(8,16,23,0) 3%, rgba(8,16,23,0.08) 24%, rgba(8,16,23,0.86) 100%)',
  },
  jump: {
    backgroundColor: '#FCFAF2',
    borderRadius: 22,
    width: 43,
    height: 43,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
