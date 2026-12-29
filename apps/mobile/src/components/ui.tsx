import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  LayoutAnimation,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useApp } from '../context';
import { LibraryControllerContext } from '../library-controller';

// Lightweight top-level overlay portal so sheets never serialize behind UIKit Modals.
type OverlayStore = {
  set: (id: string, node: ReactNode) => void;
  remove: (id: string) => void;
  subscribe: (listener: () => void) => () => void;
  snapshot: () => [string, ReactNode][];
};

function createOverlayStore(): OverlayStore {
  const entries = new Map<string, ReactNode>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    set(id, node) {
      entries.set(id, node);
      notify();
    },
    remove(id) {
      if (entries.delete(id)) notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot() {
      return [...entries.entries()];
    },
  };
}

const OverlayContext = createContext<OverlayStore | null>(null);

export function OverlayProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<OverlayStore | null>(null);
  if (!storeRef.current) storeRef.current = createOverlayStore();
  const store = storeRef.current;
  const [nodes, setNodes] = useState<[string, ReactNode][]>([]);

  useEffect(
    () =>
      store.subscribe(() => {
        setNodes(store.snapshot());
      }),
    [store],
  );

  return (
    <OverlayContext.Provider value={store}>
      <View style={{ flex: 1 }}>
        {children}
        {nodes.length > 0 && (
          <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { zIndex: 100 }]}>
            {nodes.map(([id, node]) => (
              <View key={id} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
                {node}
              </View>
            ))}
          </View>
        )}
      </View>
    </OverlayContext.Provider>
  );
}

// Optional outside LibraryHost (for example the initial device loading screen).
function useLibraryBlocked() {
  const controller = useContext(LibraryControllerContext);
  const blocked = useRef(!!controller?.blocked);
  blocked.current = !!controller?.blocked;
  return blocked;
}

export type IconName = ComponentProps<typeof Ionicons>['name'];
export function Icon({
  name,
  size = 21,
  color,
}: {
  name: IconName;
  size?: number;
  color?: string;
}) {
  const { colors } = useApp();
  return (
    <Ionicons
      accessible={false}
      importantForAccessibility="no"
      name={name}
      size={size}
      color={color || colors.ink}
    />
  );
}
export function IconButton({
  icon,
  label,
  onPress,
  active = false,
  disabled = false,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useApp();
  const blocked = useLibraryBlocked();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || blocked.current, selected: active }}
      disabled={disabled || blocked.current}
      onPress={() => {
        if (!blocked.current) onPress();
      }}
      style={({ pressed }) => [
        styles.iconButton,
        {
          backgroundColor: active ? colors.soft : 'transparent',
          opacity: disabled ? 0.35 : pressed ? 0.55 : 1,
        },
      ]}
    >
      <Icon name={icon} color={active ? colors.accent : colors.ink} />
    </Pressable>
  );
}
export function Button({
  children,
  onPress,
  secondary = false,
  danger = false,
  busy = false,
  disabled = false,
  icon,
}: {
  children: string;
  onPress: () => void;
  secondary?: boolean;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  icon?: IconName;
}) {
  const { colors } = useApp();
  const blocked = useLibraryBlocked();
  const color = secondary ? (danger ? colors.error : colors.ink) : colors.background;
  return (
    <Pressable
      onPress={() => {
        if (!blocked.current) onPress();
      }}
      disabled={disabled || busy || blocked.current}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy || blocked.current }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: secondary ? colors.soft : danger ? colors.error : colors.accent,
          opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={color} />
      ) : icon ? (
        <Icon name={icon} color={color} size={18} />
      ) : null}
      <Text style={{ color, fontWeight: '600', fontSize: 15 }}>{children}</Text>
    </Pressable>
  );
}
export function Chip({
  children,
  active,
  onPress,
  disabled = false,
}: {
  children: string;
  active: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  const { colors } = useApp();
  const blocked = useLibraryBlocked();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled: disabled || blocked.current }}
      disabled={disabled || blocked.current}
      onPress={() => {
        if (!disabled && !blocked.current) onPress();
      }}
      style={[
        styles.chip,
        {
          backgroundColor: active ? colors.soft : 'transparent',
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Text
        style={{
          color: active ? colors.ink : colors.muted,
          fontSize: 13,
          fontWeight: active ? '600' : '400',
        }}
      >
        {children}
      </Text>
    </Pressable>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  const { colors } = useApp();
  return (
    <View style={styles.empty}>
      <Text style={[styles.subtitle, { color: colors.ink, textAlign: 'center' }]}>{title}</Text>
      {children}
    </View>
  );
}

export type SheetDetent = 'half' | 'full';

export type SheetProps = {
  tall?: boolean;
  title: string;
  visible: boolean;
  close: () => void;
  onShow?: () => void;
  onDismiss?: () => void;
  children: ReactNode;
  scrollRef?: ComponentProps<typeof ScrollView>['ref'];
  onScrollBeginDrag?: ComponentProps<typeof ScrollView>['onScrollBeginDrag'];
  scrollable?: boolean;
  /** 'dim' shows a light scrim; 'none' keeps the book page bright and unobscured. */
  backdrop?: 'dim' | 'none';
  /** Enables interactive half/full snapping when dragging the sheet header. */
  detents?: SheetDetent[];
  initialDetent?: SheetDetent;
  headerRight?: ReactNode;
  footer?: ReactNode;
  /** Allows touches outside the sheet to pass through instead of closing on tap. */
  passthroughBackdrop?: boolean;
};

export function Sheet(props: SheetProps) {
  const portal = useContext(OverlayContext);
  const id = useId();
  const blocked = useLibraryBlocked();
  const shown = props.visible && !blocked.current;
  const [mounted, setMounted] = useState(shown);

  useEffect(() => {
    if (shown) setMounted(true);
  }, [shown]);

  const handleExited = useCallback(() => {
    setMounted(false);
    props.onDismiss?.();
  }, [props.onDismiss]);

  const surface = mounted ? (
    <SheetSurface {...props} shown={shown} onExited={handleExited} />
  ) : null;

  useLayoutEffect(() => {
    if (!portal) return;
    if (surface) portal.set(id, surface);
    else portal.remove(id);
  }, [portal, id, surface]);

  useEffect(() => {
    if (!portal) return;
    return () => portal.remove(id);
  }, [portal, id]);

  if (portal) return null;
  return surface;
}

function SheetSurface({
  title,
  shown,
  close,
  onShow,
  onExited,
  children,
  tall = false,
  scrollRef,
  onScrollBeginDrag,
  scrollable = true,
  backdrop = 'dim',
  detents,
  initialDetent,
  headerRight,
  footer,
  passthroughBackdrop = false,
}: SheetProps & { shown: boolean; onExited: () => void }) {
  const { colors, t } = useApp();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const hasTwoDetents =
    Array.isArray(detents) && detents.includes('half') && detents.includes('full');
  const defaultDetent: SheetDetent = initialDetent ?? (tall ? 'full' : 'half');
  const [detent, setDetent] = useState<SheetDetent>(defaultDetent);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(60);
  const [footerHeight, setFooterHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState<number>();

  const slide = useRef(new Animated.Value(window.height)).current;
  const fade = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const onShowRef = useRef(onShow);
  onShowRef.current = onShow;
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (Platform.OS !== 'android' || !shown) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current();
      return true;
    });
    return () => back.remove();
  }, [shown]);
  const detentRef = useRef(detent);
  detentRef.current = detent;
  const hasTwoDetentsRef = useRef(hasTwoDetents);
  hasTwoDetentsRef.current = hasTwoDetents;

  useEffect(() => {
    if (shown) setDetent(defaultDetent);
  }, [shown, defaultDetent]);

  useEffect(() => {
    // Android uses adjustResize. Subtracting the IME height again would move
    // the note editor and search sheets off the top of a small display.
    if (Platform.OS === 'android') return;
    const subShow = Keyboard.addListener('keyboardWillShow', (event) => {
      const duration = event.duration || 220;
      LayoutAnimation.configureNext({
        duration,
        update: { type: LayoutAnimation.Types.keyboard },
      });
      setKeyboardHeight(event.endCoordinates.height);
    });
    const subHide = Keyboard.addListener('keyboardWillHide', (event) => {
      const duration = event.duration || 200;
      LayoutAnimation.configureNext({
        duration,
        update: { type: LayoutAnimation.Types.keyboard },
      });
      setKeyboardHeight(0);
    });
    return () => {
      subShow.remove();
      subHide.remove();
    };
  }, []);

  useEffect(() => {
    if (shown) {
      dragY.setValue(0);
      Animated.parallel([
        Animated.spring(slide, {
          toValue: 0,
          tension: 220,
          friction: 27,
          useNativeDriver: true,
        }),
        Animated.timing(fade, {
          toValue: 1,
          duration: 170,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) onShowRef.current?.();
      });
    } else {
      Keyboard.dismiss();
      Animated.parallel([
        Animated.timing(slide, {
          toValue: Math.max(360, window.height * 0.85),
          duration: 180,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(fade, {
          toValue: 0,
          duration: 150,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) onExitedRef.current();
      });
    }
  }, [shown, window.height, slide, fade, dragY]);

  const snapDetent = useCallback((next: SheetDetent) => {
    LayoutAnimation.configureNext({
      duration: 210,
      update: { type: LayoutAnimation.Types.easeInEaseOut },
    });
    setDetent(next);
  }, []);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, gesture) =>
        Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.2,
      onPanResponderMove: (_, gesture) => {
        if (gesture.dy >= 0) {
          dragY.setValue(gesture.dy);
        } else {
          // Gentle resistance when pulling upward to expand or over-drag.
          dragY.setValue(
            gesture.dy * (hasTwoDetentsRef.current && detentRef.current === 'half' ? 0.35 : 0.14),
          );
        }
      },
      onPanResponderRelease: (_, gesture) => {
        const current = detentRef.current;
        const twoDetents = hasTwoDetentsRef.current;
        if (twoDetents && current === 'half' && (gesture.dy < -42 || gesture.vy < -0.45)) {
          dragY.setValue(0);
          snapDetent('full');
          return;
        }
        if (twoDetents && current === 'full') {
          if (gesture.dy > 210 || gesture.vy > 1.35) {
            closeRef.current();
            return;
          }
          if (gesture.dy > 64 || gesture.vy > 0.45) {
            dragY.setValue(0);
            snapDetent('half');
            return;
          }
        } else if (gesture.dy > 80 || gesture.vy > 0.55) {
          closeRef.current();
          return;
        }
        Animated.spring(dragY, {
          toValue: 0,
          tension: 240,
          friction: 26,
          useNativeDriver: true,
        }).start();
      },
      onPanResponderTerminate: () => {
        Animated.spring(dragY, {
          toValue: 0,
          tension: 240,
          friction: 26,
          useNativeDriver: true,
        }).start();
      },
    }),
  ).current;

  const usableHeight = Math.max(220, window.height - keyboardHeight - insets.top - 12);
  const fullHeight = Math.min(usableHeight, Math.round(window.height * 0.9));
  const halfHeight = Math.min(usableHeight, Math.round(window.height * 0.55));
  const fixedHeight = hasTwoDetents
    ? detent === 'full'
      ? fullHeight
      : halfHeight
    : !scrollable
      ? Math.min(usableHeight, Math.round(window.height * (tall ? 0.88 : 0.72)))
      : undefined;
  const maxHeight =
    fixedHeight ?? Math.min(usableHeight, Math.round(window.height * (tall ? 0.88 : 0.76)));
  const bottomPad = keyboardHeight > 0 ? 6 : insets.bottom;
  const scrollLimit = Math.max(80, maxHeight - headerHeight - footerHeight - bottomPad);
  const scrollHeight =
    fixedHeight !== undefined ? scrollLimit : Math.min(contentHeight ?? scrollLimit, scrollLimit);
  const translateY = Animated.add(slide, dragY);

  return (
    <View
      pointerEvents={shown ? (passthroughBackdrop ? 'box-none' : 'auto') : 'none'}
      style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end' }]}
    >
      {!passthroughBackdrop && (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: backdrop === 'dim' ? '#00000030' : 'transparent',
              opacity: fade,
            },
          ]}
        >
          <Pressable
            accessibilityLabel={t('close')}
            onPress={close}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      )}
      <Animated.View
        style={{
          marginBottom: keyboardHeight,
          transform: [{ translateY }],
        }}
      >
        <View
          style={{
            backgroundColor: colors.surface,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            maxHeight,
            ...(fixedHeight !== undefined ? { height: fixedHeight } : {}),
            paddingBottom: bottomPad,
            borderTopWidth: backdrop === 'none' ? StyleSheet.hairlineWidth : 0,
            borderColor: colors.border,
            shadowColor: '#000000',
            shadowOffset: { width: 0, height: -4 },
            shadowOpacity: backdrop === 'none' ? 0.1 : 0.12,
            shadowRadius: 16,
            elevation: 12,
            overflow: 'hidden',
          }}
        >
          <View
            {...panResponder.panHandlers}
            onLayout={({ nativeEvent }) => {
              const h = nativeEvent.layout.height;
              if (h > 0) setHeaderHeight((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
            }}
          >
            <View style={{ alignItems: 'center', paddingTop: 9, paddingBottom: 2 }}>
              <View
                style={{
                  width: 36,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: colors.border,
                }}
              />
            </View>
            <View
              style={[
                styles.sheetHeader,
                { borderColor: colors.border, paddingTop: 4, paddingBottom: 10 },
              ]}
            >
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                style={[styles.subtitle, { color: colors.ink, flex: 1 }]}
              >
                {title}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                {headerRight}
                <IconButton icon="close" label={t('close')} onPress={close} />
              </View>
            </View>
          </View>
          {scrollable ? (
            <ScrollView
              ref={scrollRef}
              onScrollBeginDrag={onScrollBeginDrag}
              style={
                fixedHeight !== undefined
                  ? { flex: 1 }
                  : { height: scrollHeight, flexGrow: 0, flexShrink: 1 }
              }
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ padding: 20, gap: 18 }}
              onContentSizeChange={(_, h) => {
                if (Number.isFinite(h) && h >= 0)
                  setContentHeight((prev) =>
                    prev === undefined || Math.abs(prev - h) > 0.5 ? h : prev,
                  );
              }}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={{ flex: 1 }}>{children}</View>
          )}
          {!!footer && (
            <View
              onLayout={({ nativeEvent }) => {
                const h = nativeEvent.layout.height;
                if (h >= 0) setFooterHeight((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
              }}
              style={{ borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}
            >
              {footer}
            </View>
          )}
        </View>
      </Animated.View>
    </View>
  );
}

export function SearchBar({
  value,
  onChangeText,
  placeholder,
  label,
  editable = true,
  maxLength = 160,
  surface = 'background',
}: {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  label?: string;
  editable?: boolean;
  maxLength?: number;
  surface?: 'background' | 'surface';
}) {
  const { colors } = useApp();
  return (
    <View
      style={{
        height: 40,
        borderRadius: 11,
        backgroundColor: surface === 'surface' ? colors.surface : colors.background,
        borderWidth: surface === 'surface' ? StyleSheet.hairlineWidth : 0,
        borderColor: colors.border,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        gap: 8,
      }}
    >
      <Icon name="search-outline" size={16} color={colors.muted} />
      <TextInput
        accessibilityLabel={label || placeholder}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        editable={editable}
        maxLength={maxLength}
        autoCorrect={false}
        returnKeyType="search"
        style={{ flex: 1, color: colors.ink, fontSize: 14, paddingVertical: 0 }}
      />
      {!!value && (
        <Pressable hitSlop={8} onPress={() => onChangeText('')}>
          <Icon name="close-circle" size={16} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

export function MenuRow({
  icon,
  label,
  value,
  danger = false,
  disabled = false,
  last = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  value?: string;
  danger?: boolean;
  disabled?: boolean;
  last?: boolean;
  onPress: () => void;
}) {
  const { colors } = useApp();
  const blocked = useLibraryBlocked();
  const tint = danger ? colors.error : colors.ink;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || blocked.current}
      onPress={() => {
        if (!disabled && !blocked.current) onPress();
      }}
      style={({ pressed }) => ({
        minHeight: 50,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
        borderColor: colors.border,
        opacity: disabled ? 0.4 : pressed ? 0.55 : 1,
      })}
    >
      <Icon name={icon} size={19} color={danger ? colors.error : colors.muted} />
      <Text style={{ flex: 1, color: tint, fontSize: 15.5 }}>{label}</Text>
      {!!value && <Text style={{ color: colors.muted, fontSize: 13 }}>{value}</Text>}
      {!danger && <Icon name="chevron-forward" size={15} color={colors.muted} />}
    </Pressable>
  );
}

export function SectionLabel({ children }: { children: string }) {
  const { colors } = useApp();
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: colors.muted,
        fontSize: 12,
        fontWeight: '600',
        marginTop: 14,
      }}
    >
      {children}
    </Text>
  );
}
export const styles = StyleSheet.create({
  page: { paddingHorizontal: 22, paddingTop: 16, paddingBottom: 30, gap: 16 },
  title: { fontSize: 26, fontWeight: '700', letterSpacing: -0.3 },
  subtitle: { fontSize: 18, fontWeight: '600', letterSpacing: -0.3 },
  description: { fontSize: 14, lineHeight: 22 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  button: {
    minHeight: 46,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  chip: {
    minHeight: 40,
    borderRadius: 20,
    paddingHorizontal: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { alignItems: 'center', gap: 16, padding: 30, paddingVertical: 54 },
  sheetHeader: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  input: {
    minHeight: 46,
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: 15,
    paddingVertical: 11,
    fontSize: 15,
  },
});
