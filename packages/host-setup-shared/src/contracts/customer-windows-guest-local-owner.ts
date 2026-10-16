/** Protocol only. The guest runtime alone authenticates native ownership. */
export interface CustomerWindowsGuestLocalOwner {
  kind:'customer-windows-local-guest-owner-v1';
  installationId:string;
  hostBinding:string;
  vmId:string;
  guestSid:string;
  guestHardwareId:string;
  enrollmentRevision:string;
}
