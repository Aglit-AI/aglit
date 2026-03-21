import { MobileAccountSettingsDrawer } from './MobileAccountSettingsDrawer';
import { MobileChatHistoryDrawer } from './MobileChatHistoryDrawer';
import { MobileInfoWebDialog } from './MobileInfoWebDialog';
import { MobileAnywhereAccessDialog } from './MobileAnywhereAccessDialog';
import { MobileApprovalsDialog } from './MobileApprovalsDialog';
import { MobileChatLandingPickerDialog } from './MobileChatLandingPickerDialog';
import { MobileRemoteDevicePickerDialog } from './MobileRemoteDevicePickerDialog';
import { MobileStopAllConfirmDialog } from './MobileStopAllConfirmDialog';

export function MobileDialogs() {
  return (
    <>
      <MobileChatHistoryDrawer />
      <MobileChatLandingPickerDialog />
      <MobileAccountSettingsDrawer />
      <MobileStopAllConfirmDialog />
      <MobileRemoteDevicePickerDialog />
      <MobileApprovalsDialog />
      <MobileAnywhereAccessDialog />
      <MobileInfoWebDialog />
    </>
  );
}
