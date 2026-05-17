import { View } from 'react-native';

import { FontAwesome6 } from '@expo/vector-icons';
import { MonitorSmartphone } from 'lucide-react-native';

type DevicePlatformBrandIconProps = {
  platform?: 'mac' | 'win' | 'linux';
  size?: number;
  color?: string;
};

export function DevicePlatformBrandIcon({
  platform,
  size = 17,
  color = '#7dd3fc',
}: DevicePlatformBrandIconProps) {
  const brandName =
    platform === 'mac'
      ? 'apple'
      : platform === 'win'
        ? 'windows'
        : platform === 'linux'
          ? 'linux'
          : null;

  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {brandName ? (
        <FontAwesome6 name={brandName} size={size} color={color} />
      ) : (
        <MonitorSmartphone size={size} color={color} strokeWidth={2.1} />
      )}
    </View>
  );
}
