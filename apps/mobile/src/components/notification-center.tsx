import { useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, Switch, Text, View } from 'react-native';
import { type InboxItem, type Preferences } from '@/api-client/outreach';
import { useAccount, refreshAccount } from '../adapters/account';
import { useApp } from '../context';
import { useInbox, usePush } from './push-host';
import { Button, Empty, Icon, IconButton, MenuRow, SectionLabel, styles } from './ui';

export function NotificationBell({ disabled }: { disabled: boolean }) {
  const { t, colors } = useApp();
  const push = usePush();
  const { data } = useInbox();
  if (!data?.enabled && !data?.unread) return null;
  return (
    <View>
      <IconButton
        icon="notifications-outline"
        disabled={disabled}
        label={t('notifications') + (data.unread ? ' · ' + data.unread : '')}
        onPress={push.inbox}
      />
      {data.unread > 0 && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 5,
            right: 3,
            minWidth: 16,
            paddingHorizontal: 4,
            backgroundColor: colors.accent,
            borderRadius: 10,
            alignItems: 'center',
          }}
        >
          <Text
            style={{ color: colors.background, fontWeight: '700', fontSize: 11, lineHeight: 16 }}
          >
            {data.unread > 99 ? '99+' : data.unread}
          </Text>
        </View>
      )}
    </View>
  );
}

export function NotificationEntry() {
  const { t, colors, preferences } = useApp();
  const push = usePush();
  const { data } = useInbox();
  return (
    <View style={{ borderRadius: 16, paddingHorizontal: 16, backgroundColor: colors.surface }}>
      <MenuRow
        icon="notifications-outline"
        label={t('notifications')}
        onPress={push.inbox}
        last
        value={
          data?.unread
            ? data.unread + (preferences.locale === 'zh-CN' ? ' 条未读' : ' unread')
            : undefined
        }
      />
    </View>
  );
}

function NotificationSettings() {
  const { preferences, colors } = useApp();
  const push = usePush();
  const { data, permission, deviceError, pending } = useInbox();
  if (!data) return null;
  const zh = preferences.locale === 'zh-CN';
  const options: [keyof Preferences, string][] = [
    ['push', zh ? '设备推送' : 'Push notifications'],
    ['preview', zh ? '显示消息预览' : 'Show notification previews'],
    ['inbox', zh ? '站内消息' : 'In-app messages'],
    ['email', zh ? '电子邮件' : 'Email'],
    ['reading', zh ? '阅读提醒' : 'Reading reminders'],
    ['story', zh ? '互动小说与 AI 续写' : 'Stories and AI continuations'],
    ['account', zh ? '账号与服务' : 'Account & service'],
    ['marketing', zh ? '活动与推荐' : 'Events & recommendations'],
  ];
  return (
    <View style={{ gap: 8 }}>
      {options.map(([key, label]) => (
        <View key={key}>
          {key === 'reading' && <SectionLabel>{zh ? '消息类别' : 'Categories'}</SectionLabel>}
          <View style={[styles.spread, { minHeight: 48 }]}>
            <Text style={{ color: colors.ink, flex: 1, fontSize: 15 }}>{label}</Text>
            <Switch
              value={data.preferences[key]}
              accessibilityLabel={label}
              trackColor={{ true: colors.accent, false: colors.border }}
              disabled={pending || (!data.enabled && key === 'push' && !data.preferences.push)}
              onValueChange={(value) => void push.update({ [key]: value })}
            />
          </View>
        </View>
      ))}
      <Text style={{ color: colors.muted, lineHeight: 20, fontSize: 13 }}>
        {zh
          ? '这些偏好应用于当前账号。设备通知仍受系统权限和勿扰模式控制。'
          : 'These choices apply to your account. Device permissions and Do Not Disturb also apply.'}
      </Text>
      {data.enabled &&
        data.preferences.push &&
        (deviceError || permission !== 'granted' || !data.registered) && (
          <Button secondary disabled={pending} onPress={() => void push.enable()}>
            {permission === 'denied'
              ? zh
                ? '前往系统设置'
                : 'Open system settings'
              : permission === 'granted'
                ? zh
                  ? '重新登记此设备'
                  : 'Register this device'
                : zh
                  ? '允许此设备接收通知'
                  : 'Allow notifications on this device'}
          </Button>
        )}
    </View>
  );
}

function Message({ item }: { item: InboxItem }) {
  const { preferences, colors, t } = useApp();
  const zh = preferences.locale === 'zh-CN';
  const push = usePush();
  const [expanded, setExpanded] = useState(false);
  const [opening, setOpening] = useState(false);
  const remove = () =>
    Alert.alert(zh ? '删除这条消息？' : 'Delete this message?', '', [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('delete'),
        style: 'destructive',
        onPress: () => void push.send({ op: 'delete', id: item.deliveryId }),
      },
    ]);
  return (
    <View
      style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 16, gap: 14 }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => {
          if (!expanded && !item.readAt) void push.send({ op: 'read', id: item.deliveryId });
          setExpanded(!expanded);
        }}
        style={{ gap: 8 }}
      >
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          {!item.readAt && (
            <View
              accessibilityLabel={zh ? '未读' : 'Unread'}
              style={{ height: 8, width: 8, borderRadius: 4, backgroundColor: colors.accent }}
            />
          )}
          <Text
            style={{
              color: colors.ink,
              fontSize: 17,
              fontWeight: item.readAt ? '500' : '700',
              flex: 1,
            }}
          >
            {item.title}
          </Text>
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.muted} />
        </View>
        <Text
          style={{ fontSize: 15, lineHeight: 23, color: colors.ink }}
          numberOfLines={expanded ? undefined : 2}
        >
          {item.body}
        </Text>
        <Text style={{ fontSize: 12, color: colors.muted }}>
          {new Date(item.createdAt).toLocaleString(preferences.locale, {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
        </Text>
      </Pressable>
      {expanded && (
        <View style={styles.spread}>
          <IconButton
            icon="trash-outline"
            label={t('delete')}
            disabled={opening}
            onPress={remove}
          />
          <Button
            secondary
            busy={opening}
            onPress={() => {
              setOpening(true);
              void push.open(item.deliveryId).finally(() => setOpening(false));
            }}
          >
            {item.ctaLabel || (zh ? '查看详情' : 'Open')}
          </Button>
        </View>
      )}
    </View>
  );
}

export function NotificationCenter({ settings }: { settings: boolean }) {
  const { preferences, colors, t, openAccount } = useApp();
  const zh = preferences.locale === 'zh-CN';
  const push = usePush();
  const account = useAccount();
  const { data, deviceError, error } = useInbox();
  const [expanded, setExpanded] = useState(settings);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = (cursor?: string) => {
    if (refreshing) return;
    setRefreshing(true);
    const request = cursor
      ? push.send({ op: 'snapshot', cursor })
      : !account.verified
        ? refreshAccount()
        : push.resume();
    void request.finally(() => setRefreshing(false));
  };
  if (account.loading || account.busy) return <ActivityIndicator color={colors.accent} />;
  if (!account.session)
    return (
      <Empty
        title={
          zh ? '登录后查看消息和管理通知' : 'Sign in to read messages and manage notifications'
        }
      >
        <Button onPress={openAccount}>{zh ? '前往登录' : 'Sign in'}</Button>
      </Empty>
    );
  if (!account.verified || (!data && error))
    return (
      <Empty title={zh ? '暂时无法载入消息' : 'Inbox unavailable'}>
        <Button onPress={() => refresh()} busy={refreshing}>
          {t('retry')}
        </Button>
      </Empty>
    );
  if (!data) return <ActivityIndicator color={colors.accent} />;
  const unavailable = error
    ? zh
      ? '消息同步失败，请重试'
      : 'Unable to sync messages. Please retry.'
    : !data.enabled
      ? zh
        ? '设备推送暂未开启'
        : 'Push notifications are unavailable'
      : deviceError
        ? zh
          ? '设备推送暂不可用，仍可查看站内消息。'
          : 'Push unavailable. You can still read messages here.'
        : null;
  return (
    <FlatList
      data={data.messages}
      keyExtractor={(item) => item.deliveryId}
      contentContainerStyle={[styles.page, { gap: 0 }]}
      onRefresh={() => refresh()}
      refreshing={refreshing}
      ListHeaderComponent={
        <View style={{ gap: 14 }}>
          {unavailable && (
            <View style={{ gap: 10 }}>
              <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 22 }}>
                {unavailable}
              </Text>
              {(error || deviceError) && (
                <Button secondary busy={refreshing} onPress={() => refresh()}>
                  {t('retry')}
                </Button>
              )}
            </View>
          )}
          <View
            style={{
              borderRadius: 16,
              paddingHorizontal: 16,
              paddingBottom: expanded ? 16 : 0,
              backgroundColor: colors.surface,
            }}
          >
            <MenuRow
              icon="options-outline"
              label={zh ? '通知设置' : 'Notification settings'}
              value={expanded ? (zh ? '收起' : 'Hide') : undefined}
              last={!expanded}
              onPress={() => setExpanded(!expanded)}
            />
            {expanded && <NotificationSettings />}
          </View>
          <View style={styles.spread}>
            <Text style={{ color: colors.ink, fontSize: 16, fontWeight: '600' }}>
              {zh ? '站内消息' : 'Messages'}
              {data.unread ? ' · ' + data.unread : ''}
            </Text>
            {!!data.unread && (
              <Pressable
                accessibilityRole="button"
                hitSlop={10}
                onPress={() => void push.send({ op: 'readAll' })}
              >
                <Text style={{ color: colors.accent, fontWeight: '600' }}>
                  {zh ? '全部已读' : 'Mark all as read'}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      }
      ListEmptyComponent={<Empty title={zh ? '暂无消息' : 'No messages yet'} />}
      ListFooterComponent={
        data.cursor ? (
          <Button secondary busy={refreshing} onPress={() => refresh(data.cursor!)}>
            {zh ? '更早的消息' : 'Earlier messages'}
          </Button>
        ) : undefined
      }
      renderItem={({ item }) => <Message item={item} />}
    />
  );
}
