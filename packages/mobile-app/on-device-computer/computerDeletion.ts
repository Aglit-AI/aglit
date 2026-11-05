import { NativeModules, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { LinuxComputer } from './linuxComputer';
import { retireLocalComputer } from './localHost';
import { settleComputerRecords } from './computerStorage';
import type { LocalComputerRef } from './computerRegistry';
import { userFiles } from './userFiles';

const browser = () => Platform.OS === 'ios' ? NativeModules.MobileVitreModule : NativeModules.MobileBrowserModule;
export function mobileComputerDeletionAvailable() {
  return Platform.OS !== 'web' && typeof browser()?.deleteProfiles === 'function' &&
    (Platform.OS !== 'ios' || typeof NativeModules.MobileUserFilesModule?.deleteScope === 'function') && LinuxComputer.supportsMultipleComputers;
}
export async function deleteMobileComputer(plan: { ref: LocalComputerRef; cacheKey: string; deviceId: string | null; profiles: string[] }) {
  if (!mobileComputerDeletionAvailable()) throw new Error('Update Aglit to delete local employees and their computer data');
  await retireLocalComputer(plan.cacheKey);
  await settleComputerRecords(plan.cacheKey).catch(() => {}); // Revoked late saves cannot resurrect the directory.
  if (plan.deviceId) {
    await LinuxComputer.delete(plan.ref.accountNamespace, plan.deviceId);
    if (Platform.OS === 'ios') await userFiles.delete(plan.deviceId);
  }
  if (plan.profiles.length) {
    if (!plan.deviceId) throw new Error('Saved browser ownership is missing; computer data was preserved');
    await browser().deleteProfiles(plan.deviceId, plan.profiles);
  }
  for (const notification of await Notifications.getAllScheduledNotificationsAsync()) {
    const data = notification.content.data;
    if (data.aglitLocalTask === true && data.accountNamespace === plan.ref.accountNamespace && data.computerId === plan.ref.id)
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
  }
  for (const notification of await Notifications.getPresentedNotificationsAsync()) {
    const data = notification.request.content.data;
    if (data.aglitLocalTask === true && data.accountNamespace === plan.ref.accountNamespace && data.computerId === plan.ref.id)
      await Notifications.dismissNotificationAsync(notification.request.identifier);
  }
}
