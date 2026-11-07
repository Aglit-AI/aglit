import Foundation
import React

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
