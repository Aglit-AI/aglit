import Foundation
import React
import os.log

private let mobileStartupLog = OSLog(subsystem: "ai.aglit.mobile", category: "Startup")
private let mobileStartupStages: Set<String> = [
  "native-js-entry", "native-root-mounted", "native-keychain-restored",
  "native-device-trust-restored", "native-account-probe", "native-account-transfer",
  "native-account-restored", "native-bootstrap-finished", "native-webview-source-ready",
  "native-load-start", "native-load-end", "native-shell-visible", "native-document-error",
  "native-document-http-error", "native-document-timeout", "native-manual-retry",
  "native-recovery-requested", "native-recovery-exhausted", "native-renderer-terminated",
  "native-replacement-source-ready", "native-replacement-navigation-timeout",
  "document-script", "dom-content-loaded", "main-module-evaluated", "main-render-task-completed",
  "loading-interface", "loading-interface-finished", "restoring-account",
  "restoring-account-finished", "preparing-device-verification", "mini-computer-composer-mounted", "mini-computer-state",
  "first-usable-screen", "saved-chat-composer-mounted", "web-account-read", "web-device-roster",
  "web-account-handoff", "web-browser-session", "web-device-session", "web-chat-read",
  "web-foreground-chat-read", "web-foreground-chat-channel-ready", "web-foreground-chat-channel-fallback",
  "web-foreground-chat-headers", "still-loading", "startup-deadline",
  "web-startup-error", "web-startup-auto-retry", "web-manual-reload", "page-hide",
]

@objc(PushNotificationEnvironmentModule)
class PushNotificationEnvironmentModule: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    false
  }

  // Immutable native configuration distinguishes registered Dev shells from
  // older installations that share the same bundle ID and live Metro source.
  @objc
  func constantsToExport() -> [String: Any] {
    ["privateDevEnvironmentRegistration":
      Bundle.main.object(forInfoDictionaryKey: "AglitPrivateDevEnvironmentRegistration") ?? NSNull()]
  }

  @objc(recordMobileStartupTiming:metrics:)
  func recordMobileStartupTiming(_ stage: String, metrics: NSDictionary) {
    let bundleIdentifier = Bundle.main.bundleIdentifier
    guard (bundleIdentifier == "ai.aglit.mobile" || bundleIdentifier == "ai.aglit.mobile.staging"),
          mobileStartupStages.contains(stage) else {
      return
    }
    let keys = [
      "atMs", "phaseMs", "webMs", "ttfbMs", "htmlMs", "status", "code", "handoff", "generation",
      "requestMs", "headersMs", "responseMs", "gatewayMs", "gatewayAuthMs", "upstreamMs", "desktopMs",
    ]
    let values = keys.compactMap { key -> String? in
      guard let value = metrics[key] as? NSNumber, abs(value.doubleValue) <= 1_000_000 else {
        return nil
      }
      return "\(key)=\(value.intValue)"
    }
    os_log("AglitMobileStartup stage=%{public}@ %{public}@", log: mobileStartupLog, type: .default, stage, values.joined(separator: " "))
  }

  @objc
  func getAPNsEnvironment(
    _ resolve: RCTPromiseResolveBlock,
    rejecter reject: RCTPromiseRejectBlock
  ) {
    let value = Bundle.main.object(forInfoDictionaryKey: "AglitAPNsEnvironment") as? String
    if value == "development" || value == "production" {
      resolve(value)
      return
    }

    reject(
      "apns_environment_unavailable",
      "The signed APNs environment is unavailable from the application bundle.",
      nil
    )
  }
}
