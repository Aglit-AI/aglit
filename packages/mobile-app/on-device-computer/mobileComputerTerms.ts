import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { mobileComputerTerms } from '../../host-setup-shared/src/contracts/mobile-computer-terms';

const KEY = 'aglit_mobile_computer_terms_v1';
export async function hasAcceptedMobileComputerTerms(): Promise<boolean> {
  const saved = Platform.OS === 'web' ? localStorage.getItem(KEY) : await SecureStore.getItemAsync(KEY);
  if (!saved) return false;
  try {
    const receipt = JSON.parse(saved);
    return receipt !== null && typeof receipt === 'object' && !Array.isArray(receipt)
      && Object.keys(receipt).sort().join(',') === 'acceptedAt,version'
      && receipt.version === mobileComputerTerms.version
      && Number.isSafeInteger(receipt.acceptedAt) && receipt.acceptedAt > 0;
  } catch { return false; }
}
export async function acceptMobileComputerTerms(accepted: boolean): Promise<void> {
  if (accepted !== true) throw new Error('Accept the Terms of Service before continuing.');
  const receipt = JSON.stringify({ version: mobileComputerTerms.version, acceptedAt: Date.now() });
  if (Platform.OS === 'web') localStorage.setItem(KEY, receipt);
  else await SecureStore.setItemAsync(KEY, receipt, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}
export async function requireMobileComputerTerms(): Promise<void> {
  if (!await hasAcceptedMobileComputerTerms()) throw new Error('Accept the current mobile computer terms before opening your computer.');
}
