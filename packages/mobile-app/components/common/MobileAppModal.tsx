import React from 'react';
import {
  Modal as ReactNativeModal,
  Platform,
  type ModalProps as ReactNativeModalProps,
} from 'react-native';
import { MobileAdaptiveViewport } from './MobileAdaptiveViewport';

type MobileAppModalProps = ReactNativeModalProps & {
  landscapeOnly?: boolean;
};

const ALL_SUPPORTED_ORIENTATIONS: NonNullable<ReactNativeModalProps['supportedOrientations']> = [
  'portrait',
  'portrait-upside-down',
  'landscape',
  'landscape-left',
  'landscape-right',
];

const LANDSCAPE_SUPPORTED_ORIENTATIONS: NonNullable<
  ReactNativeModalProps['supportedOrientations']
> = ['landscape', 'landscape-left', 'landscape-right'];

export function MobileAppModal({
  transparent,
  presentationStyle,
  supportedOrientations,
  landscapeOnly = false,
  children,
  ...rest
}: MobileAppModalProps): React.JSX.Element {
  const resolvedSupportedOrientations =
    supportedOrientations ??
    (landscapeOnly ? LANDSCAPE_SUPPORTED_ORIENTATIONS : ALL_SUPPORTED_ORIENTATIONS);
  const resolvedPresentationStyle =
    presentationStyle ??
    (Platform.OS === 'ios' ? (transparent ? 'overFullScreen' : 'fullScreen') : undefined);

  return (
    <ReactNativeModal
      transparent={transparent}
      presentationStyle={resolvedPresentationStyle}
      supportedOrientations={resolvedSupportedOrientations}
      {...rest}
    >
      {transparent ? children : <MobileAdaptiveViewport>{children}</MobileAdaptiveViewport>}
    </ReactNativeModal>
  );
}
