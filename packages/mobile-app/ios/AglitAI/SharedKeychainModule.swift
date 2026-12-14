//
//  SharedKeychainModule.swift
//  AglitAI
//
//  Native module for storing encryption keys in shared keychain
//  accessible by both main app and NotificationService extension.
//

import Foundation
import Security
import CryptoKit
import os.log
import React
import UserNotifications

@objc(SharedKeychainModule)
class SharedKeychainModule: NSObject {

    // CPU-only React Native methods. No keychain lookups, persistence or WebView
    // exposure. Only accelerate the standard encodings emitted by this app.
    @objc(signSessionEd25519:message:)
    func signSessionEd25519(_ encoded: String, message: String) -> NSString? {
        guard let pair = Data(base64Encoded: encoded), pair.count == 64,
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: pair.prefix(32)),
              key.publicKey.rawRepresentation == pair.suffix(32),
              let signature = try? key.signature(for: Data(message.utf8)) else { return nil }
        return signature.base64EncodedString() as NSString
    }

    // The wire format carries the nonce separately and appends the
    // 16-byte tag to the ciphertext. Never return unauthenticated bytes.
    @objc(openSessionGCM:nonce:ciphertext:)
    func openSessionGCM(_ bytes: [NSNumber], nonce: String, ciphertext: String) -> NSString? {
        guard bytes.count == 32, bytes.allSatisfy({ $0.intValue >= 0 && $0.intValue <= 255 }),
              let iv = Data(base64Encoded: nonce), iv.count == 12,
              let sealed = Data(base64Encoded: ciphertext), sealed.count >= 16,
              let box = try? AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: iv),
                                              ciphertext: sealed.dropLast(16), tag: sealed.suffix(16)),
              let clear = try? AES.GCM.open(box, using: SymmetricKey(data: Data(bytes.map { $0.uint8Value }))),
              let json = String(data: clear, encoding: .utf8) else { return nil }
        return json as NSString
    }

    @objc(sessionPublicKeyP256:)
    func sessionPublicKeyP256(_ encoded: String) -> NSString? {
        guard let scalar = Data(base64Encoded: encoded), scalar.count == 32,
              let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: scalar) else { return nil }
        return key.publicKey.derRepresentation.base64EncodedString() as NSString
    }

    @objc(deriveSessionP256:peer:)
    func deriveSessionP256(_ encoded: String, peer: String) -> NSArray? {
        guard let scalar = Data(base64Encoded: encoded), scalar.count == 32,
              let bytes = Data(base64Encoded: peer), bytes.count == 65 || bytes.count == 91,
              let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: scalar),
              let other = try? P256.KeyAgreement.PublicKey(x963Representation: bytes.suffix(65)),
              let shared = try? key.sharedSecretFromKeyAgreement(with: other) else { return nil }
        // Same SHA-256 of the 32-byte X coordinate as the shared runtime.
        return shared.withUnsafeBytes { raw in
            SHA256.hash(data: Data(raw)).map { NSNumber(value: $0) } as NSArray
        }
    }

    private static let keychainAccessGroupSuffix = "group.ai.aglit.mobile.shared"
    private static let encryptionKeyService = "ai.aglit.mobile.encryptionPrivateKey"

    private static func resolveKeychainAccessGroup() -> String {
        guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String,
              !prefix.isEmpty else {
            return keychainAccessGroupSuffix
        }

        let normalizedPrefix = prefix.hasSuffix(".") ? prefix : "\(prefix)."
        return "\(normalizedPrefix)\(keychainAccessGroupSuffix)"
    }

    static func verifiedNotificationPayload(_ userInfo: [AnyHashable: Any], recordReplay: Bool = false) -> [String: Any]? {
        var encrypted = userInfo["encryptedPayload"] as? [String: Any]
        if encrypted == nil, let text = userInfo["encryptedPayload"] as? String,
           let data = text.data(using: .utf8) {
            encrypted = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        guard let encrypted else { return nil }
        return NativeNotificationVerifier().verifiedPayload(encrypted, recordReplay: recordReplay)
    }

    // The OS can present content only after the native extension has decrypted it.
    // Verify the receipt and displayed text on the same queue as trust mutations.
    static func canPresentForegroundNotification(_ request: UNNotificationRequest) -> Bool {
        guard Thread.isMainThread, request.trigger is UNPushNotificationTrigger,
              request.content.userInfo["_aglitForegroundPresentationToken"] == nil,
              let trust = foregroundTrust(),
              let encrypted = encryptedNotificationPayload(request.content.userInfo),
              let auth = encrypted["authentication"] as? [String: Any],
              auth["recipientAccountHash"] as? String == trust.account else { return false }
        guard let digest = notificationEnvelopeDigest(encrypted),
              let signedExpires = auth["expiresAt"] as? NSNumber else { return false }
        let binding = ["aglit-foreground-v1", trust.account, trust.generation, request.identifier, digest].joined(separator: "\n")
        let receiptId = SHA256.hash(data: Data(binding.utf8)).map { String(format: "%02x", $0) }.joined()
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.aglit.mobile.notificationPresentation",
            kSecAttrAccount as String: receiptId,
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup()]
        var read = query
        read[kSecReturnData as String] = true
        read[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        let status = SecItemCopyMatching(read as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data, data.count <= 4096,
              let receipt = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(receipt.keys) == Set(["account", "generation", "requestId", "envelopeHash", "expiresAt"]),
              receipt["account"] as? String == trust.account,
              receipt["generation"] as? String == trust.generation,
              receipt["requestId"] as? String == request.identifier,
              receipt["envelopeHash"] as? String == digest,
              let expires = receipt["expiresAt"] as? NSNumber,
              expires.int64Value > Int64(Date().timeIntervalSince1970 * 1000),
              expires.int64Value <= signedExpires.int64Value,
              let payload = NativeNotificationVerifier().verifiedPayload(encrypted, recordReplay: false) else {
            return false
        }
        let body = ["message", "body", "toolReason", "actionLabel"].lazy.compactMap { key -> String? in
            guard let text = payload[key] as? String else { return nil }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }.first
        guard let body, request.content.body == body,
              request.content.title == (payload["title"] as? String ?? ""),
              request.content.subtitle == (payload["subtitle"] as? String ?? ""),
              isVerifiedActionCategory(request.content.categoryIdentifier, payload: payload),
              foregroundTrustMatches(trust.account, generation: trust.generation) else { return false }
        return SecItemDelete(query as CFDictionary) == errSecSuccess
    }

    private static func isVerifiedActionCategory(_ category: String, payload: [String: Any]) -> Bool {
        if category.isEmpty || category == "notification_open" { return true }
        func has(_ key: String) -> Bool {
            guard let value = payload[key] as? String else { return false }
            return !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        guard has("employeeId") else { return false }
        switch (category, payload["type"] as? String) {
        case ("tool_approval", "tool_approval_required"), ("tool_approval_resource", "tool_approval_required"): return has("id")
        case ("session_reply", "task_clarification_required"), ("session_reply", "session_completed"),
             ("session_reply", "task_updated"):
            return has("sessionId")
        case ("task_actions", "task_created"), ("task_actions", "task_updated"),
             ("task_actions", "task_clarification_required"), ("task_actions", "session_completed"),
             ("task_actions", "session_error"), ("task_actions", "agent_message"):
            return has("sessionId")
        case ("task_management", "task_created"), ("task_management", "task_updated"):
            return has("sessionId") && has("taskId") && payload["pipelineId"] == nil
        case ("todo_actions", "todo_completed"), ("todo_actions", "todo_cancelled"):
            return has("sessionId") && has("todoId")
        default: return false
        }
    }

    static func foregroundTrustMatches(_ account: String, generation: String) -> Bool {
        guard Thread.isMainThread, let trust = foregroundTrust() else { return false }
        return trust.account == account && trust.generation == generation
    }

    private static func foregroundTrust() -> (account: String, generation: String)? {
        guard notificationTrustIsEnabled() else { return nil }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: notificationTrustService,
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let trust = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let account = trust["activeAccountHash"] as? String, !account.isEmpty,
              let generation = trust["generation"] as? String, UUID(uuidString: generation) != nil else { return nil }
        return (account, generation)
    }

    private static func notificationEnvelopeDigest(_ encrypted: [String: Any]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: encrypted, options: [.sortedKeys]) else { return nil }
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func encryptedNotificationPayload(_ userInfo: [AnyHashable: Any]) -> [String: Any]? {
        if let encrypted = userInfo["encryptedPayload"] as? [String: Any] { return encrypted }
        guard let text = userInfo["encryptedPayload"] as? String, let data = text.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    // Capability marker for shells that retain both approval and Reply responses.
    @objc
    func pendingNotificationActions(_ resolver: @escaping RCTPromiseResolveBlock,
                                    rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            resolver(AglitNotificationApprovalExecution.shared.pendingResponses())
        }
    }

    @objc
    func pendingNotificationApprovals(_ resolver: @escaping RCTPromiseResolveBlock,
                                      rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            resolver(AglitNotificationApprovalExecution.shared.pendingResponses())
        }
    }

    @objc
    func notificationApprovalDeadline(_ key: String, resolver: @escaping RCTPromiseResolveBlock,
                                      rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            if let deadline = AglitNotificationApprovalExecution.shared.deadline(key) {
                resolver(deadline)
            } else {
                resolver(NSNull())
            }
        }
    }

    @objc
    func finishNotificationApproval(_ key: String, resolver: @escaping RCTPromiseResolveBlock,
                                    rejecter: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            AglitNotificationApprovalExecution.shared.finish(key)
            resolver(nil)
        }
    }

    @objc
    func readNotificationServiceStages(_ resolver: @escaping RCTPromiseResolveBlock,
                                       rejecter: @escaping RCTPromiseRejectBlock) {
        guard let defaults = UserDefaults(suiteName: "group.ai.aglit.mobile.shared") else {
            resolver([]); return
        }
        defaults.synchronize()
        let key = "notification-service-stages-v1"
        let stages = defaults.stringArray(forKey: key) ?? []
        resolver(stages)
    }

    @objc
    func acknowledgeNotificationServiceStages(_ stages: NSArray, resolver: @escaping RCTPromiseResolveBlock,
                                              rejecter: @escaping RCTPromiseRejectBlock) {
        guard let defaults = UserDefaults(suiteName: "group.ai.aglit.mobile.shared"),
              let received = stages as? [String], !received.isEmpty else {
            resolver(false); return
        }
        defaults.synchronize()
        let key = "notification-service-stages-v1"
        let current = defaults.stringArray(forKey: key) ?? []
        guard Array(current.prefix(received.count)) == received else {
            resolver(false); return
        }
        defaults.set(Array(current.dropFirst(received.count)), forKey: key)
        resolver(defaults.synchronize())
    }

    @objc
    func setNotificationKeyFingerprint(_ publicKeyBase64: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        guard let data = Data(base64Encoded: publicKeyBase64), !data.isEmpty else {
            rejecter("INVALID_KEY", "Notification public key is invalid", nil); return
        }
        // iOS verifies the fingerprint against the actual private key when receiving.
        resolver(true)
    }

    private static func notificationDenyMarker(_ denied: Bool) -> Bool {
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group.ai.aglit.mobile.shared") else { return false }
        let marker = container.appendingPathComponent("notification-trust-state-v1")
        let state = Data([denied ? 1 : 0])
        do {
            // Commit the deny state before changing Keychain trust. App and extension
            // read the same atomic file; missing or unreadable state always denies.
            try state.write(to: marker, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return try Data(contentsOf: marker) == state
        } catch { return false }
    }

    fileprivate static func notificationTrustIsEnabled() -> Bool {
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group.ai.aglit.mobile.shared"),
              let state = try? Data(contentsOf: container.appendingPathComponent("notification-trust-state-v1"))
        else { return false }
        return state == Data([0])
    }

    private static let notificationTrustService = "ai.aglit.mobile.notificationTrust"

    private static func storedNotificationTrust() -> [String: Any]? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: notificationTrustService,
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    // Called only after native authentication restoration has settled. A cold
    // start must not destroy pinned senders while their desktops are offline.
    @objc
    func activateNotificationAccount(_ userEmail: String, resolver: @escaping RCTPromiseResolveBlock,
                                     rejecter: @escaping RCTPromiseRejectBlock) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { self.activateNotificationAccount(userEmail, resolver: resolver, rejecter: rejecter) }
            return
        }
        let email = userEmail.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let accountHash = SHA256.hash(data: Data(email.utf8)).map { String(format: "%02x", $0) }.joined()
        if !email.isEmpty, let trust = Self.storedNotificationTrust(),
           trust["activeAccountHash"] as? String == accountHash,
           let generation = trust["generation"] as? String, UUID(uuidString: generation) != nil,
           let anchors = trust["anchors"] as? [String: String], !anchors.isEmpty,
           anchors.allSatisfy({ !$0.key.isEmpty && $0.value.contains("BEGIN PUBLIC KEY") }) {
            guard Self.notificationTrustIsEnabled() || Self.notificationDenyMarker(false) else {
                rejecter("KEYCHAIN_ERROR", "Cannot activate notification trust", nil); return
            }
            resolver(true)
            return
        }
        // A different account cannot inherit the previous account's senders.
        clearNotificationTrust({ _ in resolver(false) }, rejecter: rejecter)
    }

    @objc
    func setNotificationTrust(_ userEmail: String, deviceId: String, managedPublicKeyPem: String,
                              resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { self.setNotificationTrust(userEmail, deviceId: deviceId, managedPublicKeyPem: managedPublicKeyPem, resolver: resolver, rejecter: rejecter) }
            return
        }
        let email = userEmail.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !email.isEmpty, !deviceId.isEmpty, managedPublicKeyPem.contains("BEGIN PUBLIC KEY") else {
            rejecter("INVALID_TRUST", "Notification trust identity is incomplete", nil); return
        }
        let accountHash = SHA256.hash(data: Data(email.utf8)).map { String(format: "%02x", $0) }.joined()
        let previous = Self.storedNotificationTrust()
        if Self.notificationTrustIsEnabled(), previous?["activeAccountHash"] as? String == accountHash,
           let generation = previous?["generation"] as? String, UUID(uuidString: generation) != nil,
           (previous?["anchors"] as? [String: String])?[deviceId] == managedPublicKeyPem {
            // Routine enrollment retries must not revoke an in-flight alert or
            // replace the account generation that its presentation verified.
            resolver(true)
            return
        }
        AglitForegroundNotificationPresenter.shared.revoke()
        guard Self.notificationDenyMarker(true) else {
            rejecter("KEYCHAIN_ERROR", "Cannot persist notification deny marker", nil); return
        }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.notificationTrustService,
            kSecAttrAccessGroup as String: Self.resolveKeychainAccessGroup()]
        var anchors: [String: String] = [:]
        if let previous,
           previous["activeAccountHash"] as? String == accountHash {
            anchors = previous["anchors"] as? [String: String] ?? [:]
        }
        anchors[deviceId] = managedPublicKeyPem
        guard let data = try? JSONSerialization.data(withJSONObject: ["activeAccountHash": accountHash, "generation": UUID().uuidString, "anchors": anchors]) else {
            rejecter("INVALID_TRUST", "Notification trust cannot be encoded", nil); return
        }
        let updated = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updated == errSecSuccess {
            guard Self.notificationDenyMarker(false) else {
                rejecter("KEYCHAIN_ERROR", "Cannot activate notification trust", nil); return
            }
            resolver(true); return
        }
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let status = updated == errSecItemNotFound ? SecItemAdd(add as CFDictionary, nil) : updated
        if status == errSecSuccess {
            guard Self.notificationDenyMarker(false) else {
                rejecter("KEYCHAIN_ERROR", "Cannot activate notification trust", nil); return
            }
            resolver(true)
        } else { rejecter("KEYCHAIN_ERROR", "Cannot persist verified notification trust", nil) }
    }

    @objc
    func clearNotificationTrust(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { self.clearNotificationTrust(resolver, rejecter: rejecter) }
            return
        }
        AglitForegroundNotificationPresenter.shared.revoke()
        guard Self.notificationDenyMarker(true) else {
            rejecter("KEYCHAIN_ERROR", "Cannot persist notification deny marker", nil); return
        }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.notificationTrustService,
            kSecAttrAccessGroup as String: Self.resolveKeychainAccessGroup()]
        let status = SecItemDelete(query as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { resolver(true) }
        else { rejecter("KEYCHAIN_ERROR", "Cannot clear notification trust", nil) }
    }

    /// Store the encryption private key in the shared keychain
    @objc
    func storeEncryptionKey(_ privateKeyBase64: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { self.storeEncryptionKey(privateKeyBase64, resolver: resolver, rejecter: rejecter) }
            return
        }
        AglitForegroundNotificationPresenter.shared.revoke()
        guard let data = privateKeyBase64.data(using: .utf8) else {
            rejecter("INVALID_DATA", "Failed to encode private key", nil)
            return
        }

        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()

        // Delete existing key first
        let deleteQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup
        ]
        SecItemDelete(deleteQuery as CFDictionary)

        // Add new key
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock
        ]

        let status = SecItemAdd(addQuery as CFDictionary, nil)

        if status == errSecSuccess {
            NSLog("[SharedKeychain] Successfully stored encryption key")
            resolver(true)
        } else {
            NSLog("[SharedKeychain] Failed to store encryption key: %d", status)
            rejecter("KEYCHAIN_ERROR", "Failed to store key in keychain: \(status)", nil)
        }
    }

    /// Retrieve the encryption private key from the shared keychain
    @objc
    func getEncryptionKey(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        if status == errSecSuccess, let data = result as? Data, let string = String(data: data, encoding: .utf8) {
            NSLog("[SharedKeychain] Successfully retrieved encryption key")
            resolver(string)
        } else if status == errSecItemNotFound {
            NSLog("[SharedKeychain] No encryption key found")
            resolver(nil)
        } else {
            NSLog("[SharedKeychain] Failed to retrieve encryption key: %d", status)
            rejecter("KEYCHAIN_ERROR", "Failed to retrieve key from keychain: \(status)", nil)
        }
    }

    /// Delete the encryption private key from the shared keychain
    @objc
    func deleteEncryptionKey(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { self.deleteEncryptionKey(resolver, rejecter: rejecter) }
            return
        }
        AglitForegroundNotificationPresenter.shared.revoke()
        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup
        ]

        let status = SecItemDelete(query as CFDictionary)

        if status == errSecSuccess || status == errSecItemNotFound {
            NSLog("[SharedKeychain] Successfully deleted encryption key")
            resolver(true)
        } else {
            NSLog("[SharedKeychain] Failed to delete encryption key: %d", status)
            rejecter("KEYCHAIN_ERROR", "Failed to delete key from keychain: \(status)", nil)
        }
    }

    /// Check if encryption key exists in shared keychain
    @objc
    func hasEncryptionKey(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup,
            kSecReturnData as String: false
        ]

        let status = SecItemCopyMatching(query as CFDictionary, nil)
        resolver(status == errSecSuccess)
    }

    @objc
    static func requiresMainQueueSetup() -> Bool {
        return false
    }
}

private let logger = OSLog(subsystem: "ai.aglit.mobile", category: "NotificationVerification")
private let keychainAccessGroupSuffix = "group.ai.aglit.mobile.shared"
private let encryptionKeyKeychainKey = "ai.aglit.mobile.encryptionPrivateKey"
private final class NativeNotificationVerifier {
    func verifiedPayload(_ encrypted: [String: Any], recordReplay: Bool = false) -> [String: Any]? {
        guard verifyNotificationSender(encrypted, recordReplay: recordReplay),
              let sender = encrypted["senderPublicKey"] as? String,
              let envelope = encrypted["envelope"] as? [String: Any],
              let data = decryptEnvelopeData(senderPublicKeyBase64: sender, envelope: envelope),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return payload
    }
    private func verifyNotificationSender(_ encrypted: [String: Any], recordReplay: Bool) -> Bool {
        guard SharedKeychainModule.notificationTrustIsEnabled() else { return false }
        guard let auth = encrypted["authentication"] as? [String: Any],
              (auth["version"] as? NSNumber)?.intValue == 1,
              let source = auth["sourceDeviceId"] as? String,
              let account = auth["recipientAccountHash"] as? String,
              let fingerprint = auth["recipientKeyFingerprint"] as? String,
              let created = auth["createdAt"] as? NSNumber,
              let expires = auth["expiresAt"] as? NSNumber,
              let messageId = auth["messageId"] as? String, UUID(uuidString: messageId) != nil,
              let sender = encrypted["senderPublicKey"] as? String,
              let envelope = encrypted["envelope"] as? [String: Any],
              let nonce = envelope["nonce"] as? String,
              let ciphertext = envelope["ciphertext"] as? String,
              let signatureText = auth["signature"] as? String,
              let signature = Data(base64Encoded: signatureText),
              let privateText = getPrivateKeyFromKeychain(), let privateData = Data(base64Encoded: privateText),
              let privateKey = try? importPrivateKey(from: privateData) else { return false }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let createdAt = created.int64Value, expiresAt = expires.int64Value
        guard createdAt <= now + 60_000, expiresAt > now, expiresAt > createdAt,
              expiresAt - createdAt <= 86_400_000 else { return false }
        let actualFingerprint = SHA256.hash(data: privateKey.publicKey.derRepresentation)
            .map { String(format: "%02x", $0) }.joined()
        guard fingerprint == actualFingerprint else { return false }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.aglit.mobile.notificationTrust",
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let trustData = result as? Data,
              let trust = try? JSONSerialization.jsonObject(with: trustData) as? [String: Any],
              trust["activeAccountHash"] as? String == account,
              let anchors = trust["anchors"] as? [String: String],
              let pem = anchors[source], let keyData = rsaKeyData(pem),
              let key = SecKeyCreateWithData(keyData as CFData,
                [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary, nil)
        else { return false }
        let canonical = ["aglit-notification-v1", source, account, fingerprint,
            String(createdAt), String(expiresAt), messageId, sender, nonce, ciphertext].joined(separator: "\n")
        guard SecKeyVerifySignature(key, .rsaSignatureMessagePKCS1v15SHA256,
            Data(canonical.utf8) as CFData, signature as CFData, nil) else { return false }
        if !recordReplay { return true }
        var all: AnyObject?
        let list: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.aglit.mobile.notificationReplay",
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecReturnAttributes as String: true, kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll]
        let listStatus = SecItemCopyMatching(list as CFDictionary, &all)
        guard listStatus == errSecSuccess || listStatus == errSecItemNotFound else { return false }
        // Retain every unexpired proof so high notification volume cannot reject new messages.
        for row in (all as? [[String: Any]] ?? []) {
            guard let id = row[kSecAttrAccount as String] as? String,
                  let data = row[kSecValueData as String] as? Data,
                  let text = String(data: data, encoding: .utf8), let expiry = Int64(text) else { return false }
            if expiry <= now {
                SecItemDelete([kSecClass as String: kSecClassGenericPassword,
                    kSecAttrService as String: "ai.aglit.mobile.notificationReplay",
                    kSecAttrAccount as String: id,
                    kSecAttrAccessGroup as String: resolveKeychainAccessGroup()] as CFDictionary)
            }
        }
        let replayId = SHA256.hash(data: Data("\(account)\n\(source)\n\(messageId)".utf8))
            .map { String(format: "%02x", $0) }.joined()
        let replayQuery: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.aglit.mobile.notificationReplay",
            kSecAttrAccount as String: replayId,
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
            kSecValueData as String: Data(String(expiresAt).utf8)]
        // Keychain insertion is atomic across concurrent extension processes.
        guard SecItemAdd(replayQuery as CFDictionary, nil) == errSecSuccess else { return false }
        return true
    }

    private func rsaKeyData(_ pem: String) -> Data? {
        let text = pem.components(separatedBy: .newlines).filter { !$0.hasPrefix("-----") }.joined()
        guard let data = Data(base64Encoded: text) else { return nil }
        let bytes = [UInt8](data)
        func field(_ offset: inout Int, tag: UInt8) -> Range<Int>? {
            guard offset + 2 <= bytes.count, bytes[offset] == tag else { return nil }
            offset += 1
            var length = Int(bytes[offset]); offset += 1
            if length & 0x80 != 0 {
                let count = length & 0x7f
                guard count > 0, count <= 4, offset + count <= bytes.count else { return nil }
                length = 0
                for _ in 0..<count { length = (length << 8) | Int(bytes[offset]); offset += 1 }
            }
            guard length >= 0, offset + length <= bytes.count else { return nil }
            return offset..<(offset + length)
        }
        var offset = 0
        guard let sequence = field(&offset, tag: 0x30) else { return nil }
        offset = sequence.lowerBound
        guard let algorithm = field(&offset, tag: 0x30) else { return nil }
        offset = algorithm.upperBound
        guard let bitString = field(&offset, tag: 0x03), bitString.count > 1,
              bytes[bitString.lowerBound] == 0 else { return nil }
        return Data(bytes[(bitString.lowerBound + 1)..<bitString.upperBound])
    }

    private func decryptEnvelopeData(senderPublicKeyBase64: String, envelope: [String: Any]) -> Data? {
        guard envelope["_aglitEncrypted"] as? Bool == true,
              let algorithm = envelope["algorithm"] as? String,
              algorithm == "AES-256-GCM",
              let nonceBase64 = envelope["nonce"] as? String,
              let ciphertextBase64 = envelope["ciphertext"] as? String else {
            os_log("Invalid encrypted envelope structure", log: logger, type: .error)
            return nil
        }

        guard let privateKeyBase64 = getPrivateKeyFromKeychain() else {
            os_log("Failed to retrieve private key from keychain", log: logger, type: .error)
            return nil
        }

        guard let privateKeyData = Data(base64Encoded: privateKeyBase64),
              let senderPublicKeyData = Data(base64Encoded: senderPublicKeyBase64),
              let nonceData = Data(base64Encoded: nonceBase64),
              let ciphertextData = Data(base64Encoded: ciphertextBase64) else {
            os_log("Failed to decode base64 envelope data", log: logger, type: .error)
            return nil
        }

        do {
            let privateKey = try importPrivateKey(from: privateKeyData)
            let senderPublicKey = try importPublicKey(from: senderPublicKeyData)
            let sharedSecret = try privateKey.sharedSecretFromKeyAgreement(with: senderPublicKey)

            let aesKeyData = sharedSecret.withUnsafeBytes { ptr -> Data in
                let hash = SHA256.hash(data: Data(ptr))
                return Data(hash)
            }
            let aesKey = SymmetricKey(data: aesKeyData)

            let nonce = try AES.GCM.Nonce(data: nonceData)
            let sealedBox = try AES.GCM.SealedBox(
                nonce: nonce,
                ciphertext: ciphertextData.dropLast(16),
                tag: ciphertextData.suffix(16)
            )
            return try AES.GCM.open(sealedBox, using: aesKey)
        } catch {
            os_log("Envelope decryption failed: %{public}@", log: logger, type: .error, error.localizedDescription)
            return nil
        }
    }

    /// Import a P-256 private key from PKCS8 DER format
    private func importPrivateKey(from data: Data) throws -> P256.KeyAgreement.PrivateKey {
        // PKCS8 format for P-256:
        // SEQUENCE { version, algorithm, privateKey }
        // We need to extract the raw 32-byte private key
        // The structure is: 30 81 87 02 01 00 30 13 06 07 2a 86 48 ce 3d 02 01 06 08 2a 86 48 ce 3d 03 01 07 04 6d 30 6b 02 01 01 04 20 [32 bytes] ...

        // Look for the 04 20 marker followed by 32 bytes
        var index = 0
        while index < data.count - 34 {
            if data[index] == 0x04 && data[index + 1] == 0x20 {
                let keyStart = index + 2
                let keyEnd = keyStart + 32
                if keyEnd <= data.count {
                    let rawKey = data[keyStart..<keyEnd]
                    return try P256.KeyAgreement.PrivateKey(rawRepresentation: rawKey)
                }
            }
            index += 1
        }

        // Try parsing as raw key if it's 32 bytes
        if data.count == 32 {
            return try P256.KeyAgreement.PrivateKey(rawRepresentation: data)
        }

        throw NSError(domain: "NotificationService", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to parse PKCS8 private key"])
    }

    /// Import a P-256 public key from SPKI DER format
    private func importPublicKey(from data: Data) throws -> P256.KeyAgreement.PublicKey {
        // SPKI format for P-256:
        // SEQUENCE { algorithm, BIT STRING { 04 [32 bytes x] [32 bytes y] } }
        // The uncompressed public key is 65 bytes: 04 || x || y

        // Look for 04 marker followed by 64 bytes at the end
        if data.count >= 65 {
            let suffix = data.suffix(65)
            if suffix.first == 0x04 {
                return try P256.KeyAgreement.PublicKey(x963Representation: suffix)
            }
        }

        // Try parsing directly as x963 representation
        return try P256.KeyAgreement.PublicKey(x963Representation: data)
    }

    /// Get the device's encryption private key from the shared keychain
    private func getPrivateKeyFromKeychain() -> String? {
        let accessGroup = resolveKeychainAccessGroup()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: encryptionKeyKeychainKey,
            kSecAttrAccessGroup as String: accessGroup,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        if status == errSecSuccess, let data = result as? Data, let string = String(data: data, encoding: .utf8) {
            os_log("Successfully retrieved private key from keychain", log: logger, type: .info)
            return string
        } else {
            os_log("Failed to retrieve private key: %d", log: logger, type: .error, status)
            return nil
        }
    }
    private func resolveKeychainAccessGroup() -> String {
        guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String,
              !prefix.isEmpty else {
            return keychainAccessGroupSuffix
        }

        let normalizedPrefix = prefix.hasSuffix(".") ? prefix : "\(prefix)."
        return "\(normalizedPrefix)\(keychainAccessGroupSuffix)"
    }


}
