import Foundation
import React
import SafariServices
import CryptoKit

#if AGLIT_CODEX_EMBEDDED
private typealias CodexCallback = @convention(c) (UnsafePointer<CChar>?, UInt64) -> Void
@_silgen_name("aglit_codex_start") private func codexStart(_ root: UnsafePointer<CChar>, _ callback: CodexCallback, _ context: UInt64) -> Int32
@_silgen_name("aglit_codex_send") private func codexSend(_ message: UnsafePointer<CChar>) -> Int32
@_silgen_name("aglit_codex_stop") private func codexStop()
@_silgen_name("aglit_codex_memory_request") private func codexMemoryRequest(_ root: UnsafePointer<CChar>, _ request: UnsafePointer<CChar>, _ callback: CodexCallback, _ context: UInt64) -> Int32
private final class CodexMemoryReply { var text: String? }
private func receiveCodexMemory(_ text: UnsafePointer<CChar>?, _ context: UInt64) {
    guard let text, let pointer = UnsafeRawPointer(bitPattern: UInt(context)) else { return }
    Unmanaged<CodexMemoryReply>.fromOpaque(pointer).takeUnretainedValue().text = String(cString: text)
}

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
        return ["available": true, "nativeMemoryWorkflow": 2]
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

    private func accountHome(_ namespace: String) throws -> URL {
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }), namespace == self.namespace else {
            throw NSError(domain: "AglitMobileCodex", code: 1)
        }
        return try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: true).resolvingSymlinksInPath().appendingPathComponent("OnDeviceCodex/\(namespace)/codex", isDirectory: true)
    }
    private func privateAccountBytes(_ file: URL) throws -> Data {
        let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true, let size = values.fileSize,
              size > 0, size <= 65536, file.resolvingSymlinksInPath().standardizedFileURL == file.standardizedFileURL,
              let permissions = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber,
              permissions.intValue & 0o077 == 0 else { throw NSError(domain: "AglitMobileCodex", code: 1) }
        return try Data(contentsOf: file)
    }
    private func accountIdentity(_ data: Data) throws -> (id: String, label: String) {
        guard let auth = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tokens = auth["tokens"] as? [String: Any], let account = tokens["account_id"] as? String,
              !account.isEmpty, account.count <= 256 else { throw NSError(domain: "AglitMobileCodex", code: 1) }
        let id = SHA256.hash(data: Data(account.utf8)).map { String(format: "%02x", $0) }.joined()
        var label = "ChatGPT account \(id.prefix(8))"
        if let token = tokens["id_token"] as? String {
            let parts = token.split(separator: ".")
            if parts.count == 3, parts[1].count <= 32768 {
                var encoded = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
                encoded += String(repeating: "=", count: (4 - encoded.count % 4) % 4)
                if let bytes = Data(base64Encoded: encoded), let claims = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                   let email = claims["email"] as? String, !email.isEmpty, email.count <= 256 { label = email }
            }
        }
        return (id, label)
    }
    private func saveAccountBytes(_ data: Data, to file: URL) throws {
        if FileManager.default.fileExists(atPath: file.path) { _ = try privateAccountBytes(file) }
        try data.write(to: file, options: [.atomic, .completeFileProtection])
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }
    private func rememberCurrentAccount(_ home: URL) throws -> String? {
        let auth = home.appendingPathComponent("auth.json")
        guard FileManager.default.fileExists(atPath: auth.path) else { return nil }
        let data = try privateAccountBytes(auth), identity = try accountIdentity(data)
        let directory = home.appendingPathComponent("saved-accounts", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete, .posixPermissions: 0o700])
        guard try directory.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else { throw NSError(domain: "AglitMobileCodex", code: 1) }
        try saveAccountBytes(data, to: directory.appendingPathComponent(identity.id + ".json"))
        return identity.id
    }
    @objc func accounts(_ namespace: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        worker.async { do {
            let home = try self.accountHome(namespace), selected = try self.rememberCurrentAccount(home)
            let directory = home.appendingPathComponent("saved-accounts", isDirectory: true)
            guard FileManager.default.fileExists(atPath: directory.path) else { resolve([]); return }
            let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            guard files.count <= 32 else { throw NSError(domain: "AglitMobileCodex", code: 1) }
            let accounts = try files.map { file -> [String: Any] in
                let identity = try self.accountIdentity(self.privateAccountBytes(file))
                guard file.lastPathComponent == identity.id + ".json" else { throw NSError(domain: "AglitMobileCodex", code: 1) }
                return ["id": identity.id, "label": identity.label, "selected": identity.id == selected]
            }
            resolve(accounts)
        } catch { reject("CODEX_ACCOUNTS", "Stored ChatGPT accounts are unavailable", nil) } }
    }
    @objc func selectAccount(_ namespace: String, id: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        worker.async { do {
            let home = try self.accountHome(namespace)
            guard id.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil else { throw NSError(domain: "AglitMobileCodex", code: 1) }
            _ = try self.rememberCurrentAccount(home)
            let data = try self.privateAccountBytes(home.appendingPathComponent("saved-accounts/\(id).json"))
            guard try self.accountIdentity(data).id == id else { throw NSError(domain: "AglitMobileCodex", code: 1) }
            #if AGLIT_CODEX_EMBEDDED
            codexStop()
            #endif
            try self.saveAccountBytes(data, to: home.appendingPathComponent("auth.json")); resolve(nil)
        } catch { reject("CODEX_ACCOUNT", "The selected ChatGPT account is unavailable", nil) } }
    }
    @objc func memoryRequest(_ namespace: String, request: String,
                             resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        #if AGLIT_CODEX_EMBEDDED
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }),
              namespace == self.namespace, request.utf8.count <= 131072 else {
            reject("CODEX_SCOPE", "Original native memory scope required", nil); return
        }
        let epoch = generation
        worker.async {
            do {
                let home = try self.accountHome(namespace)
                guard epoch == self.generation else { throw NSError(domain: "AglitMemoryScope", code: 1) }
                let reply = CodexMemoryReply()
                // The Rust function is synchronous; retain the reply until its callback returns.
                let result = withExtendedLifetime(reply) {
                    home.path.withCString { root in request.withCString { envelope in
                        codexMemoryRequest(root, envelope, receiveCodexMemory,
                            UInt64(UInt(bitPattern: Unmanaged.passUnretained(reply).toOpaque())))
                    } }
                }
                guard result == 0, let text = reply.text, text.utf8.count <= 16777216,
                      let data = text.data(using: .utf8),
                      let response = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      response["version"] as? Int == 1,
                      epoch == self.generation, namespace == self.namespace else {
                    throw NSError(domain: "AglitMemoryScope", code: 1)
                }
                resolve(text)
            } catch { reject("CODEX_MEMORIES", "Native memories are unavailable", nil) }
        }
        #else
        reject("CODEX_UNAVAILABLE", "This build does not include native memory retrieval", nil)
        #endif
    }

    @objc func writeMemory(_ namespace: String, name: String, text: String, expectedText: String,
                           resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }), namespace == self.namespace,
              ["memories/memory_summary.md", "memories/MEMORY.md", "memories_v2/memory_summary.md", "memories_v2/MEMORY.md"].contains(name),
              text.utf8.count <= 131072, expectedText.utf8.count <= 131072 else {
            reject("CODEX_SCOPE", "Original native memory required", nil); return
        }
        let epoch = generation
        worker.async {
            do {
                let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
                let home = base.appendingPathComponent("OnDeviceCodex/\(namespace)/codex", isDirectory: true)
                let file = home.appendingPathComponent(name)
                guard home.resolvingSymlinksInPath().standardizedFileURL == home.standardizedFileURL,
                      file.resolvingSymlinksInPath().standardizedFileURL == file.standardizedFileURL else { throw NSError(domain: "AglitMemoryScope", code: 1) }
                let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
                guard attributes[.type] as? FileAttributeType == .typeRegular,
                      let size = attributes[.size] as? NSNumber, size.intValue <= 131072 else { throw NSError(domain: "AglitMemoryScope", code: 1) }
                let reader = try FileHandle(forReadingFrom: file)
                defer { try? reader.close() }
                let before = try reader.read(upToCount: 131073) ?? Data()
                guard before.count <= 131072, String(data: before, encoding: .utf8) == expectedText,
                      epoch == self.generation, namespace == self.namespace else { throw NSError(domain: "AglitMemoryChanged", code: 1) }
                try Data(text.utf8).write(to: file, options: .atomic)
                try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
                DispatchQueue.main.async {
                    guard epoch == self.generation, namespace == self.namespace else { reject("CODEX_SCOPE", "Native account changed", nil); return }
                    resolve(nil)
                }
            } catch { reject("CODEX_MEMORIES", "Memory changed or could not be saved. Refresh before retrying.", nil) }
        }
    }

    @objc func readMemories(_ namespace: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }), namespace == self.namespace else {
            reject("CODEX_SCOPE", "Original native account required", nil); return
        }
        let epoch = generation
        worker.async {
            do {
                let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
                let home = base.appendingPathComponent("OnDeviceCodex/\(namespace)/codex", isDirectory: true)
                guard home.resolvingSymlinksInPath().standardizedFileURL == home.standardizedFileURL else { throw NSError(domain: "AglitMemoryScope", code: 1) }
                var documents: [[String: String]] = []
                for directory in ["memories", "memories_v2"] {
                    for name in ["memory_summary.md", "MEMORY.md"] {
                        let relative = "\(directory)/\(name)", file = home.appendingPathComponent("\(directory)/\(name)")
                        guard FileManager.default.fileExists(atPath: file.path) else { continue }
                        guard file.resolvingSymlinksInPath().standardizedFileURL == file.standardizedFileURL else { throw NSError(domain: "AglitMemoryScope", code: 1) }
                        let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
                        guard attributes[.type] as? FileAttributeType == .typeRegular, let size = attributes[.size] as? NSNumber, size.intValue <= 131072 else { throw NSError(domain: "AglitMemoryBudget", code: 1) }
                        let data = try Data(contentsOf: file)
                        guard data.count <= 131072, let text = String(data: data, encoding: .utf8) else { throw NSError(domain: "AglitMemoryBudget", code: 1) }
                        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { documents.append(["name": relative, "text": text]) }
                    }
                }
                DispatchQueue.main.async {
                    guard epoch == self.generation, namespace == self.namespace else { reject("CODEX_SCOPE", "Native account changed", nil); return }
                    resolve(["status": documents.isEmpty ? "empty" : "available", "documents": documents])
                }
            } catch { reject("CODEX_MEMORIES", "Native memories could not be read", nil) }
        }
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
