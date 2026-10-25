import Foundation
import React
import SafariServices

#if AGLIT_CODEX_EMBEDDED
private typealias CodexCallback = @convention(c) (UnsafePointer<CChar>?, UInt64) -> Void
@_silgen_name("aglit_codex_start") private func codexStart(_ root: UnsafePointer<CChar>, _ callback: CodexCallback, _ context: UInt64) -> Int32
@_silgen_name("aglit_codex_send") private func codexSend(_ message: UnsafePointer<CChar>) -> Int32
@_silgen_name("aglit_codex_stop") private func codexStop()
private func receiveCodex(_ text: UnsafePointer<CChar>?, _ generation: UInt64) {
    guard let text else { return }
    let copied = String(cString: text)
    DispatchQueue.main.async { MobileCodexModule.receive(copied, generation: generation) }
}
#endif

/** In-process capability for the native app. Never registered with a controlled WebView. */
@objc(MobileCodexModule)
class MobileCodexModule: RCTEventEmitter, SFSafariViewControllerDelegate {
    private static weak var owner: MobileCodexModule?
    private var generation: UInt64 = 0
    private var namespace = ""
    private let worker = DispatchQueue(label: "app.aglit.mobile-codex", qos: .userInitiated)
    private var observing = false
    private weak var signInBrowser: SFSafariViewController?
    private var signInAttempt: (state: String, generation: UInt64)?

    @objc override static func requiresMainQueueSetup() -> Bool { true }
    override func supportedEvents() -> [String]! { ["MobileCodexMessage", "MobileCodexSignInDismissed"] }
    override func startObserving() { observing = true }
    override func stopObserving() { observing = false }
    override func constantsToExport() -> [AnyHashable: Any]! {
        #if AGLIT_CODEX_EMBEDDED
        return ["available": true]
        #else
        return ["available": false]
        #endif
    }

    fileprivate static func receive(_ message: String, generation: UInt64) {
        guard let owner, owner.observing, owner.generation == generation else { return }
        owner.sendEvent(withName: "MobileCodexMessage", body: message)
    }

    @objc func start(_ namespace: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        #if AGLIT_CODEX_EMBEDDED
        guard namespace.isEmpty || (namespace.count == 64 && namespace.allSatisfy({ "0123456789abcdef".contains($0) })) else {
            reject("CODEX_SCOPE", "Native provider account scope required", nil); return
        }
        Self.owner = self
        self.namespace = namespace
        generation &+= 1
        let current = generation
        worker.async {
            do {
                codexStop()
                var root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                    appropriateFor: nil, create: true).appendingPathComponent("OnDeviceCodex", isDirectory: true)
                if !namespace.isEmpty { root.appendPathComponent(namespace, isDirectory: true) }
                try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
                    attributes: [.protectionKey: FileProtectionType.complete, .posixPermissions: 0o700])
                var values = URLResourceValues(); values.isExcludedFromBackup = true
                try root.setResourceValues(values)
                let result = root.path.withCString { codexStart($0, receiveCodex, current) }
                guard result == 0 else { throw NSError(domain: "AglitMobileCodex", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "Codex could not start"]) }
                resolve(nil)
            } catch { reject("CODEX_START", error.localizedDescription, error) }
        }
        #else
        reject("CODEX_UNAVAILABLE", "This build does not include the on-device Codex harness", nil)
        #endif
    }

    @objc func send(_ message: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        #if AGLIT_CODEX_EMBEDDED
        guard message.utf8.count <= 512 * 1024 else { reject("CODEX_INPUT", "Codex request is too large", nil); return }
        let namespace = self.namespace
        worker.async {
            do {
                let scoped = try MobileProviderProxyModule.prepareCodexMessage(message, namespace: namespace)
                guard scoped.utf8.count <= 512 * 1024 else { throw NSError(domain: "AglitMobileCodex", code: 1) }
                if scoped.withCString({ codexSend($0) }) == 0 { resolve(nil) }
                else { reject("CODEX_SEND", "Codex is unavailable or busy", nil) }
            } catch { reject("CODEX_PROVIDER", "The selected native provider is unavailable", nil) }
        }
        #else
        reject("CODEX_UNAVAILABLE", "This build does not include the on-device Codex harness", nil)
        #endif
    }

    @objc func openSignIn(_ address: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            guard let url = URL(string: address), url.scheme == "https", url.host == "auth.openai.com",
                  url.path == "/oauth/authorize", url.user == nil, url.password == nil, url.port == nil,
                  let state = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "state" })?.value,
                  !state.isEmpty, let presenter = RCTPresentedViewController(), self.signInBrowser == nil else {
                reject("CODEX_BROWSER", "Unable to open ChatGPT sign-in", nil); return
            }
            let browser = SFSafariViewController(url: url)
            self.signInBrowser = browser
            self.signInAttempt = (state, self.generation)
            browser.delegate = self
            presenter.present(browser, animated: true) { resolve(nil) }
        }
    }

    @objc func finishSignIn(_ address: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let url = URL(string: address), url.scheme == "http", url.host == "localhost",
              [1455, 1457].contains(url.port ?? 0), url.path == "/auth/callback", url.user == nil, url.password == nil else {
            reject("CODEX_CALLBACK", "Invalid local OAuth callback", nil); return
        }
        // Only the upstream temporary OAuth callback listener receives this URL.
        // Rust owns PKCE/state verification and token storage; no token returns to JavaScript.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 60
        configuration.httpShouldSetCookies = false
        let session = URLSession(configuration: configuration)
        session.dataTask(with: url) { _, response, error in
            defer { session.finishTasksAndInvalidate() }
            if let error { reject("CODEX_CALLBACK", error.localizedDescription, error); return }
            guard let response = response as? HTTPURLResponse, (200..<400).contains(response.statusCode) else {
                reject("CODEX_CALLBACK", "Codex rejected the OAuth callback", nil); return
            }
            resolve(nil)
        }.resume()
    }

    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
        guard controller === signInBrowser else { return }
        let attempt = signInAttempt
        controller.delegate = nil
        signInBrowser = nil; signInAttempt = nil
        controller.dismiss(animated: true)
        guard observing, let attempt, attempt.generation == generation else { return }
        sendEvent(withName: "MobileCodexSignInDismissed", body: ["state": attempt.state])
    }

    @objc func closeSignIn() {
        DispatchQueue.main.async {
            let browser = self.signInBrowser
            browser?.delegate = nil
            self.signInBrowser = nil; self.signInAttempt = nil
            browser?.dismiss(animated: true)
        }
    }

    @objc func stop() {
        generation &+= 1
        #if AGLIT_CODEX_EMBEDDED
        worker.async { codexStop() }
        #endif
    }

    override func invalidate() {
        closeSignIn()
        stop()
        super.invalidate()
    }
}
