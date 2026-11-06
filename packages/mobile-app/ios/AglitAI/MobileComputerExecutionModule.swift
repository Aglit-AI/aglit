import React
import UIKit
import Darwin

@objc(MobileComputerExecutionModule)
final class MobileComputerExecutionModule: RCTEventEmitter {
  static weak var current: MobileComputerExecutionModule?
  static let stateChangedNotification = Notification.Name("AglitMobileComputerExecutionStateChanged")
  private let epoch = UUID().uuidString
  private var revision = 0
  override init() { super.init(); Self.current = self }
  deinit {
    let notification = Self.stateChangedNotification
    DispatchQueue.main.async { NotificationCenter.default.post(name: notification, object: nil) }
  }
  private var executionController: MobileComputerExecutionController?
  private var observing = false
  private var invalidated = false

  private let syncFileQueue = DispatchQueue(label: "ai.aglit.folder-sync.files")
  /** Same-directory POSIX replacement, confined to app-owned sync storage. */
  @objc func replaceSyncFile(_ source: String, target: String, resolver resolve: @escaping RCTPromiseResolveBlock,
                            rejecter reject: @escaping RCTPromiseRejectBlock) {
    syncFileQueue.async {
      do {
        let originalDocuments = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: false).standardizedFileURL
        let documents = originalDocuments.resolvingSymlinksInPath().standardizedFileURL
        func checked(_ value: String, existing: Bool) throws -> URL {
          guard let url = URL(string: value), url.isFileURL else { throw NSError(domain: "FolderSync", code: 1) }
          let input = url.standardizedFileURL
          let prefix = input.path.hasPrefix(originalDocuments.path + "/") ? originalDocuments.path + "/" : documents.path + "/"
          guard input.path.hasPrefix(prefix) else { throw NSError(domain: "FolderSync", code: 2) }
          let relative = String(input.path.dropFirst(prefix.count))
          let file = documents.appendingPathComponent(relative).standardizedFileURL
          guard relative.range(of: "^on-device-computer/folder-sync/.+|^on-device-computers/[a-f0-9]{64}/(?:legacy|[a-f0-9-]{36})/folder-sync/.+", options: .regularExpression) != nil,
                file.deletingLastPathComponent().resolvingSymlinksInPath().path == file.deletingLastPathComponent().path else { throw NSError(domain: "FolderSync", code: 3) }
          if existing || FileManager.default.fileExists(atPath: file.path) {
            let properties = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard properties.isRegularFile == true, properties.isSymbolicLink != true else { throw NSError(domain: "FolderSync", code: 4) }
          }
          return file
        }
        let from = try checked(source, existing: true), to = try checked(target, existing: false)
        guard from.deletingLastPathComponent() == to.deletingLastPathComponent(), from != to else { throw NSError(domain: "FolderSync", code: 5) }
        let descriptor = Darwin.open(from.path, O_RDONLY | O_NOFOLLOW)
        guard descriptor >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        defer { Darwin.close(descriptor) }
        guard Darwin.fsync(descriptor) == 0, Darwin.rename(from.path, to.path) == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        resolve(nil)
      } catch { reject("folder_sync_replace", "Could not safely replace the synced file: " + error.localizedDescription, error) }
    }
  }

  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["MobileComputerExecutionExpired", "MobileComputerExecutionState"] }

  override func startObserving() {
    DispatchQueue.main.async { if !self.invalidated { self.observing = true } }
  }

  override func stopObserving() {
    DispatchQueue.main.async {
      self.observing = false
      self.executionController?.invalidate()
      self.executionController = nil
    }
  }

  @objc
  func begin(_ id: String, title: String, resolver: @escaping RCTPromiseResolveBlock,
             rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard !self.invalidated, self.observing else {
        rejecter("execution_listener", "A live execution-cancellation listener is required.", nil)
        return
      }
      if self.executionController == nil {
        self.executionController = MobileComputerExecutionController(changed: { [weak self] id, mode, active in
          guard let self else { return }
          self.revision += 1
          #if DEBUG
          NSLog("[MobileComputerExecution] state mode=%@ active=%d revision=%ld app=%ld", mode, active ? 1 : 0, self.revision, UIApplication.shared.applicationState.rawValue)
          #endif
          NotificationCenter.default.post(name: Self.stateChangedNotification, object: self)
          guard self.observing, !self.invalidated, let callable = self.callableJSModules, self.bridge?.isValid != false else { return }
          withExtendedLifetime(callable) { self.sendEvent(withName: "MobileComputerExecutionState", body: self.state(id)) }
        }, expired: { [weak self] id, reason in
          guard let self, self.observing, !self.invalidated,
                let callable = self.callableJSModules, self.bridge?.isValid != false else { return }
          withExtendedLifetime(callable) {
            self.sendEvent(withName: "MobileComputerExecutionExpired", body: ["id": id, "reason": reason])
          }
        })
      }
      self.executionController?.begin(id: id, title: title) { result in
        switch result {
        case .success(let mode): resolver(mode)
        case .failure(let error):
          let code = (error as? MobileComputerExecutionController.Failure)?.code ?? "execution_start"
          rejecter(code, error.localizedDescription, error)
        }
      }
    }
  }

  @MainActor
  private func state(_ id: String) -> [String: Any] {
    let mode = executionController?.mode(id: id)
    return ["version": 1, "epoch": epoch, "revision": revision, "id": id, "mode": mode ?? "ended", "active": mode != nil]
  }

  @MainActor
  func hasExecution(_ id: String) -> Bool {
    !invalidated && observing && executionController?.mode(id: id) != nil && UIApplication.shared.isProtectedDataAvailable
  }

  @MainActor
  func hasContinuedGrant(_ id: String) -> Bool {
    hasExecution(id) && executionController?.mode(id: id) == "continued"
  }

  @MainActor
  func allowsBrowserWork(_ id: String) -> Bool {
    hasExecution(id) && (UIApplication.shared.applicationState == .active || hasContinuedGrant(id))
  }

  @objc(getState:resolver:rejecter:)
  func getState(_ id: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard !self.invalidated, !id.isEmpty, id.count <= 256, id.rangeOfCharacter(from: .controlCharacters) == nil else {
        rejecter("execution_state", "Execution state is unavailable.", nil); return
      }
      resolver(self.state(id))
    }
  }

  @objc
  func progress(_ id: String) {
    DispatchQueue.main.async { self.executionController?.progress(id: id) }
  }

  @objc
  func end(_ id: String, success: Bool, resolver: @escaping RCTPromiseResolveBlock,
           rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      self.executionController?.end(id: id, success: success)
      resolver(nil)
    }
  }

  override func invalidate() {
    DispatchQueue.main.async {
      self.invalidated = true
      self.observing = false
      self.executionController?.invalidate()
      self.executionController = nil
    }
    super.invalidate()
  }
}
