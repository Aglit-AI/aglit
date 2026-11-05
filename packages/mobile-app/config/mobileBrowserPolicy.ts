import { NativeModules, Platform } from 'react-native';

// Old installed binaries keep their unrestricted configuration during JS refresh.
export const mobileAppBoundDomains = Platform.OS === 'ios' &&
  NativeModules.MobileVitreModule?.appBoundDomains === true;
