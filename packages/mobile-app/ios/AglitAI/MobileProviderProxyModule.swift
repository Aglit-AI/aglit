import Foundation
@preconcurrency import Network
import React
import SafariServices
import Security
import CryptoKit

#if AGLIT_PROXY_EMBEDDED
@_silgen_name("aglit_project_smb") private func projectFileRequest(_ request: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
@_silgen_name("aglit_proxy_start") private func proxyStart(_ directory: UnsafePointer<CChar>, _ provider: UnsafePointer<CChar>, _ nonce: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
@_silgen_name("aglit_proxy_stop") private func proxyStop(_ handle: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
@_silgen_name("aglit_proxy_free") private func proxyFree(_ value: UnsafeMutablePointer<CChar>)
@_silgen_name("aglit_pool_start") private func poolStart(_ nonce: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
@_silgen_name("aglit_pool_take") private func poolTake(_ nonce: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
@_silgen_name("aglit_pool_send") private func poolSend(_ nonce: UnsafePointer<CChar>, _ id: UInt64, _ chunk: UnsafePointer<CChar>, _ status: Int32) -> Int32
@_silgen_name("aglit_pool_stop") private func poolStop(_ nonce: UnsafePointer<CChar>) -> Int32
#endif

private final class ProxyNoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
private final class ProxyCallbackStartup: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Error>?
    init(_ continuation: CheckedContinuation<Void, Error>) { self.continuation = continuation }
    @discardableResult func finish(_ error: Error? = nil) -> Bool {
        lock.lock(); let pending = continuation; continuation = nil; lock.unlock()
        guard let pending else { return false }
        if let error { pending.resume(throwing: error) } else { pending.resume() }
        return true
    }
}
private struct ProxyLease {
    let namespace: String, provider: String, nonce: String, handle: String, owner: UUID
    var port: Int
}

/** Native-only OAuth/proxy capability. Neither credentials nor its loopback bearer are exported to JS. */
@objc(MobileProviderProxyModule)
// UIKit/authorization state stays on the main queue; static lease access stays on worker.
final class MobileProviderProxyModule: NSObject, SFSafariViewControllerDelegate, RCTInvalidating, @unchecked Sendable {
    private static let projectQueue = DispatchQueue(label: "app.aglit.project-files", qos: .userInitiated)
    @objc func projectIdentity(_ scope:String, create:Bool, message:String, resolver resolve:@escaping RCTPromiseResolveBlock, rejecter reject:@escaping RCTPromiseRejectBlock) {
        Self.projectQueue.async {
            guard scope.count == 64, scope.allSatisfy({ "0123456789abcdef".contains($0) }),
                  message.isEmpty || (message.utf8.count <= 600 && message.hasPrefix("aglit-project-smb-v1\n")) else {
                reject("PROJECT_IDENTITY","Invalid project identity request",nil); return
            }
            let tag = Data(("ai.aglit.project." + scope).utf8)
            let query:[String:Any] = [kSecClass as String:kSecClassKey,kSecAttrApplicationTag as String:tag,
                kSecAttrKeyType as String:kSecAttrKeyTypeRSA,kSecAttrKeyClass as String:kSecAttrKeyClassPrivate,kSecReturnRef as String:true]
            var result:CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary,&result)
            let key:SecKey
            if status == errSecSuccess, let result { key = result as! SecKey }
            else if status == errSecItemNotFound {
                if !create { resolve(nil); return }
                let attributes:[String:Any] = [kSecAttrKeyType as String:kSecAttrKeyTypeRSA,kSecAttrKeySizeInBits as String:2048,
                    kSecPrivateKeyAttrs as String:[kSecAttrIsPermanent as String:true,kSecAttrApplicationTag as String:tag,
                        kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]]
                guard message.isEmpty, let newKey = SecKeyCreateRandomKey(attributes as CFDictionary,nil) else {
                    reject("PROJECT_IDENTITY","Unable to create phone key",nil); return
                }
                key = newKey
            } else { reject("PROJECT_IDENTITY","Unlock this device to use its project key",nil); return }
            guard let pub = SecKeyCopyPublicKey(key), let data = SecKeyCopyExternalRepresentation(pub,nil) as Data? else {
                reject("PROJECT_IDENTITY","Phone public key unavailable",nil); return
            }
            var value = ["publicKey":"-----BEGIN RSA PUBLIC KEY-----\n" + data.base64EncodedString() + "\n-----END RSA PUBLIC KEY-----"]
            if !message.isEmpty {
                guard let signature = SecKeyCreateSignature(key,.rsaSignatureMessagePKCS1v15SHA256,Data(message.utf8) as CFData,nil) as Data? else {
                    reject("PROJECT_IDENTITY","Phone could not sign the project request",nil); return
                }
                value["signature"] = signature.base64EncodedString()
            }
            resolve(value)
        }
    }
    @objc func projectFile(_ request: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
#if AGLIT_PROXY_EMBEDDED
        Self.projectQueue.async {
            guard let result = request.withCString({ projectFileRequest($0) }) else {
                reject("SMB_UNAVAILABLE", "Project files unavailable", nil)
                return
            }
            defer { proxyFree(result) }
            resolve(String(cString: result))
        }
#else
        reject("SMB_UNAVAILABLE", "Native project files unavailable", nil)
#endif
    }
    private let ownerID = UUID()
    private static let worker = DispatchQueue(label: "app.aglit.provider-proxy", qos: .userInitiated)
    private static let poolReader = DispatchQueue(label: "app.aglit.pool-reader", qos: .userInitiated)
    private static let poolWriter = DispatchQueue(label: "app.aglit.pool-writer", qos: .userInitiated)
    private static var lease: ProxyLease?
    private static let headerVariable = "AGLIT_MOBILE_PROXY_AUTHORIZATION"
    private var authorization: Task<Void, Never>?
    private var authGeneration: UInt64 = 0
    private var browser: SFSafariViewController?
    private var codePrompt: UIAlertController?
    private var codePromptStartup: ProxyCallbackStartup?
    private var callbackListener: NWListener?
    private var callbackConnections: [NWConnection] = []
    private var pendingState: String?
    private static let channels = ["claude": "claude", "grok": "xai", "muse": "meta"]
    private static let routes = ["claude": "anthropic-auth-url", "grok": "xai-auth-url", "muse": "meta-auth-url"]
    private static let hosts: [String: Set<String>] = ["claude": ["claude.ai", "platform.claude.com", "console.anthropic.com"],
        "grok": ["auth.x.ai", "accounts.x.ai"], "muse": ["auth.meta.com", "www.meta.com", "meta.com"]]
    @objc static func requiresMainQueueSetup() -> Bool { true }
    @objc func methodQueue() -> DispatchQueue { .main }
    @objc func constantsToExport() -> [String: Any] {
#if AGLIT_PROXY_EMBEDDED
        return ["available": true, "poolAvailable": true]
#else
        return ["available": false]
#endif
    }
    private static func failure(_ message: String = "OAuth provider connection unavailable") -> NSError {
        NSError(domain: "AglitProviderProxy", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
#if AGLIT_PROXY_EMBEDDED
    private static func decoded(_ value: UnsafeMutablePointer<CChar>?) throws -> [String: Any] {
        guard let value else { throw failure() }; defer { proxyFree(value) }
        let text = String(cString: value)
        guard text.utf8.count <= 4096, let data = text.data(using: .utf8),
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw failure() }
        return object
    }
    private static func stopOwned() throws {
        guard let current = lease else { return }
        // Keep the handle for cleanup retries, but never reuse a stopping server.
        lease?.port = 0; unsetenv(headerVariable)
        if current.provider == "team-pool" {
            _ = current.nonce.withCString { poolStop($0) }
            lease = nil
            return
        }
        let result = try current.handle.withCString { try decoded(proxyStop($0)) }
        guard result["ok"] as? Bool == true else { throw failure("The previous provider is still stopping. Try again.") }
        lease = nil
    }
#endif
    @objc func startPool(_ namespace: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
#if AGLIT_PROXY_EMBEDDED
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }), authorization == nil else {
            reject("POOL_SCOPE", "An owned account is required", nil); return
        }
        Self.worker.async {
            do {
                if let lease = Self.lease, lease.owner == self.ownerID, lease.namespace == namespace,
                   lease.provider == "team-pool", lease.port > 0 { resolve(nil); return }
                try Self.stopOwned()
                var bytes = [UInt8](repeating: 0, count: 32)
                guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw Self.failure() }
                let nonce = bytes.map { String(format: "%02x", $0) }.joined()
                let result = try nonce.withCString { try Self.decoded(poolStart($0)) }
                guard result["ok"] as? Bool == true, let port = result["port"] as? Int, (1...65535).contains(port) else {
                    _ = nonce.withCString { poolStop($0) }
                    throw Self.failure()
                }
                guard setenv(Self.headerVariable, "Bearer \(nonce)", 1) == 0 else {
                    _ = nonce.withCString { poolStop($0) }
                    throw Self.failure()
                }
                Self.lease = ProxyLease(namespace: namespace, provider: "team-pool", nonce: nonce, handle: nonce, owner: self.ownerID, port: port)
                resolve(nil)
            } catch { reject("POOL_START", "Model Account Pool unavailable", nil) }
        }
#else
        reject("POOL_UNAVAILABLE", "Model Account Pool unavailable", nil)
#endif
    }
    @objc func takePool(_ namespace: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
#if AGLIT_PROXY_EMBEDDED
        Self.poolReader.async {
            let current = Self.worker.sync { Self.lease }
            guard let current, current.owner == self.ownerID, current.namespace == namespace, current.provider == "team-pool",
                  let value = current.nonce.withCString({ poolTake($0) }) else {
                reject("POOL_STOPPED", "Model Account Pool stopped", nil); return
            }
            defer { proxyFree(value) }
            let result = String(cString: value)
            if result == "null" { resolve(nil); return }
            guard result.utf8.count <= (8 << 20) + 1024,
                  let job = try? JSONSerialization.jsonObject(with: Data(result.utf8)) as? [String: Any],
                  job["id"] is NSNumber, job["body"] is [String: Any] else {
                reject("POOL_STOPPED", "Model Account Pool stopped", nil); return
            }
            resolve(result)
        }
#else
        resolve(nil)
#endif
    }
    @objc func sendPool(_ namespace: String, id: NSNumber, chunk: String, status: NSNumber,
                        resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
#if AGLIT_PROXY_EMBEDDED
        guard id.doubleValue > 0, id.doubleValue <= 9007199254740991, id.doubleValue.rounded() == id.doubleValue,
              [0, 1, 2].contains(status.doubleValue), chunk.utf8.count <= (8 << 20) else { resolve(false); return }
        Self.poolWriter.async {
            let current = Self.worker.sync { Self.lease }
            guard let current, current.owner == self.ownerID, current.namespace == namespace, current.provider == "team-pool" else {
                resolve(false); return
            }
            let accepted = current.nonce.withCString { nonce in
                chunk.withCString { poolSend(nonce, id.uint64Value, $0, status.int32Value) }
            }
            resolve(accepted == 1)
        }
#else
        resolve(false)
#endif
    }
    @objc func start(_ namespace: String, provider: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard namespace.count == 64, namespace.allSatisfy({ "0123456789abcdef".contains($0) }), Self.channels[provider] != nil else {
            reject("PROXY_SCOPE", "An owned account and supported OAuth provider are required", nil); return
        }
        guard authorization == nil else { reject("PROXY_BUSY", "Cancel the current sign-in first", nil); return }
        Self.worker.async {
#if AGLIT_PROXY_EMBEDDED
            do {
                if let old = Self.lease, old.namespace == namespace, old.provider == provider, old.owner == self.ownerID, old.port > 0 { resolve(nil); return }
                try Self.stopOwned()
                var bytes = [UInt8](repeating: 0, count: 32)
                guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw Self.failure() }
                let nonce = bytes.map { String(format: "%02x", $0) }.joined()
                var directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                    appropriateFor: nil, create: true).appendingPathComponent("OnDeviceProviderProxy", isDirectory: true)
                    .appendingPathComponent(namespace, isDirectory: true).appendingPathComponent(provider, isDirectory: true)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                    attributes: [.protectionKey: FileProtectionType.complete, .posixPermissions: 0o700])
                var values = URLResourceValues(); values.isExcludedFromBackup = true; try directory.setResourceValues(values)
                let result = try directory.path.withCString { root in try provider.withCString { channel in try nonce.withCString { try Self.decoded(proxyStart(root, channel, $0)) } } }
                guard let handle = result["handle"] as? String, handle.count == 64, handle.allSatisfy({ "0123456789abcdef".contains($0) }) else { throw Self.failure() }
                let port = result["port"] as? Int ?? 0
                Self.lease = ProxyLease(namespace: namespace, provider: provider, nonce: nonce, handle: handle, owner: self.ownerID, port: result["ok"] as? Bool == true ? port : 0)
                guard result["ok"] as? Bool == true, (1...65535).contains(port) else {
                    try Self.stopOwned(); throw Self.failure("Provider startup did not complete. Try again.")
                }
                setenv(Self.headerVariable, "Bearer \(nonce)", 1)
                resolve(nil)
            } catch { reject("PROXY_START", "OAuth provider could not start or finish stopping. Try again.", nil) }
#else
            reject("PROXY_UNAVAILABLE", "This build does not include the native OAuth provider proxy", nil)
#endif
        }
    }
    private static func selected(owner: UUID? = nil) async throws -> ProxyLease {
        try await withCheckedThrowingContinuation { continuation in worker.async {
            if let current = lease, current.port > 0, owner == nil || current.owner == owner { continuation.resume(returning: current) }
            else { continuation.resume(throwing: failure()) }
        } }
    }
    private static func live(_ current: ProxyLease) async throws {
        let selected = try await selected(); guard selected.handle == current.handle else { throw failure("Provider account changed") }
        try Task.checkCancellation()
    }
    private static func json(_ current: ProxyLease, route: String, body: [String: Any]? = nil, management: Bool = true, callback: Bool = false, method: String? = nil) async throws -> [String: Any] {
        try await live(current)
        guard let url = URL(string: "http://127.0.0.1:\(current.port)\(management ? "/v0/management" : "")\(route)") else { throw failure() }
        var request = URLRequest(url: url); request.timeoutInterval = 20
        request.setValue("Bearer \(current.nonce)", forHTTPHeaderField: "Authorization")
        if let body { request.httpMethod = "POST"; request.httpBody = try JSONSerialization.data(withJSONObject: body); request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let method { request.httpMethod = method }
        let configuration = URLSessionConfiguration.ephemeral; configuration.httpShouldSetCookies = false
        let session = URLSession(configuration: configuration, delegate: ProxyNoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let response = response as? HTTPURLResponse, (200..<(callback ? 400 : 300)).contains(response.statusCode),
              response.expectedContentLength <= 1048576 else { throw failure() }
        var data = Data()
        for try await byte in bytes { guard data.count < 1048576 else { throw failure() }; data.append(byte) }
        try await live(current)
        if callback { return [:] }
        guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw failure() }
        return value
    }
    private static func accountFiles(_ current: ProxyLease) async throws -> [[String: Any]] {
        let result = try await json(current, route: "/auth-files")
        guard let files = result["files"] as? [[String: Any]], files.count <= 16 else { throw failure() }
        var names = Set<String>()
        for file in files {
            guard file["provider"] as? String == channels[current.provider], let name = file["name"] as? String,
                  name.range(of: #"^[^/\\\x00-\x1f]{1,250}\.json$"#, options: .regularExpression) != nil,
                  names.insert(name).inserted, file["disabled"] is Bool else { throw failure() }
        }
        return files
    }
    // Keep prior accounts stored, with only the freshly signed-in account enabled.
    // https://help.router-for.me/management/api#auth-file-extensions
    private static func selectSignedInAccount(_ current: ProxyLease, previous: Set<String>) async throws {
        let files = try await accountFiles(current)
        let active = files.filter { $0["disabled"] as? Bool == false }
        let fresh = active.filter { !previous.contains($0["name"] as! String) }
        guard let selected = fresh.count == 1 ? fresh.first : active.count == 1 ? active.first : nil,
              selected["unavailable"] as? Bool == false, selected["status"] as? String == "active" else { throw failure() }
        for file in active where file["name"] as? String != selected["name"] as? String {
            _ = try await json(current, route: "/auth-files/status", body: ["name": file["name"] as! String, "disabled": true], method: "PATCH")
        }
        guard !(try await models(current)).isEmpty else { throw failure() }
    }
    private static func models(_ current: ProxyLease) async throws -> [[String: String]] {
        let files = try await accountFiles(current).filter { $0["disabled"] as? Bool == false }
        guard files.count <= 1 else { throw failure() }
        guard let account = files.first else { return [] }
        guard account["provider"] as? String == channels[current.provider], let name = account["name"] as? String,
              name.range(of: #"^[^/\\\x00-\x1f]{1,250}\.json$"#, options: .regularExpression) != nil else { throw failure() }
        guard account["disabled"] as? Bool == false, account["unavailable"] as? Bool == false, account["status"] as? String == "active" else { return [] }
        var query = URLComponents(); query.queryItems = [URLQueryItem(name: "name", value: name)]
        let registered = try await json(current, route: "/auth-files/models?\(query.percentEncodedQuery!)")
        let definitions = try await json(current, route: "/model-definitions/\(channels[current.provider]!)")
        let offered = try await json(current, route: "/v1/models", management: false)
        guard let records = registered["models"] as? [[String: Any]], records.count <= 512,
              let definitions = definitions["models"] as? [[String: Any]], definitions.count <= 512,
              let offered = offered["data"] as? [[String: Any]], offered.count <= 512 else { throw failure() }
        let valid: (String) -> Bool = { $0.range(of: #"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$"#, options: .regularExpression) != nil }
        var registry: [String: String] = [:]
        for entry in records {
            guard let id = entry["id"] as? String, valid(id), registry[id] == nil else { throw failure() }
            registry[id] = entry["display_name"] as? String ?? id
        }
        let textModels = Set(definitions.compactMap { entry -> String? in
            guard let id = entry["id"] as? String, let inputs = entry["supportedInputModalities"] as? [String],
                  let outputs = entry["supportedOutputModalities"] as? [String], inputs.contains(where: { $0.lowercased() == "text" }),
                  !outputs.isEmpty, outputs.allSatisfy({ $0.lowercased() == "text" }) else { return nil }
            return id
        })
        var grokModels: Set<String>?
        if current.provider == "grok" {
            guard let index = account["auth_index"] as? String, index.range(of: #"^[A-Za-z0-9_-]{1,256}$"#, options: .regularExpression) != nil else { throw failure() }
            let response = try await json(current, route: "/api-call", body: ["auth_index": index, "method": "GET", "url": "https://cli-chat-proxy.grok.com/v1/models",
                "header": ["Authorization": "Bearer $TOKEN$", "X-XAI-Token-Auth": "xai-grok-cli"]])
            guard response["status_code"] as? Int == 200, let body = response["body"] as? String, body.utf8.count <= 1048576,
                  let bytes = body.data(using: .utf8), let payload = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  let items = payload["data"] as? [[String: Any]], items.count <= 512 else { throw failure() }
            var ids = Set<String>()
            for entry in items { guard let id = (entry["model"] ?? entry["id"]) as? String, valid(id) else { throw failure() }; ids.insert(id) }
            grokModels = ids
        }
        var seen = Set<String>(), result: [[String: String]] = []
        for entry in offered {
            guard let id = entry["id"] as? String, valid(id), seen.insert(id).inserted else { throw failure() }
            guard registry[id] != nil, textModels.contains(id), grokModels?.contains(id) ?? true else { continue }
            let label = (entry["display_name"] ?? entry["name"]) as? String ?? registry[id] ?? id
            result.append(["id": id, "name": !label.isEmpty && label.count <= 200 ? label : id])
        }
        return result
    }
    @objc func models(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        Task { do { let current = try await Self.selected(owner: self.ownerID); resolve(try await Self.models(current)) }
            catch { reject("PROXY_MODELS", "The connected account model catalog is unavailable", nil) } }
    }
    private static func accountID(_ file: [String: Any]) -> String {
        SHA256.hash(data: Data((file["name"] as! String).utf8)).map { String(format: "%02x", $0) }.joined()
    }
    @objc func accounts(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        Task { do {
            let current = try await Self.selected(owner: self.ownerID)
            let files = try await Self.accountFiles(current)
            resolve(files.map { file -> [String: Any] in
                let id = Self.accountID(file)
                let label = (file["email"] ?? file["label"]) as? String
                return ["id": id, "label": label.flatMap { !$0.isEmpty && $0.count <= 256 ? $0 : nil } ?? "Account \(id.prefix(8))",
                        "selected": file["disabled"] as? Bool == false]
            })
        } catch { reject("PROXY_ACCOUNTS", "Stored provider accounts are unavailable", nil) } }
    }
    @objc func selectAccount(_ id: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        Task { do {
            guard id.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil else { throw Self.failure() }
            let current = try await Self.selected(owner: self.ownerID), files = try await Self.accountFiles(current)
            guard let selected = files.first(where: { Self.accountID($0) == id }) else { throw Self.failure() }
            do {
                for file in files where Self.accountID(file) != id {
                    _ = try await Self.json(current, route: "/auth-files/status",
                        body: ["name": file["name"] as! String, "disabled": true], method: "PATCH")
                }
                _ = try await Self.json(current, route: "/auth-files/status", body: ["name": selected["name"] as! String, "disabled": false], method: "PATCH")
                guard !(try await Self.models(current)).isEmpty else { throw Self.failure() }
                resolve(nil)
            } catch {
                for file in files { _ = try? await Self.json(current, route: "/auth-files/status",
                    body: ["name": file["name"] as! String, "disabled": file["disabled"] as! Bool], method: "PATCH") }
                throw error
            }
        } catch { reject("PROXY_ACCOUNT", "The selected account is unavailable; reconnect it before use", nil) } }
    }
    private func closeBrowser() {
        codePromptStartup?.finish(CancellationError()); codePromptStartup = nil
        codePrompt?.dismiss(animated: true); codePrompt = nil
        browser?.delegate = nil; browser?.dismiss(animated: true); browser = nil
        callbackListener?.cancel(); callbackListener = nil
        callbackConnections.forEach { $0.cancel() }; callbackConnections = []; pendingState = nil
    }
    @objc func authorize(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        beginAuthorization(forceLogin: false, resolve: resolve, reject: reject)
    }
    @objc func reauthorize(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        beginAuthorization(forceLogin: true, resolve: resolve, reject: reject)
    }
    private func beginAuthorization(forceLogin: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        guard authorization == nil, UIApplication.shared.applicationState == .active else { reject("PROXY_BUSY", "Sign-in requires the foreground app and no other login", nil); return }
        authGeneration &+= 1; let epoch = authGeneration
        authorization = Task { @MainActor in
            var ownedHandle: String?
            do {
                let current = try await Self.selected(owner: self.ownerID); ownedHandle = current.handle
                if !forceLogin {
                    if !(try await Self.models(current)).isEmpty { self.authorization = nil; resolve(nil); return }
                }
                let previousFiles = try await Self.accountFiles(current)
                let previous = Set(previousFiles.filter { $0["disabled"] as? Bool == false }.compactMap { $0["name"] as? String })
                let webUI = current.provider == "claude" ? "false" : "true"
                let result = try await Self.json(current, route: "/\(Self.routes[current.provider]!)?is_webui=\(webUI)")
                guard let state = result["state"] as? String, !state.isEmpty, state.count <= 256,
                      let address = result["url"] as? String, let url = URL(string: address), url.scheme == "https",
                      let host = url.host, Self.hosts[current.provider]?.contains(host) == true,
                      url.user == nil, url.password == nil, url.port == nil else { throw Self.failure() }
                try Task.checkCancellation(); guard epoch == self.authGeneration else { throw CancellationError() }
                self.pendingState = state
                if current.provider == "claude" { try await self.startCallback(current, state: state) }
                if let code = result["user_code"] as? String, !code.isEmpty, code.count <= 128, !url.absoluteString.contains(code) {
                    try await self.showDeviceCode(code)
                }
                try Task.checkCancellation()
                guard let presenter = RCTPresentedViewController(), self.browser == nil else { throw Self.failure() }
                let browser = SFSafariViewController(url: url); browser.delegate = self; self.browser = browser
                presenter.present(browser, animated: true)
                for _ in 0..<300 {
                    try await Task.sleep(nanoseconds: 1_000_000_000)
                    var query = URLComponents(); query.queryItems = [URLQueryItem(name: "state", value: state)]
                    let status = try await Self.json(current, route: "/get-auth-status?\(query.percentEncodedQuery!)")
                    guard epoch == self.authGeneration else { throw CancellationError() }
                    if status["status"] as? String == "ok" {
                        try await Self.selectSignedInAccount(current, previous: previous)
                        self.closeBrowser(); self.authorization = nil; resolve(nil); return
                    }
                    guard status["status"] as? String == "wait" else { throw Self.failure() }
                }
                throw Self.failure("Sign-in timed out")
            } catch {
                if epoch == self.authGeneration { self.closeBrowser(); self.authorization = nil }
                reject("PROXY_SIGN_IN", error is CancellationError ? "Sign-in cancelled" : "OAuth sign-in did not complete. Try again.", nil)
                // A retry queues behind cleanup; an old attempt must never stop a newer provider.
                let failedHandle = ownedHandle
                Self.worker.async {
#if AGLIT_PROXY_EMBEDDED
                    if Self.lease?.handle == failedHandle { try? Self.stopOwned() }
#endif
                }
            }
        }
    }
    @MainActor private func showDeviceCode(_ code: String) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            guard let presenter = RCTPresentedViewController() else { continuation.resume(throwing: Self.failure()); return }
            let startup = ProxyCallbackStartup(continuation); codePromptStartup = startup
            let alert = UIAlertController(title: "Provider sign-in code", message: "If asked, enter this code: \(code)", preferredStyle: .alert)
            codePrompt = alert
            let complete: @MainActor (Bool, Bool) -> Void = { [weak self, weak alert] copy, cancelled in
                guard let alert else { startup.finish(CancellationError()); return }
                if copy { UIPasteboard.general.string = code }
                alert.dismiss(animated: true) {
                    self?.codePrompt = nil; self?.codePromptStartup = nil
                    startup.finish(cancelled ? CancellationError() : nil)
                }
            }
            alert.addAction(UIAlertAction(title: "Continue", style: .default) { _ in complete(false, false) })
            alert.addAction(UIAlertAction(title: "Copy and continue", style: .default) { _ in complete(true, false) })
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in complete(false, true) })
            presenter.present(alert, animated: true)
        }
    }
    private func startCallback(_ current: ProxyLease, state: String) async throws {
        let parameters = NWParameters.tcp; parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 54545)
        let listener = try NWListener(using: parameters); callbackListener = listener
        listener.newConnectionHandler = { [weak self] connection in
            DispatchQueue.main.async {
                guard let self, self.callbackListener === listener, self.callbackConnections.count < 4 else { connection.cancel(); return }
                self.callbackConnections.append(connection)
                connection.stateUpdateHandler = { [weak self, weak tracked = connection] status in
                    if case .cancelled = status { self?.callbackConnections.removeAll { $0 === tracked }; tracked?.stateUpdateHandler = nil }
                }
                connection.start(queue: .main)
                self.receiveCallback(connection, current: current, state: state, buffered: Data())
                DispatchQueue.main.asyncAfter(deadline: .now() + 20) { connection.cancel() }
            }
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let startup = ProxyCallbackStartup(continuation)
            listener.stateUpdateHandler = { status in
                switch status {
                case .ready: if startup.finish() { listener.stateUpdateHandler = nil }
                case .failed, .cancelled:
                    if startup.finish(Self.failure("The local OAuth callback port is unavailable")) { listener.stateUpdateHandler = nil }
                default: break
                }
            }
            listener.start(queue: .main)
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                if startup.finish(Self.failure("The local OAuth callback did not start")) { listener.stateUpdateHandler = nil; listener.cancel() }
            }
        }
    }
    private func receiveCallback(_ connection: NWConnection, current: ProxyLease, state: String, buffered: Data) {
        guard buffered.count < 8192 else { connection.cancel(); return }
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192 - buffered.count) { [weak self] next, _, complete, error in
            guard let self, self.pendingState == state, let next, error == nil else { connection.cancel(); return }
            var data = buffered; data.append(next)
            guard let boundary = data.range(of: Data("\r\n".utf8)) else {
                if !complete && !next.isEmpty { self.receiveCallback(connection, current: current, state: state, buffered: data) }
                else { connection.cancel() }
                return
            }
            guard let first = String(data: data[..<boundary.lowerBound], encoding: .utf8) else { connection.cancel(); return }
            let parts = first.split(separator: " ")
            guard parts.count == 3, parts[0] == "GET", let url = URLComponents(string: "http://localhost:54545\(parts[1])"),
                  url.path == "/callback", let items = url.queryItems,
                  items.filter({ $0.name == "state" }).count == 1, items.first(where: { $0.name == "state" })?.value == state,
                  items.allSatisfy({ ["state", "code", "error", "error_description"].contains($0.name) }),
                  Set(items.map(\.name)).count == items.count,
                  items.contains(where: { $0.name == "code" && !($0.value ?? "").isEmpty }) != items.contains(where: { $0.name == "error" }) else { connection.cancel(); return }
            Task { @MainActor in
                do {
                    var forward = url
                    forward.queryItems = items.filter { ["state", "code", "error"].contains($0.name) }
                    _ = try await Self.json(current, route: "/anthropic/callback?\(forward.percentEncodedQuery ?? "")", management: false, callback: true)
                    let body = "Sign-in received. Return to the app."
                    let response = Data("HTTP/1.1 200 OK\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)".utf8)
                    connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
                } catch { connection.cancel() }
            }
        }
    }
    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
        guard controller === browser else { return }; authorization?.cancel(); closeBrowser()
    }
    @objc func stop(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        authGeneration &+= 1; authorization?.cancel(); authorization = nil; closeBrowser()
        Self.worker.async {
#if AGLIT_PROXY_EMBEDDED
            do { if Self.lease?.owner == self.ownerID { try Self.stopOwned() }; resolve(nil) } catch { reject("PROXY_STOP", "Provider is still stopping. Try again.", nil) }
#else
            resolve(nil)
#endif
        }
    }
    static func codexPort(namespace: String) throws -> UInt16 {
        try worker.sync {
            guard let current = lease else { return 0 }
            guard current.namespace == namespace, let port = UInt16(exactly: current.port), port > 0
            else { throw failure("Provider account changed") }
            return port
        }
    }
    /** The app-server sees only an environment header name; the ephemeral nonce is never persisted in its config. */
    static func prepareCodexMessage(_ message: String, namespace: String) throws -> String {
        try worker.sync {
            guard let current = lease else { return message }
            guard current.namespace == namespace, current.port > 0 else { throw failure("Provider account changed") }
            guard let data = message.data(using: .utf8), var request = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let method = request["method"] as? String, ["thread/start", "thread/resume"].contains(method) else { return message }
            var params = request["params"] as? [String: Any] ?? [:]
            var config = params["config"] as? [String: Any] ?? [:]
            config["model_providers"] = ["aglit-mobile-proxy": ["name": "On-device OAuth provider", "base_url": "http://127.0.0.1:\(current.port)/v1",
                "wire_api": "responses", "requires_openai_auth": false, "supports_websockets": false,
                "env_http_headers": ["Authorization": headerVariable]]]
            params["config"] = config; params["modelProvider"] = "aglit-mobile-proxy"; request["params"] = params
            return String(data: try JSONSerialization.data(withJSONObject: request), encoding: .utf8)!
        }
    }
    @objc func invalidate() {
        DispatchQueue.main.async { self.authGeneration &+= 1; self.authorization?.cancel(); self.authorization = nil; self.closeBrowser() }
        Self.worker.async {
#if AGLIT_PROXY_EMBEDDED
            if Self.lease?.owner == self.ownerID { try? Self.stopOwned() }
#endif
        }
    }
}
