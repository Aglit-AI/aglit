import React

@objc(MobileComputerExecutionModule)
final class MobileComputerExecutionModule: RCTEventEmitter {
  private var executionController: MobileComputerExecutionController?
  private var observing = false
  private var invalidated = false

  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["MobileComputerExecutionExpired"] }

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
        self.executionController = MobileComputerExecutionController { [weak self] id, reason in
          guard let self, self.observing, !self.invalidated,
                let callable = self.callableJSModules, self.bridge?.isValid != false else { return }
          withExtendedLifetime(callable) {
            self.sendEvent(withName: "MobileComputerExecutionExpired", body: ["id": id, "reason": reason])
          }
        }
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
