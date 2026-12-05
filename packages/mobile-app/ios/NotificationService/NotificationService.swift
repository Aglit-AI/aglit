//
//  NotificationService.swift
//  NotificationService
//
//  Notification Service Extension for Aglit AI
//  Handles rich notifications with:
//  - E2E encrypted payload decryption
//  - Image attachments
//

import UserNotifications
import CryptoKit
import Security
import ImageIO
import CoreFoundation
import CoreGraphics
import os.log

private let logger = OSLog(subsystem: "ai.aglit.mobile.NotificationServiceV2", category: "RichNotification")

// MARK: - Constants
private let keychainAccessGroupSuffix = "group.ai.aglit.mobile.shared"
private let encryptionKeyKeychainKey = "ai.aglit.mobile.encryptionPrivateKey"

// MARK: - Notification Image Format
// Attachment hints must describe the bytes, not an encrypted URL or filename.
// Apple supports JPEG, PNG and GIF image attachments up to 10 MB.
func notificationAttachmentImage(_ data: Data, compactTerminalPreview: Bool = false) -> (data: Data, fileExtension: String)? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let sourceType = CGImageSourceGetType(source) else { return nil }
    let supportedExtensions = ["public.jpeg": "jpg", "public.png": "png", "com.compuserve.gif": "gif"]
    let maximumBytes = 10 * 1024 * 1024
    if !compactTerminalPreview,
       let fileExtension = supportedExtensions[sourceType as String], data.count <= maximumBytes {
        return (data, fileExtension)
    }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: 1280,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true
    ]
    guard var image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
        return nil
    }
    if compactTerminalPreview {
        let maximumHeight = max(1, image.width * 3 / 4)
        if image.height > maximumHeight {
            guard let preview = image.cropping(to: CGRect(x: 0, y: 0, width: image.width, height: maximumHeight)) else {
                return nil
            }
            image = preview
        }
    }
    let output = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(output, "public.png" as CFString, 1, nil) else {
        return nil
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination), output.length <= maximumBytes else { return nil }
    return (output as Data, "png")
}

class NotificationService: UNNotificationServiceExtension {

    var contentHandler: ((UNNotificationContent) -> Void)?
    var bestAttemptContent: UNMutableNotificationContent?
    private let deliveryLock = NSLock()
    private var requestIdentifier = ""
    private var verifiedPresentation: (account: String, generation: String, encrypted: [String: Any])?

    private func unavailableContent() -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = "Aglit AI"
        content.body = "Notification content unavailable."
        return content
    }

    private func recordStage(_ stage: String) {
        // Persist only a bounded outcome code and time for diagnosis on the
        // recipient phone. Never persist notification text or ciphertext here.
        os_log("Notification outcome: %{public}@", log: logger, type: .info, stage)
        guard let defaults = UserDefaults(suiteName: "group.ai.aglit.mobile.shared") else { return }
        var entries = defaults.stringArray(forKey: "notification-service-stages-v1") ?? []
        entries.append("\(Int64(Date().timeIntervalSince1970 * 1000)):\(stage)")
        defaults.set(Array(entries.suffix(64)), forKey: "notification-service-stages-v1")
        defaults.synchronize()
    }

    private func deliver(_ content: UNNotificationContent) {
        // A download callback can finish just before the extension is torn down.
        // Deliver immediately, and let only one callback consume the handler.
        deliveryLock.lock()
        let handler = contentHandler
        let verified = verifiedPresentation
        contentHandler = nil
        deliveryLock.unlock()
        guard let handler = handler else { return }
        NSLog("[NotificationService] Delivering %lu attachment(s)", content.attachments.count)
        guard !content.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let verified,
              let auth = verified.encrypted["authentication"] as? [String: Any],
              let expires = auth["expiresAt"] as? NSNumber,
              expires.int64Value > Int64(Date().timeIntervalSince1970 * 1000),
              notificationAccountIsCurrent(verified.account, generation: verified.generation),
              let presented = content.mutableCopy() as? UNMutableNotificationContent else {
            recordStage("delivered_unavailable")
            handler(unavailableContent())
            return
        }
        // Recheck immediately before handing content to the OS. The app also
        // checks this generation at its actual foreground presentation.
        guard notificationAccountIsCurrent(verified.account, generation: verified.generation) else {
            recordStage("account_changed")
            handler(unavailableContent())
            return
        }
        if notificationImageUrl(from: presented.userInfo) != nil {
            recordStage(presented.attachments.isEmpty ? "proof_image_missing" : "proof_image_handed_off")
        }
        recordStage("delivered_content")
        handler(presented)
    }

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        os_log("NotificationService didReceive called", log: logger, type: .info)
        recordStage("started")

        deliveryLock.lock()
        self.contentHandler = contentHandler
        requestIdentifier = request.identifier
        verifiedPresentation = nil
        deliveryLock.unlock()
        bestAttemptContent = (request.content.mutableCopy() as? UNMutableNotificationContent)

        guard let bestAttemptContent = bestAttemptContent else {
            os_log("Failed to get mutable content", log: logger, type: .error)
            recordStage("mutable_copy_failed")
            deliver(unavailableContent())
            return
        }

        // Log field names only; encrypted image URLs contain bearer capabilities.
        os_log("userInfo keys: %{public}@", log: logger, type: .info, request.content.userInfo.keys.map { String(describing: $0) }.joined(separator: ", "))

        // Clear provider-controlled presentation and actions before any async work.
        // Only a verified, current-account sender can repopulate this content.
        bestAttemptContent.title = ""
        bestAttemptContent.body = ""
        bestAttemptContent.subtitle = ""
        bestAttemptContent.sound = nil
        bestAttemptContent.categoryIdentifier = ""
        bestAttemptContent.attachments = []
        bestAttemptContent.userInfo = [:]
        guard let decryptedData = decryptPayload(from: request.content.userInfo) else {
            recordStage("verification_or_decryption_failed")
            deliver(unavailableContent())
            return
        }
        recordStage("verified")
        if let title = decryptedData["title"] as? String { bestAttemptContent.title = title }
        if let body = notificationBody(from: decryptedData) { bestAttemptContent.body = body }
        // Every verified notification can be opened, including notices without
        // a chat target. Scoped notifications expose their relevant actions.
        bestAttemptContent.categoryIdentifier = "notification_open"
        if nonEmptyString(decryptedData["employeeId"]) != nil {
            switch decryptedData["type"] as? String {
            case "tool_approval_required" where nonEmptyString(decryptedData["id"]) != nil:
                bestAttemptContent.categoryIdentifier = decryptedData["hasApprovalResource"] as? Bool == true
                    && nonEmptyString(decryptedData["sessionId"]) != nil ? "tool_approval_resource" : "tool_approval"
            case "task_clarification_required":
                let hasQuestionTarget = nonEmptyString(decryptedData["nativeQuestionId"]) != nil &&
                    nonEmptyString(decryptedData["id"]) != nil
                let isStalled = decryptedData["clarificationReason"] as? String == "stalled"
                let suggestions = clarificationSuggestions(from: decryptedData["notificationSpec"])
                if decryptedData["nativeQuestionRequiresChat"] as? Bool != true &&
                    nonEmptyString(decryptedData["sessionId"]) != nil &&
                    (decryptedData["notificationSpec"] == nil ? (hasQuestionTarget || isStalled) :
                        (hasQuestionTarget && !isStalled && suggestions != nil)) {
                    bestAttemptContent.categoryIdentifier = "session_reply"
                    if let suggestions {
                        if Bundle.main.bundleIdentifier?.hasSuffix(".staging.NotificationServiceV2") == true {
                            bestAttemptContent.categoryIdentifier = "session_clarification"
                        } else if !bestAttemptContent.body.isEmpty {
                            bestAttemptContent.body += "\n\nSuggested replies: " + suggestions.joined(separator: " · ")
                        }
                    }
                }
            case "task_created", "task_updated",
                 "session_completed", "session_error", "agent_message":
                if nonEmptyString(decryptedData["sessionId"]) != nil {
                    let type = decryptedData["type"] as? String
                    bestAttemptContent.categoryIdentifier = (type == "task_created" || type == "task_updated") &&
                        decryptedData["pipelineId"] == nil && nonEmptyString(decryptedData["taskId"]) != nil
                        ? "task_management" : "task_actions"
                }
            case "todo_completed", "todo_cancelled":
                if nonEmptyString(decryptedData["sessionId"]) != nil && nonEmptyString(decryptedData["todoId"]) != nil {
                    bestAttemptContent.categoryIdentifier = "todo_actions"
                }
            default: break
            }
        }
        if let subtitle = decryptedData["subtitle"] as? String { bestAttemptContent.subtitle = subtitle }
        bestAttemptContent.sound = .default
        bestAttemptContent.userInfo = Dictionary(uniqueKeysWithValues: decryptedData.map { (AnyHashable($0.key), $0.value) })

        if let imageUrl = notificationImageUrl(from: bestAttemptContent.userInfo),
           let url = URL(string: imageUrl) {
            let compactTerminalPreview = (decryptedData["type"] as? String) == "todo_completed"
                && (decryptedData["toolName"] as? String) == "p1_terminal"
            downloadImage(from: url, compactTerminalPreview: compactTerminalPreview) { attachment in
                if let attachment {
                    bestAttemptContent.attachments = [attachment]
                }
                self.deliver(bestAttemptContent)
            }
        } else {
            deliver(bestAttemptContent)
        }
    }

    // The content extension reads the signed envelope again. The alert can
    // outlive the short foreground presentation receipt.
    func verifiedClarificationSuggestions(for request: UNNotificationRequest) -> [String]? {
        let info = request.content.userInfo
        guard request.content.categoryIdentifier == "session_clarification",
              let trust = currentPresentationTrust(),
              info["_aglitClarificationAccountGeneration"] as? String == trust.generation,
              let encrypted = extractEncryptedPayload(from: info),
              let senderKey = encrypted["senderPublicKey"] as? String,
              let envelope = encrypted["envelope"] as? [String: Any],
              verifyNotificationSender(encrypted, recordReplay: false),
              let data = decryptEnvelopeData(senderPublicKeyBase64: senderKey, envelope: envelope),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              payload["type"] as? String == "task_clarification_required",
              payload["clarificationReason"] as? String != "stalled",
              payload["nativeQuestionRequiresChat"] as? Bool != true,
              nonEmptyString(payload["employeeId"]) != nil,
              nonEmptyString(payload["sessionId"]) != nil,
              nonEmptyString(payload["id"]) != nil,
              nonEmptyString(payload["nativeQuestionId"]) != nil,
              notificationAccountIsCurrent(trust.account, generation: trust.generation) else { return nil }
        return clarificationSuggestions(from: payload["notificationSpec"])
    }

    private func clarificationSuggestions(from value: Any?) -> [String]? {
        guard let spec = value as? [String: Any],
              Set(spec.keys) == ["version", "destination", "actions", "suggestedReplies"],
              let version = spec["version"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              spec["destination"] as? String == "chat",
              let actions = spec["actions"] as? [[String: String]],
              actions.count == 1, actions[0] == ["kind": "reply", "label": "Reply"],
              let suggestions = spec["suggestedReplies"] as? [String],
              (1...4).contains(suggestions.count), Set(suggestions).count == suggestions.count,
              suggestions.allSatisfy({ suggestion in
                  !suggestion.isEmpty && suggestion.utf8.count <= 48 &&
                  suggestion.trimmingCharacters(in: .whitespacesAndNewlines) == suggestion &&
                  suggestion.range(of: #"[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]"#, options: .regularExpression) == nil
              }) else { return nil }
        return suggestions
    }

    override func serviceExtensionTimeWillExpire() {
        // Called just before the extension will be terminated by the system.
        recordStage("expired")
        if let bestAttemptContent = bestAttemptContent {
            deliver(bestAttemptContent)
        }
    }

    // MARK: - E2E Decryption

    private func resolveKeychainAccessGroup() -> String {
        guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String,
              !prefix.isEmpty else {
            return keychainAccessGroupSuffix
        }

        let normalizedPrefix = prefix.hasSuffix(".") ? prefix : "\(prefix)."
        return "\(normalizedPrefix)\(keychainAccessGroupSuffix)"
    }

    private func extractEncryptedPayload(from userInfo: [AnyHashable: Any]) -> [String: Any]? {
        if let encrypted = userInfo["encryptedPayload"] as? [String: Any] {
            return encrypted
        }
        if let encryptedString = userInfo["encryptedPayload"] as? String,
           let data = encryptedString.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            return json
        }
        if let data = userInfo["data"] as? [String: Any],
           let encrypted = data["encryptedPayload"] as? [String: Any] {
            return encrypted
        }
        if let dataString = userInfo["data"] as? String,
           let data = dataString.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let encrypted = json["encryptedPayload"] as? [String: Any] {
            return encrypted
        }
        return nil
    }

    private func nonEmptyString(_ value: Any?) -> String? {
        guard let string = value as? String else {
            return nil
        }
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private func notificationBody(from data: [String: Any]) -> String? {
        return nonEmptyString(data["message"])
            ?? nonEmptyString(data["body"])
            ?? nonEmptyString(data["toolReason"])
            ?? nonEmptyString(data["actionLabel"])
    }

    private func notificationImageUrl(from userInfo: [AnyHashable: Any]) -> String? {
        if let imageUrl = nonEmptyString(userInfo["imageUrl"]) {
            return imageUrl
        }
        if let imageUrl = nonEmptyString(userInfo["image_url"]) {
            return imageUrl
        }
        if let imageUrl = nonEmptyString(userInfo["attachment-url"]) {
            return imageUrl
        }
        if let imageUrl = nonEmptyString(userInfo["mutable-content-url"]) {
            return imageUrl
        }
        if let imageUrl = nonEmptyString(userInfo["proofImageUrl"]) {
            return imageUrl
        }
        if let imageUrl = nonEmptyString(userInfo["thumbnailUrl"]) {
            return imageUrl
        }
        if let data = userInfo["data"] as? [String: Any] {
            return notificationImageUrl(from: data)
        }
        if let dataString = userInfo["data"] as? String,
           let data = dataString.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            return notificationImageUrl(from: json)
        }

        if let body = userInfo["body"] as? [String: Any] {
            return notificationImageUrl(from: body)
        }
        if let bodyString = userInfo["body"] as? String,
           let data = bodyString.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            return notificationImageUrl(from: json)
        }

        return nil
    }

    private func notificationTrustIsEnabled() -> Bool {
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group.ai.aglit.mobile.shared"),
              let state = try? Data(contentsOf: container.appendingPathComponent("notification-trust-state-v1"))
        else { return false }
        return state == Data([0])
    }

    private func currentPresentationTrust() -> (account: String, generation: String)? {
        guard notificationTrustIsEnabled() else {
            recordStage("trust_disabled")
            return nil
        }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.aglit.mobile.notificationTrust",
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let trust = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let account = trust["activeAccountHash"] as? String, !account.isEmpty,
              let generation = trust["generation"] as? String, UUID(uuidString: generation) != nil else {
            recordStage("trust_record_unavailable")
            return nil
        }
        return (account, generation)
    }

    private func notificationAccountIsCurrent(_ account: String, generation: String) -> Bool {
        guard let trust = currentPresentationTrust() else { return false }
        return trust.account == account && trust.generation == generation
    }

    private func createPresentationReceipt(_ verified: (account: String, generation: String, encrypted: [String: Any])) -> Bool {
        guard !requestIdentifier.isEmpty,
              let auth = verified.encrypted["authentication"] as? [String: Any],
              let signedExpires = auth["expiresAt"] as? NSNumber,
              let envelope = try? JSONSerialization.data(withJSONObject: verified.encrypted, options: [.sortedKeys]) else { return false }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let expires = min(signedExpires.int64Value, now + 60_000)
        guard expires > now else { return false }
        let service = "ai.aglit.mobile.notificationPresentation"
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service, kSecAttrAccessGroup as String: resolveKeychainAccessGroup()]
        var list = base
        list[kSecReturnAttributes as String] = true
        list[kSecReturnData as String] = true
        list[kSecMatchLimit as String] = kSecMatchLimitAll
        var rows: AnyObject?
        let status = SecItemCopyMatching(list as CFDictionary, &rows)
        guard status == errSecSuccess || status == errSecItemNotFound else { return false }
        // Receipts are short lived and contain only proof bindings, never text.
        // Do not evict any unexpired receipt to admit another notification.
        for row in (rows as? [[String: Any]] ?? []) {
            guard let id = row[kSecAttrAccount as String] as? String,
                  let data = row[kSecValueData as String] as? Data, data.count <= 4096,
                  let receipt = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let expiry = receipt["expiresAt"] as? NSNumber else { return false }
            if expiry.int64Value <= now {
                var delete = base
                delete[kSecAttrAccount as String] = id
                let deleted = SecItemDelete(delete as CFDictionary)
                guard deleted == errSecSuccess || deleted == errSecItemNotFound else { return false }
            }
        }
        let hash = SHA256.hash(data: envelope).map { String(format: "%02x", $0) }.joined()
        let binding = ["aglit-foreground-v1", verified.account, verified.generation, requestIdentifier, hash].joined(separator: "\n")
        let receiptId = SHA256.hash(data: Data(binding.utf8)).map { String(format: "%02x", $0) }.joined()
        let receipt: [String: Any] = ["account": verified.account, "generation": verified.generation,
            "requestId": requestIdentifier, "envelopeHash": hash, "expiresAt": expires]
        guard let data = try? JSONSerialization.data(withJSONObject: receipt) else { return false }
        var add = base
        add[kSecAttrAccount as String] = receiptId
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        add[kSecValueData as String] = data
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    private func verifyNotificationSender(_ encrypted: [String: Any], recordReplay: Bool) -> Bool {
        guard notificationTrustIsEnabled() else {
            recordStage("trust_disabled")
            return false
        }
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
              let signature = Data(base64Encoded: signatureText) else {
            recordStage("proof_structure_invalid")
            return false
        }
        guard let privateText = getPrivateKeyFromKeychain(),
              let privateData = Data(base64Encoded: privateText),
              let privateKey = try? importPrivateKey(from: privateData) else {
            recordStage("private_key_unavailable")
            return false
        }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let createdAt = created.int64Value, expiresAt = expires.int64Value
        guard createdAt <= now + 60_000, expiresAt > now, expiresAt > createdAt,
              expiresAt - createdAt <= 86_400_000 else {
            recordStage("proof_time_invalid")
            return false
        }
        let actualFingerprint = SHA256.hash(data: privateKey.publicKey.derRepresentation)
            .map { String(format: "%02x", $0) }.joined()
        guard fingerprint == actualFingerprint else {
            recordStage("recipient_key_mismatch")
            return false
        }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.aglit.mobile.notificationTrust",
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let trustData = result as? Data,
              let trust = try? JSONSerialization.jsonObject(with: trustData) as? [String: Any] else {
            recordStage("trust_record_unavailable")
            return false
        }
        guard trust["activeAccountHash"] as? String == account else {
            recordStage("account_mismatch")
            return false
        }
        guard let anchors = trust["anchors"] as? [String: String],
              let pem = anchors[source] else {
            recordStage("source_anchor_missing")
            return false
        }
        guard let keyData = rsaKeyData(pem),
              let key = SecKeyCreateWithData(keyData as CFData,
                [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary, nil)
        else {
            recordStage("source_anchor_invalid")
            return false
        }
        let canonical = ["aglit-notification-v1", source, account, fingerprint,
            String(createdAt), String(expiresAt), messageId, sender, nonce, ciphertext].joined(separator: "\n")
        guard SecKeyVerifySignature(key, .rsaSignatureMessagePKCS1v15SHA256,
            Data(canonical.utf8) as CFData, signature as CFData, nil) else {
            recordStage("signature_invalid")
            return false
        }
        if !recordReplay { return true }
        var all: AnyObject?
        let list: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "ai.aglit.mobile.notificationReplay",
            kSecAttrAccessGroup as String: resolveKeychainAccessGroup(),
            kSecReturnAttributes as String: true, kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll]
        let listStatus = SecItemCopyMatching(list as CFDictionary, &all)
        guard listStatus == errSecSuccess || listStatus == errSecItemNotFound else {
            recordStage("replay_store_failed")
            return false
        }
        // Retain every unexpired proof so high notification volume cannot reject new messages.
        for row in (all as? [[String: Any]] ?? []) {
            guard let id = row[kSecAttrAccount as String] as? String,
                  let data = row[kSecValueData as String] as? Data,
                  let text = String(data: data, encoding: .utf8), let expiry = Int64(text) else {
                recordStage("replay_store_invalid")
                return false
            }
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
        let replayStatus = SecItemAdd(replayQuery as CFDictionary, nil)
        guard replayStatus == errSecSuccess else {
            recordStage(replayStatus == errSecDuplicateItem ? "replay_duplicate" : "replay_store_failed")
            return false
        }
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

    /// Decrypt the encrypted payload from the notification
    private func decryptPayload(from userInfo: [AnyHashable: Any]) -> [String: Any]? {
        // Check for encrypted payload structure
        guard let encryptedPayload = extractEncryptedPayload(from: userInfo),
              let senderPublicKeyBase64 = encryptedPayload["senderPublicKey"] as? String,
              let envelope = encryptedPayload["envelope"] as? [String: Any] else {
            recordStage("payload_structure_invalid")
            os_log("No valid encrypted payload structure found", log: logger, type: .debug)
            return nil
        }

        guard let trust = currentPresentationTrust() else { return nil }
        guard (encryptedPayload["authentication"] as? [String: Any])?["recipientAccountHash"] as? String == trust.account else {
            recordStage("account_mismatch")
            return nil
        }
        guard verifyNotificationSender(encryptedPayload, recordReplay: true) else {
            os_log("Notification sender/account verification failed", log: logger, type: .error)
            return nil
        }
        os_log("Found encrypted payload, attempting decryption", log: logger, type: .info)

        guard let decryptedData = decryptEnvelopeData(senderPublicKeyBase64: senderPublicKeyBase64, envelope: envelope) else {
            recordStage("decrypt_failed")
            return nil
        }

        do {
            if var json = try JSONSerialization.jsonObject(with: decryptedData) as? [String: Any] {
                guard notificationAccountIsCurrent(trust.account, generation: trust.generation) else { return nil }
                let verified = (account: trust.account, generation: trust.generation, encrypted: encryptedPayload)
                // Mint native provenance before optional image downloads. Expo can
                // deliver original userInfo; it must not need a claimed outer token.
                guard createPresentationReceipt(verified) else { return nil }
                deliveryLock.lock()
                verifiedPresentation = verified
                deliveryLock.unlock()
                json.removeValue(forKey: "_aglitNativePresentationReceipt")
                json.removeValue(forKey: "_aglitForegroundPresentationToken")
                json["_aglitVerifiedAccountHash"] = trust.account
                json["_aglitClarificationAccountGeneration"] = trust.generation
                json["encryptedPayload"] = encryptedPayload
                os_log("Decryption successful", log: logger, type: .info)
                return json
            }
        } catch {
            os_log("Failed to parse decrypted payload JSON: %{public}@", log: logger, type: .error, error.localizedDescription)
        }

        recordStage("decrypted_json_invalid")
        return nil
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

    // MARK: - Image Download

    private func createAttachment(from data: Data, fileExtension: String, compactTerminalPreview: Bool) -> UNNotificationAttachment? {
        guard let image = notificationAttachmentImage(data, compactTerminalPreview: compactTerminalPreview) else {
            os_log("Image cannot be converted to a supported notification attachment", log: logger, type: .error)
            return nil
        }
        let fileManager = FileManager.default
        guard let container = fileManager.containerURL(
            forSecurityApplicationGroupIdentifier: "group.ai.aglit.mobile.shared"),
              let bundleIdentifier = Bundle.main.bundleIdentifier else {
            os_log("Shared notification attachment container is unavailable", log: logger, type: .error)
            return nil
        }
        // SpringBoard stages the attachment on behalf of the app. Its validation
        // can reject a file inside the extension's private PlugInKit container.
        let directory = container
            .appendingPathComponent("Library/Caches/NotificationAttachments", isDirectory: true)
            .appendingPathComponent(bundleIdentifier, isDirectory: true)
        let uniqueId = UUID().uuidString
        let destinationUrl = directory.appendingPathComponent("\(uniqueId).\(image.fileExtension)")

        do {
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
            removeExpiredAttachmentFiles(in: directory)
            try image.data.write(to: destinationUrl, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return try UNNotificationAttachment(
                identifier: uniqueId,
                url: destinationUrl,
                options: [
                    UNNotificationAttachmentOptionsTypeHintKey: self.uniformTypeIdentifier(for: image.fileExtension)
                ]
            )
        } catch {
            try? fileManager.removeItem(at: destinationUrl)
            NSLog("[NotificationService] Failed to create attachment from data: %@", error.localizedDescription)
            return nil
        }
    }

    private func removeExpiredAttachmentFiles(in directory: URL) {
        // iOS normally moves the file into its attachment store. Clean up files
        // left by an interrupted handoff without touching another active request.
        let fileManager = FileManager.default
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .isRegularFileKey]
        let cutoff = Date().addingTimeInterval(-3600)
        guard let files = try? fileManager.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: Array(keys), options: .skipsHiddenFiles
        ) else { return }
        for file in files {
            guard let values = try? file.resourceValues(forKeys: keys),
                  values.isRegularFile == true,
                  let modified = values.contentModificationDate,
                  modified < cutoff else { continue }
            try? fileManager.removeItem(at: file)
        }
    }

    private func createAttachmentFromEncryptedBlob(data: Data, sourceUrl: URL, compactTerminalPreview: Bool) -> UNNotificationAttachment? {
        guard let blobObject = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let _ = blobObject["_aglitEncryptedBlob"] as? Bool,
              let senderPublicKey = blobObject["senderPublicKey"] as? String,
              let envelope = blobObject["envelope"] as? [String: Any] else {
            NSLog("[NotificationService] Invalid encrypted blob payload format")
            return nil
        }

        guard verifyNotificationSender(blobObject, recordReplay: false),
              let decryptedImageData = decryptEnvelopeData(senderPublicKeyBase64: senderPublicKey, envelope: envelope) else {
            NSLog("[NotificationService] Failed to decrypt encrypted image blob")
            return nil
        }

        let mimeType = (blobObject["mimeType"] as? String) ?? "application/octet-stream"
        var fileExtension = fileExtension(for: mimeType)
        if fileExtension.isEmpty {
            fileExtension = sourceUrl.pathExtension.lowercased()
        }
        if fileExtension.isEmpty {
            fileExtension = "jpg"
        }

        NSLog("[NotificationService] Decrypted encrypted image blob (mime=%@, bytes=%lu)", mimeType, decryptedImageData.count)
        return createAttachment(from: decryptedImageData, fileExtension: fileExtension, compactTerminalPreview: compactTerminalPreview)
    }

    /// Downloads an image from a URL and creates a notification attachment
    private func downloadImage(from url: URL, compactTerminalPreview: Bool, completion: @escaping (UNNotificationAttachment?) -> Void) {
        NSLog("[NotificationService] Starting image download")

        // Configure session for extension (short timeout)
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 25 // Extension has ~30 seconds total
        config.timeoutIntervalForResource = 25
        let session = URLSession(configuration: config)

        let task = session.dataTask(with: url) { data, response, error in
            if let error = error {
                NSLog("[NotificationService] Download failed: %@", error.localizedDescription)
                completion(nil)
                return
            }

            guard let data = data else {
                NSLog("[NotificationService] Download succeeded but no data")
                completion(nil)
                return
            }

            let responseMimeType = (response as? HTTPURLResponse)?.mimeType?.lowercased()
            let encryptedBlobHeader = (response as? HTTPURLResponse)?
                .value(forHTTPHeaderField: "X-Aglit-Encrypted-Blob")?
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()

            if let httpResponse = response as? HTTPURLResponse {
                NSLog("[NotificationService] HTTP status: %d, content-type: %@", httpResponse.statusCode, httpResponse.mimeType ?? "unknown")

                // Check for successful response
                guard (200...299).contains(httpResponse.statusCode) else {
                    NSLog("[NotificationService] HTTP error status: %d", httpResponse.statusCode)
                    completion(nil)
                    return
                }
            }

            let isEncryptedBlob =
                encryptedBlobHeader == "1" ||
                encryptedBlobHeader == "true" ||
                responseMimeType == "application/json"

            if isEncryptedBlob {
                completion(self.createAttachmentFromEncryptedBlob(data: data, sourceUrl: url, compactTerminalPreview: compactTerminalPreview))
                return
            }

            // Determine file extension from URL or response
            var fileExtension = url.pathExtension.lowercased()
            NSLog("[NotificationService] URL path extension: %@", fileExtension)
            if fileExtension.isEmpty || !["jpg", "jpeg", "png", "gif", "webp"].contains(fileExtension) {
                if let mimeType = responseMimeType {
                    fileExtension = self.fileExtension(for: mimeType)
                    NSLog("[NotificationService] Using extension from mime type: %@", fileExtension)
                }
            }
            if fileExtension.isEmpty {
                fileExtension = "jpg" // Default to jpg
            }

            completion(self.createAttachment(from: data, fileExtension: fileExtension, compactTerminalPreview: compactTerminalPreview))
        }
        task.resume()
        NSLog("[NotificationService] Download task started")
    }

    /// Returns file extension for a given MIME type
    private func fileExtension(for mimeType: String) -> String {
        switch mimeType.lowercased() {
        case "image/jpeg", "image/jpg":
            return "jpg"
        case "image/png":
            return "png"
        case "image/gif":
            return "gif"
        case "image/webp":
            return "webp"
        default:
            return "jpg"
        }
    }

    /// Returns UTI for a given file extension
    private func uniformTypeIdentifier(for ext: String) -> String {
        switch ext.lowercased() {
        case "jpg", "jpeg":
            return "public.jpeg"
        case "png":
            return "public.png"
        case "gif":
            return "com.compuserve.gif"
        case "webp":
            return "org.webmproject.webp"
        default:
            return "public.jpeg"
        }
    }
}
