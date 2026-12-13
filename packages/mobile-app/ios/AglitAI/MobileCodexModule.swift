import Foundation
import SQLite3
import Darwin

@_silgen_name("AglitDisableSQLiteExtensions") private func disableMemoryStatusExtensions(_ database: OpaquePointer) -> Int32
import React
import SafariServices
import CryptoKit

#if AGLIT_CODEX_EMBEDDED
private typealias CodexCallback = @convention(c) (UnsafePointer<CChar>?, UInt64) -> Void
@_silgen_name("aglit_codex_start_scoped") private func codexStart(_ root: UnsafePointer<CChar>, _ callback: CodexCallback, _ context: UInt64, _ proxyPort: UInt16) -> Int32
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
                let proxyPort = try MobileProviderProxyModule.codexPort(namespace: namespace)
                let result = root.path.withCString { codexStart($0, receiveCodex, current, proxyPort) }
                guard result == 0 else { throw NSError(domain: "AglitMobileCodex", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "Codex could not start"]) }
                resolve(nil)
            } catch { reject("CODEX_START", error.localizedDescription, error) }
        }
        #else
        reject("CODEX_UNAVAILABLE", "This build does not include the on-device Codex harness", nil)
        #endif
    }

    private func accountHome(_ namespace: String, create: Bool = true) throws -> URL {
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }), namespace == self.namespace else {
            throw NSError(domain: "AglitMobileCodex", code: 1)
        }
        return try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: create).resolvingSymlinksInPath().appendingPathComponent("OnDeviceCodex/\(namespace)/codex", isDirectory: true)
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
                let home = try self.accountHome(namespace, create: false)
                let held = try NativeCodexMemoryStatus.ancestors(home)
                let canonicalHeld = try NativeCodexMemoryStatus.canonicalAncestors(held)
                let homePath = try NativeCodexMemoryStatus.canonicalPath(home)
                try NativeCodexMemoryStatus.recheck(held)
                try NativeCodexMemoryStatus.recheck(canonicalHeld)
                guard epoch == self.generation, namespace == self.namespace else {
                    throw NSError(domain: "AglitMemoryScope", code: 1)
                }
                let reply = CodexMemoryReply()
                // The Rust function is synchronous; retain the reply until its callback returns.
                let result = withExtendedLifetime(reply) {
                    homePath.withCString { root in request.withCString { envelope in
                        codexMemoryRequest(root, envelope, receiveCodexMemory,
                            UInt64(UInt(bitPattern: Unmanaged.passUnretained(reply).toOpaque())))
                    } }
                }
                try NativeCodexMemoryStatus.recheck(held)
                try NativeCodexMemoryStatus.recheck(canonicalHeld)
                guard try NativeCodexMemoryStatus.canonicalPath(home) == homePath else {
                    throw NSError(domain: "AglitMemoryScope", code: 1)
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


    /** Trusted native diagnostics only. Never accepts a database, query or model request. */
    @objc func memoryStatus(_ namespace: String, resolver resolve: @escaping RCTPromiseResolveBlock,
                            rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }), namespace == self.namespace else {
            reject("CODEX_SCOPE", "Original native memory scope required", nil); return
        }
        let epoch = generation
        worker.async {
            do {
                let home = try self.accountHome(namespace, create: false)
                guard epoch == self.generation else { throw NativeCodexMemoryStatus.Failure.scope }
                let status = try NativeCodexMemoryStatus.read(home: home)
                DispatchQueue.main.async {
                    guard epoch == self.generation, namespace == self.namespace else { reject("CODEX_SCOPE", "Native account changed", nil); return }
                    resolve(status)
                }
            } catch { reject("CODEX_MEMORY_STATUS", "Native memory status is unavailable", nil) }
        }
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


// BEGIN CLOSED NATIVE MEMORY STATUS OBSERVER
/** Fixed readonly aggregate queries, bound to the existing admitted native home. */
private enum NativeCodexMemoryStatus {
    enum Failure: Error { case scope, schema, sqlite(Int32) }
    struct Identity: Equatable { let device: dev_t; let inode: ino_t }
    final class Deadline {
        let end = ProcessInfo.processInfo.systemUptime + 1.5
        var expired: Bool { ProcessInfo.processInfo.systemUptime >= end }
    }
    static func identity(_ url: URL, directory: Bool) throws -> Identity? {
        var value = stat()
        guard lstat(url.path, &value) == 0 else {
            if errno == ENOENT { return nil }; throw Failure.scope
        }
        guard value.st_uid == getuid(), value.st_mode & S_IFMT == (directory ? S_IFDIR : S_IFREG),
              directory || value.st_nlink == 1 else { throw Failure.scope }
        return Identity(device: value.st_dev, inode: value.st_ino)
    }
    static func ancestors(_ home: URL) throws -> [(URL, Identity)] {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: false).resolvingSymlinksInPath().standardizedFileURL
        guard home.standardizedFileURL == home.resolvingSymlinksInPath().standardizedFileURL,
              home.path.hasPrefix(support.path + "/OnDeviceCodex/") else { throw Failure.scope }
        let relative = String(home.path.dropFirst(support.path.count + 1)).split(separator: "/")
        guard relative.count == 3, relative[0] == "OnDeviceCodex", relative[2] == "codex" else { throw Failure.scope }
        var cursor = support, result: [(URL, Identity)] = []
        guard let base = try identity(cursor, directory: true) else { throw Failure.scope }
        result.append((cursor, base))
        for component in relative {
            cursor.appendPathComponent(String(component), isDirectory: true)
            guard let value = try identity(cursor, directory: true) else { throw Failure.scope }
            result.append((cursor, value))
        }
        return result
    }
    static func recheck(_ values: [(URL, Identity)]) throws {
        for (url, value) in values { guard try identity(url, directory: true) == value else { throw Failure.scope } }
    }
    static func canonicalPath(_ url: URL) throws -> String {
        guard let pointer = url.path.withCString({ Darwin.realpath($0, nil) }) else { throw Failure.scope }
        defer { free(pointer) }
        // Foundation standardization rewrites /private/var to /var, undoing realpath.
        return String(cString: pointer)
    }
    static func canonical(_ url: URL) throws -> URL {
        return URL(fileURLWithPath: try canonicalPath(url), isDirectory: url.hasDirectoryPath)
    }
    static func canonicalAncestors(_ held: [(URL, Identity)]) throws -> [(URL, Identity)] {
        guard let first = held.first else { throw Failure.scope }
        let base = try canonical(first.0)
        var values: [(URL, Identity)] = []
        for (index, entry) in held.enumerated() {
            let resolved = try canonical(entry.0)
            var expected = base
            if index > 0 { for part in held.dropFirst().prefix(index) { expected.appendPathComponent(part.0.lastPathComponent, isDirectory: true) } }
            guard resolved.path == expected.path, try identity(resolved, directory: true) == entry.1 else { throw Failure.scope }
            values.append((resolved, entry.1))
        }
        return values
    }
    static func query(_ db: OpaquePointer, _ sql: String, binds: [Int64] = [], limit: Int = 32) throws -> [[String?]] {
        var statement: OpaquePointer?
        let prepared = sqlite3_prepare_v2(db, sql, -1, &statement, nil)
        guard prepared == SQLITE_OK, let statement else { throw Failure.sqlite(prepared) }
        defer { sqlite3_finalize(statement) }
        for (index, value) in binds.enumerated() {
            let result = sqlite3_bind_int64(statement, Int32(index + 1), value)
            guard result == SQLITE_OK else { throw Failure.sqlite(result) }
        }
        var rows: [[String?]] = []
        while true {
            let step = sqlite3_step(statement)
            if step == SQLITE_DONE { return rows }
            guard step == SQLITE_ROW, rows.count < limit else { throw Failure.sqlite(step) }
            rows.append((0..<sqlite3_column_count(statement)).map { column in
                guard sqlite3_column_type(statement, column) != SQLITE_NULL, let text = sqlite3_column_text(statement, column) else { return nil }
                return String(cString: text)
            })
        }
    }
    static func command(_ db: OpaquePointer, _ sql: String) throws {
        let result = sqlite3_exec(db, sql, nil, nil, nil)
        guard result == SQLITE_OK else { throw Failure.sqlite(result) }
    }
    static func integer(_ value: String?) throws -> Int64 {
        guard let value, let number = Int64(value), number >= 0, number <= 9_007_199_254_740_991 else { throw Failure.schema }
        return number
    }
    static func optionalInteger(_ value: String?) throws -> Any { value == nil ? NSNull() : try integer(value) }
    static func schema(_ db: OpaquePointer, _ tables: [String: Set<String>]) throws {
        let version = try query(db, "PRAGMA user_version", limit: 1)
        guard version.count == 1, version[0].count == 1, try integer(version[0][0]) == 0 else { throw Failure.schema }
        for (table, required) in tables {
            // Table names are compile-time literals from the fixed callers below.
            let rows = try query(db, "PRAGMA table_info(\(table))", limit: 128)
            let columns = Set(rows.compactMap { $0.count > 1 ? $0[1] : nil })
            guard required.isSubset(of: columns) else { throw Failure.schema }
        }
    }
    static let sources = "'cli','vscode','atlas','chatgpt','aglit_native_conversation','aglit_mobile'"
    static func state(_ db: OpaquePointer, now: Int64) throws -> [String: Any] {
        try schema(db, ["threads": ["source","memory_mode","archived_at","updated_at_ms"]])
        let modes = try query(db, "SELECT CASE WHEN source IN (\(sources)) THEN source ELSE 'other' END, CASE WHEN memory_mode IN ('enabled','disabled','polluted') THEN memory_mode ELSE 'other' END,COUNT(*) FROM threads GROUP BY 1,2", limit: 28)
        let buckets = try query(db, "SELECT COUNT(*),COALESCE(SUM(archived_at IS NULL),0),COALESCE(SUM(archived_at IS NOT NULL),0),COALESCE(SUM(updated_at_ms>?2 AND updated_at_ms<=?1),0),COALESCE(SUM(updated_at_ms>?3 AND updated_at_ms<=?2),0),COALESCE(SUM(updated_at_ms>=?4 AND updated_at_ms<=?3),0),COALESCE(SUM(updated_at_ms<?4),0),COALESCE(SUM(updated_at_ms>?1),0) FROM threads", binds: [now,now-3_600_000,now-21_600_000,now-864_000_000], limit: 1)
        let candidates = try query(db, "SELECT COUNT(*) FROM threads WHERE archived_at IS NULL AND memory_mode='enabled' AND source IN (\(sources)) AND updated_at_ms BETWEEN ?1 AND ?2", binds: [now-864_000_000,now-21_600_000], limit: 1)
        guard buckets.count == 1, buckets[0].count == 8, candidates.count == 1, candidates[0].count == 1 else { throw Failure.schema }
        let names = ["total","nonArchived","archived","underOneHour","oneToSixHours","sixHoursToTenDays","overTenDays","future"]
        var ages: [String: Any] = [:]
        for (index, name) in names.enumerated() { ages[name] = try integer(buckets[0][index]) }
        return ["status":"ok","userVersion":0,"sourceModes":try modes.map { row -> [String: Any] in
            guard row.count == 3, let source = row[0], let mode = row[1] else { throw Failure.schema }
            return ["source":source,"mode":mode,"count":try integer(row[2])]
        },"ageCounts":ages,"staticCandidatesBeforeActiveRootAndJobChecks":try integer(candidates[0][0])]
    }
    static func memories(_ db: OpaquePointer) throws -> [String: Any] {
        try schema(db, ["stage1_outputs":["selected_for_phase2","source_updated_at"],
            "jobs":["kind","status","lease_until","retry_at","last_success_watermark"],"consolidation_progress":["max_thread_count"]])
        let stage = try query(db, "SELECT COUNT(*),COALESCE(SUM(CASE WHEN selected_for_phase2<>0 THEN 1 ELSE 0 END),0),MAX(source_updated_at) FROM stage1_outputs", limit: 1)
        let jobs = try query(db, "SELECT kind,CASE WHEN status IN ('pending','running','done','error') THEN status ELSE 'other' END,COUNT(*),MAX(lease_until),MAX(retry_at),MAX(last_success_watermark) FROM jobs WHERE kind IN ('memory_stage1','memory_consolidate_global') GROUP BY 1,2", limit: 10)
        let consolidation = try query(db, "SELECT MAX(max_thread_count) FROM consolidation_progress", limit: 1)
        guard stage.count == 1, stage[0].count == 3, consolidation.count == 1, consolidation[0].count == 1 else { throw Failure.schema }
        return ["status":"ok","userVersion":0,"stage1Count":try integer(stage[0][0]),"selectedCount":try integer(stage[0][1]),
            "maxSourceWatermark":try optionalInteger(stage[0][2]),"jobGroups":try jobs.map { row -> [String: Any] in
                guard row.count == 6, let kind = row[0], let status = row[1] else { throw Failure.schema }
                return ["kind":kind,"status":status,"count":try integer(row[2]),"maxLeaseUntil":try optionalInteger(row[3]),
                    "maxRetryAt":try optionalInteger(row[4]),"maxLastSuccessWatermark":try optionalInteger(row[5])]
            },"consolidatedThreadCount":try optionalInteger(consolidation[0][0])]
    }
    static func database(_ file: URL, canonicalFile: URL, deadline: Deadline, read: (OpaquePointer) throws -> [String: Any]) throws -> [String: Any] {
        guard let before = try identity(file, directory: false) else { return ["status":"missing","canonicalPathChanged":file.path != canonicalFile.path] }
        guard try canonical(file).path == canonicalFile.path, try identity(canonicalFile, directory: false) == before else { throw Failure.scope }
        for suffix in ["-wal","-shm"] {
            let original = URL(fileURLWithPath: file.path + suffix), resolved = URL(fileURLWithPath: canonicalFile.path + suffix)
            guard try identity(original, directory: false) == identity(resolved, directory: false) else { throw Failure.scope }
        }
        var handle: OpaquePointer?
        var outcome: [String: Any]
        var step = "open"
        do {
            guard !deadline.expired else { throw Failure.sqlite(SQLITE_INTERRUPT) }
            let opened = sqlite3_open_v2(canonicalFile.path, &handle, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX | SQLITE_OPEN_NOFOLLOW, nil)
            guard opened == SQLITE_OK, let db = handle else { throw Failure.sqlite(opened) }
            // Omitted loaders are already disabled; otherwise explicitly disable both APIs.
            step = "disable_extensions"
            let extensionResult = disableMemoryStatusExtensions(db)
            guard extensionResult == SQLITE_OK else { throw Failure.sqlite(extensionResult) }
            sqlite3_busy_timeout(db, 100)
            sqlite3_progress_handler(db, 1000, { pointer in
                guard let pointer else { return 1 }
                return Unmanaged<Deadline>.fromOpaque(pointer).takeUnretainedValue().expired ? 1 : 0
            }, Unmanaged.passUnretained(deadline).toOpaque())
            step = "query_only"
            try command(db,"PRAGMA query_only=ON")
            step = "trusted_schema"
            try command(db,"PRAGMA trusted_schema=OFF")
            step = "begin"
            try command(db,"BEGIN")
            step = "read"
            outcome = try read(db)
            step = "rollback"
            try command(db,"ROLLBACK")
        } catch Failure.schema { outcome = ["status":"unsupported_schema"] }
        catch Failure.sqlite(let code) {
            outcome = ["status": [SQLITE_BUSY,SQLITE_LOCKED,SQLITE_INTERRUPT].contains(code & 255) ? "busy" : [SQLITE_CORRUPT,SQLITE_NOTADB].contains(code & 255) ? "corrupt" : "unavailable", "step":step, "sqliteCode":Int(code & 255), "sqliteExtendedCode":handle.map { Int(sqlite3_extended_errcode($0)) } ?? Int(code), "sqliteSystemError":handle.map { Int(sqlite3_system_errno($0)) } ?? 0]
        }
        catch { outcome = ["status":"unavailable"] }
        if let handle { sqlite3_progress_handler(handle,0,nil,nil); sqlite3_close_v2(handle) }
        outcome["canonicalPathChanged"] = file.path != canonicalFile.path
        guard try identity(file, directory: false) == before, try identity(canonicalFile, directory: false) == before,
              try canonical(file).path == canonicalFile.path else { throw Failure.scope }
        for suffix in ["-wal","-shm"] {
            let original = URL(fileURLWithPath: file.path + suffix), resolved = URL(fileURLWithPath: canonicalFile.path + suffix)
            guard try identity(original, directory: false) == identity(resolved, directory: false) else { throw Failure.scope }
        }
        return outcome
    }
    static func read(home: URL) throws -> [String: Any] {
        let started = ProcessInfo.processInfo.systemUptime, deadline = Deadline()
        let capturedAt = Int64(Date().timeIntervalSince1970 * 1000), held = try ancestors(home)
        let canonicalHeld = try canonicalAncestors(held)
        guard let canonicalHome = canonicalHeld.last?.0 else { throw Failure.scope }
        var databases: [String: Any] = [:]
        databases["state"] = try database(home.appendingPathComponent("state_5.sqlite"),canonicalFile:canonicalHome.appendingPathComponent("state_5.sqlite"),deadline:deadline) { try state($0,now:capturedAt) }
        databases["v1"] = try database(home.appendingPathComponent("memories_1.sqlite"),canonicalFile:canonicalHome.appendingPathComponent("memories_1.sqlite"),deadline:deadline,read:memories)
        databases["v2"] = try database(home.appendingPathComponent("memories_v2_1.sqlite"),canonicalFile:canonicalHome.appendingPathComponent("memories_v2_1.sqlite"),deadline:deadline,read:memories)
        try recheck(held); try recheck(canonicalHeld)
        return ["version":1,"capturedAtUnixMs":capturedAt,"durationMs":Int((ProcessInfo.processInfo.systemUptime-started)*1000),"scopeStable":true,
            "policy":["basis":"pinnedDefaults","minIdleHours":6,"maxAgeDays":10,"maxPerStartup":2,"minQuotaRemainingPercent":25],
            "databases":databases,"runtimeConfigObserved":false,"runtimeQuotaObserved":false]
    }
}
// END CLOSED NATIVE MEMORY STATUS OBSERVER
