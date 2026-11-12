type BillingContainer = {
  ReactNativeWebView?: unknown;
  __AGLIT_MOBILE_CLIENT__?: boolean;
  electronAPI?: { customerHost?: unknown };
};

/** Presentation only; account entitlement and authorization stay server-owned. */
export function supportsBillingPresentation(container: BillingContainer | undefined = typeof window === 'undefined' ? undefined : window as BillingContainer): boolean {
  return !container?.ReactNativeWebView && container?.__AGLIT_MOBILE_CLIENT__ !== true && !container?.electronAPI?.customerHost;
}
