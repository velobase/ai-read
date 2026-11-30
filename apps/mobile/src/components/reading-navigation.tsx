import { View } from 'react-native';
import { useApp, type Preferences } from '../context';
import { Chip } from './ui';

/** Single-row reading transition picker: curl, slide, instant, or continuous scroll. */
export function ReadingNavigation({
  onChange,
}: {
  onChange?: (change: Partial<Pick<Preferences, 'turnMode' | 'pageEffect' | 'scrollFlow'>>) => void;
} = {}) {
  const { preferences: prefs, patch, t } = useApp();
  const change = onChange || patch;
  return (
    <View
      accessibilityLabel={t('navigation')}
      style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}
    >
      {(['curl', 'slide', 'none'] as const).map((pageEffect) => (
        <Chip
          key={pageEffect}
          active={prefs.turnMode === 'paged' && prefs.pageEffect === pageEffect}
          onPress={() => change({ turnMode: 'paged', pageEffect })}
        >
          {t(pageEffect)}
        </Chip>
      ))}
      <Chip
        active={prefs.turnMode === 'scroll'}
        onPress={() => change({ turnMode: 'scroll', scrollFlow: 'continuous' })}
      >
        {t('scrollMode')}
      </Chip>
    </View>
  );
}
