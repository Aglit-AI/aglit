import { requireMobileNativeComponent } from './mobileNativeComponent';
import React, { useCallback, useState, type ReactNode } from 'react';
import {
  Platform,
  StyleSheet,
  UIManager,
  View,
  type NativeSyntheticEvent,
  type ViewProps,
  type ViewStyle,
} from 'react-native';

type Viewport = {
  x: number;
  y: number;
  width: number;
  height: number;
  containerWidth: number;
  containerHeight: number;
};

const NativeViewport =
  Platform.OS === 'ios' &&
  Number.parseFloat(String(Platform.Version)) >= 27.1 &&
  UIManager.getViewManagerConfig('AglitAdaptiveViewport')
    ? requireMobileNativeComponent<ViewProps & {
        onViewportChange: (event: NativeSyntheticEvent<Viewport>) => void;
      }>('AglitAdaptiveViewport')
    : null;

/** Resize content in place; a fold must not recreate a chat, draft or native runtime. */
export function MobileAdaptiveViewport({ children }: { children: ReactNode }): React.JSX.Element {
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const handleViewportChange = useCallback((event: NativeSyntheticEvent<Viewport>) => {
    const next = event.nativeEvent;
    setViewport(previous =>
      previous &&
      previous.x === next.x && previous.y === next.y &&
      previous.width === next.width && previous.height === next.height &&
      previous.containerWidth === next.containerWidth &&
      previous.containerHeight === next.containerHeight
        ? previous
        : next
    );
  }, []);
  if (!NativeViewport) return <>{children}</>;

  const contentStyle: ViewStyle =
    viewport && viewport.containerWidth > 0 && viewport.containerHeight > 0 &&
    (viewport.x !== 0 || viewport.y !== 0 ||
      viewport.width !== viewport.containerWidth || viewport.height !== viewport.containerHeight)
      ? {
          position: 'absolute',
          // Percentages also follow the host during the native-to-JS resize notification.
          left: `${(viewport.x / viewport.containerWidth) * 100}%`,
          top: `${(viewport.y / viewport.containerHeight) * 100}%`,
          width: `${(viewport.width / viewport.containerWidth) * 100}%`,
          height: `${(viewport.height / viewport.containerHeight) * 100}%`,
          overflow: 'hidden',
        }
      : styles.fill;

  return (
    <View style={styles.fill}>
      <NativeViewport
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
        accessible={false}
        onViewportChange={handleViewportChange}
      />
      <View style={contentStyle}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
