import Foundation
import AppKit

struct ApplicationInfo: Codable {
  let name: String
  let bundleId: String?
  let processId: Int
  let active: Bool
  let hidden: Bool
  let activationPolicy: String

  init(application: NSRunningApplication) {
    self.name = application.localizedName
      ?? application.bundleURL?.lastPathComponent
      ?? application.executableURL?.lastPathComponent
      ?? "Unknown"
    self.bundleId = application.bundleIdentifier
    self.processId = Int(application.processIdentifier)
    self.active = application.isActive
    self.hidden = application.isHidden

    switch application.activationPolicy {
    case .regular:
      self.activationPolicy = "regular"
    case .accessory:
      self.activationPolicy = "accessory"
    case .prohibited:
      self.activationPolicy = "prohibited"
    @unknown default:
      self.activationPolicy = "unknown"
    }
  }
}

let runningApps = NSWorkspace.shared.runningApplications
  .filter { $0.activationPolicy != .prohibited }
  .map { ApplicationInfo(application: $0) }

let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted, .sortedKeys]

do {
  let data = try encoder.encode(runningApps)
  if let json = String(data: data, encoding: .utf8) {
    print(json)
  } else {
    throw NSError(domain: "AglitMacHelpers", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to encode JSON as UTF-8 string"])
  }
} catch {
  fputs("Failed to enumerate applications: \(error)\n", stderr)
  exit(1)
}
