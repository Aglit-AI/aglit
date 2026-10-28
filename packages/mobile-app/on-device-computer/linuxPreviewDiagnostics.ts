import { NativeModules } from 'react-native';

/** Local development preview only; never log account/provider material. */
export function linuxPreviewDiagnostic(stage: string) {
  if (NativeModules.MobileLinuxModule?.available) NativeModules.MobileLinuxModule.recordDiagnostic(stage);
}
