import Foundation
import React

@objc(PushNotificationEnvironmentModule)
class PushNotificationEnvironmentModule: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    false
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
