import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { FictionSave, FictionTurn } from '@/api-client';
import { useApp } from '../context';
import { Button, Icon, IconButton, MenuRow, Sheet } from './ui';

export type FictionPanel =
  { kind: 'appearance' | 'saves' | 'rename' } | { kind: 'fork'; turn: FictionTurn };

type Props = {
  panel: FictionPanel | null;
  setPanel: (next: FictionPanel | null) => void;
  saves: FictionSave[];
  current: FictionSave;
  head: FictionTurn;
  busy: boolean;
  error: string;
  open: (id: string) => void;
  restart: () => void;
  rename: (name: string) => void;
  fork: (turn: FictionTurn, name: string) => void;
};

export function FictionMenu({
  panel,
  setPanel,
  current,
  saves,
  head,
  busy,
  error,
  open,
  restart,
  rename,
  fork,
}: Props) {
  const { preferences, colors, patch } = useApp();
  const zh = preferences.locale === 'zh-CN';
  const interactive = !current.source;
  const title = {
    appearance: zh ? '阅读设置' : 'Reading settings',
    saves: zh ? '分支与存档' : 'Branches and saves',
    rename: zh ? '重命名存档' : 'Rename save',
    fork: zh ? '新建分支' : 'New branch',
  };
  const [name, setName] = useState('');
  const night = preferences.theme === 'night';
  const font = preferences.fontSize;
  const create = panel?.kind === 'fork';
  const defaultName = zh ? '分支 ' + (saves.length + 1) : 'Branch ' + (saves.length + 1);
  const nextName = name.trim() || (create ? defaultName : '');
  return (
    <Sheet
      visible={!!panel}
      title={title[panel?.kind ?? 'saves']}
      close={() => setPanel(null)}
      onDismiss={() => setName('')}
    >
      {panel?.kind === 'appearance' ? (
        <>
          <View
            style={[
              s.row,
              {
                justifyContent: 'space-between',
                borderBottomColor: colors.border,
                borderBottomWidth: StyleSheet.hairlineWidth,
              },
            ]}
          >
            <Text style={{ color: colors.ink, fontSize: 16 }}>{zh ? '字号' : 'Font size'}</Text>
            <View style={[s.row, { gap: 9 }]}>
              <IconButton
                icon="remove"
                label={zh ? '缩小' : 'Smaller'}
                disabled={font <= 15}
                onPress={() => patch({ fontSize: font - 1 })}
              />
              <Text style={{ fontSize: 16, color: colors.ink }}>{font}</Text>
              <IconButton
                icon="add"
                label={zh ? '放大' : 'Larger'}
                disabled={font >= 30}
                onPress={() => patch({ fontSize: font + 1 })}
              />
            </View>
          </View>
          <MenuRow
            icon="text-outline"
            label={zh ? '字体' : 'Typeface'}
            value={preferences.serif ? (zh ? '宋体' : 'Serif') : zh ? '黑体' : 'Sans serif'}
            onPress={() => patch({ serif: !preferences.serif })}
          />
          <MenuRow
            last
            icon={night ? 'sunny-outline' : 'moon-outline'}
            label={
              night
                ? zh
                  ? '切换到日间模式'
                  : 'Use light mode'
                : zh
                  ? '切换到夜间模式'
                  : 'Use dark mode'
            }
            onPress={() => patch({ theme: night ? 'paper' : 'night' })}
          />
        </>
      ) : panel?.kind === 'rename' || create ? (
        <View style={{ gap: 15 }}>
          {create && (
            <>
              <Text numberOfLines={3} style={{ color: colors.ink, fontSize: 16, lineHeight: 25 }}>
                {panel.turn.content.trim().split('\n').at(-1)}
              </Text>
              <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}>
                {interactive
                  ? zh
                    ? '在这里重新选择，原来的故事线会完整保留。'
                    : 'Make a different choice here. Your original path stays saved.'
                  : zh
                    ? '从这里另开分支，原来的续写会完整保留。'
                    : 'Branch from here and keep the original continuation.'}
              </Text>
            </>
          )}
          <TextInput
            autoFocus={!create}
            selectTextOnFocus
            value={name}
            onChangeText={setName}
            editable={!busy}
            accessibilityLabel={zh ? '存档名称' : 'Save name'}
            returnKeyType="done"
            placeholder={create ? defaultName : zh ? '存档名称' : 'Save name'}
            placeholderTextColor={colors.muted}
            style={[s.input, { color: colors.ink, backgroundColor: colors.soft }]}
          />
          <Button
            disabled={!nextName}
            busy={busy}
            icon={create ? 'git-branch-outline' : 'checkmark'}
            onPress={() => (create ? fork(panel.turn, nextName) : rename(nextName))}
          >
            {create ? (zh ? '从这里开始' : 'Start here') : zh ? '保存' : 'Save'}
          </Button>
        </View>
      ) : (
        <>
          {!current.ended && (
            <MenuRow
              label={zh ? '从当前进度另开分支' : 'Branch from here'}
              icon="git-branch-outline"
              disabled={busy}
              onPress={() => setPanel({ kind: 'fork', turn: head })}
            />
          )}
          <MenuRow
            label={title.rename}
            icon="pencil-outline"
            disabled={busy}
            onPress={() => {
              setName(current.name);
              setPanel({ kind: 'rename' });
            }}
          />
          <MenuRow
            label={
              interactive
                ? zh
                  ? '从头开始'
                  : 'Start a new story'
                : zh
                  ? '从开头另建分支'
                  : 'Branch from the beginning'
            }
            icon="refresh-outline"
            last
            disabled={busy}
            onPress={restart}
          />
          <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 19, marginVertical: 12 }}>
            {interactive
              ? zh
                ? '每次选择都会自动保存。往上翻到以前的选择，点「改选」可另开分支。'
                : 'Every choice is saved. Scroll back to an earlier choice and tap “Revisit” to start a new branch.'
              : zh
                ? '续写会自动保存。回到之前的段落，点「新分支」可另开分支。'
                : 'Each passage is saved. Scroll back and tap “Branch” to start a new branch.'}
          </Text>
          {saves.map((item) => {
            const selected = item.id === current.id;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                disabled={busy}
                accessibilityState={{ selected }}
                onPress={() => (selected ? setPanel(null) : open(item.id))}
                style={({ pressed }) => [
                  s.save,
                  {
                    backgroundColor: selected ? colors.soft : 'transparent',
                    opacity: pressed ? 0.65 : 1,
                  },
                ]}
              >
                <View style={[s.row, { gap: 10 }]}>
                  <Text
                    style={{
                      color: selected ? colors.accent : colors.ink,
                      fontSize: 16,
                      fontWeight: '600',
                      flex: 1,
                    }}
                  >
                    {item.name}
                  </Text>
                  <Text style={{ color: colors.muted, fontSize: 12 }}>
                    {item.ended
                      ? zh
                        ? '已完结'
                        : 'Ended'
                      : item.number === 0
                        ? zh
                          ? '开篇'
                          : 'Opening'
                        : interactive
                          ? zh
                            ? '第 ' + item.number + ' 次选择'
                            : 'Choice ' + item.number
                          : zh
                            ? '已续写 ' + item.number + ' 次'
                            : 'Passage ' + item.number}
                  </Text>
                  <Icon
                    name={selected ? 'checkmark-circle' : 'chevron-forward'}
                    color={selected ? colors.accent : colors.muted}
                    size={19}
                  />
                </View>
                <Text
                  style={{ color: colors.muted, lineHeight: 20, fontSize: 14 }}
                  numberOfLines={2}
                >
                  {item.preview}
                </Text>
              </Pressable>
            );
          })}
        </>
      )}
      {!!error && (
        <Text style={{ color: colors.error, fontSize: 15, lineHeight: 22 }}>{error}</Text>
      )}
    </Sheet>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  input: { borderRadius: 12, paddingHorizontal: 14, minHeight: 48, fontSize: 16 },
  save: { borderRadius: 12, paddingVertical: 14, paddingHorizontal: 13, gap: 6 },
});
