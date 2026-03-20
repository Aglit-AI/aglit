import { Text, TouchableOpacity, View } from 'react-native';

import type { TypedTFunction } from '../../i18n';

type MobileSelectedComputerFooterProps = {
  styles: Record<string, any>;
  t: TypedTFunction;
  hasPersistentComputerFooter: boolean;
  currentComputerName: string | null;
  canSwitchComputers: boolean;
  onSwitchComputers: () => void;
  maxWidth?: number;
};

export function MobileSelectedComputerFooter({
  styles,
  t,
  hasPersistentComputerFooter,
  currentComputerName,
  canSwitchComputers,
  onSwitchComputers,
  maxWidth,
}: MobileSelectedComputerFooterProps) {
  if (!hasPersistentComputerFooter) {
    return null;
  }

  return (
    <View style={styles.homeSelectedComputerFooterContainer}>
      <View
        style={[styles.homeSelectedComputerRow, typeof maxWidth === 'number' ? { maxWidth } : null]}
      >
        {currentComputerName ? (
          <View style={styles.homeSelectedComputerMeta}>
            <Text style={styles.homeSelectedComputerLabel} numberOfLines={1}>
              {t('mobileApp.computer.selected', { name: currentComputerName })}
            </Text>
          </View>
        ) : null}
        {canSwitchComputers ? (
          <TouchableOpacity onPress={onSwitchComputers}>
            <Text style={styles.homeSelectedComputerSwitchLink}>
              {t('mobileApp.computer.tapToSwitch')}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
}
