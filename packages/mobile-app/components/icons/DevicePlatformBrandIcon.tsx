import Svg, { Path } from 'react-native-svg';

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
  if (platform === 'mac') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path
          d="M16.6 2.2c.1 1.2-.4 2.4-1.1 3.3-.8.9-2 1.6-3.1 1.5-.1-1.2.4-2.3 1.1-3.1.8-.9 2.1-1.6 3.1-1.7ZM20.2 17.4c-.5 1.2-.8 1.8-1.5 2.9-1 1.5-2.4 3.4-4.1 3.4-1.5 0-1.9-1-3.9-1s-2.5 1-4 1c-1.7 0-3-1.7-4-3.2-2.8-4.3-3.1-9.4-1.4-12.1 1.2-1.9 3-3 4.8-3 1.9 0 3 1 4.6 1 1.5 0 2.5-1 4.7-1 1.7 0 3.5.9 4.7 2.5-4.1 2.2-3.4 8.1.1 9.5Z"
          fill={color}
        />
      </Svg>
    );
  }

  if (platform === 'win') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path d="M2.5 4.9 10.4 3.8v7.6H2.5V4.9Z" fill={color} />
        <Path d="M11.5 3.6 21.5 2.1v9.3h-10V3.6Z" fill={color} />
        <Path d="M2.5 12.6h7.9v7.6l-7.9-1.1v-6.5Z" fill={color} />
        <Path d="M11.5 12.6h10v9.3l-10-1.4v-7.9Z" fill={color} />
      </Svg>
    );
  }

  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4.5 5.5A2.5 2.5 0 0 1 7 3h10a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 17 16H7a2.5 2.5 0 0 1-2.5-2.5v-8Zm5 13.5h5l.4 2H9.1l.4-2ZM8 22h8"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
