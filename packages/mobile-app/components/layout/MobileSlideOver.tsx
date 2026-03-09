import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, TouchableWithoutFeedback, View } from 'react-native';

const SLIDE_OVER_ANIMATION_DURATION_MS = 240;

type SlideOverSide = 'left' | 'right' | 'bottom';

type MobileSlideOverProps = {
  visible: boolean;
  onClose: () => void;
  side: SlideOverSide;
  width?: number;
  height?: number;
  scrimColor?: string;
  panelBaseStyle: any;
  scrimStyle: any;
  children: ReactNode;
};

export function MobileSlideOver({
  visible,
  onClose,
  side,
  width = 320,
  height = 360,
  scrimColor = 'rgba(2, 12, 32, 0.75)',
  panelBaseStyle,
  scrimStyle,
  children,
}: MobileSlideOverProps) {
  const [rendered, setRendered] = useState(visible);
  const progressRef = useRef(new Animated.Value(visible ? 0 : 1));
  const progress = progressRef.current;

  useEffect(() => {
    if (visible) {
      setRendered(true);
    }
    Animated.timing(progress, {
      toValue: visible ? 0 : 1,
      duration: SLIDE_OVER_ANIMATION_DURATION_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !visible) {
        setRendered(false);
      }
    });
  }, [progress, visible]);

  if (!rendered) {
    return null;
  }

  const scrimOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.55, 0],
  });

  const panelTransform = (() => {
    if (side === 'left') {
      return [
        {
          translateX: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [0, -width],
          }),
        },
      ];
    }
    if (side === 'right') {
      return [
        {
          translateX: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [0, width],
          }),
        },
      ];
    }
    return [
      {
        translateY: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [0, height],
        }),
      },
    ];
  })();

  const panelStyle = [
    panelBaseStyle,
    side === 'bottom'
      ? { left: 0, right: 0, bottom: 0, height }
      : side === 'left'
        ? { left: 0, top: 0, bottom: 0, width }
        : { right: 0, top: 0, bottom: 0, width },
  ];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={visible ? 'box-none' : 'none'}>
      <TouchableWithoutFeedback onPress={onClose}>
        <Animated.View
          pointerEvents={visible ? 'auto' : 'none'}
          style={[
            scrimStyle,
            {
              backgroundColor: scrimColor,
              opacity: scrimOpacity,
            },
          ]}
        />
      </TouchableWithoutFeedback>
      <Animated.View style={[panelStyle, { transform: panelTransform }]}>{children}</Animated.View>
    </View>
  );
}
