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
import os.log

private let logger = OSLog(subsystem: "ai.aglit.mobile.NotificationService", category: "RichNotification")

// MARK: - Constants
private let keychainAccessGroupSuffix = "group.ai.aglit.mobile"
private let encryptionKeyKeychainKey = "ai.aglit.mobile.encryptionPrivateKey"

// MARK: - Notification Image Format
// Attachment hints must describe the bytes, not an encrypted URL or filename.
// Apple supports JPEG, PNG and GIF image attachments up to 10 MB.
func notificationAttachmentImage(_ data: Data) -> (data: Data, fileExtension: String)? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let sourceType = CGImageSourceGetType(source) else { return nil }
    let supportedExtensions = ["public.jpeg": "jpg", "public.png": "png", "com.compuserve.gif": "gif"]
    let maximumBytes = 10 * 1024 * 1024
    if let fileExtension = supportedExtensions[sourceType as String], data.count <= maximumBytes {
        return (data, fileExtension)
    }
    // Decode only a bounded thumbnail for unsupported formats (including WebP)
    // or oversized images, inside the extension after any encrypted blob is opened.
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: 1280,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
        return nil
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

    private func deliver(_ content: UNNotificationContent) {
        // A download callback can finish just before the extension is torn down.
        // Deliver immediately, and let only one callback consume the handler.
        deliveryLock.lock()
        let handler = contentHandler
        contentHandler = nil
        deliveryLock.unlock()
        guard let handler = handler else { return }
        NSLog("[NotificationService] Delivering %lu attachment(s)", content.attachments.count)
        handler(content)
    }

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        os_log("NotificationService didReceive called", log: logger, type: .info)

        self.contentHandler = contentHandler
        bestAttemptContent = (request.content.mutableCopy() as? UNMutableNotificationContent)

        guard let bestAttemptContent = bestAttemptContent else {
            os_log("Failed to get mutable content", log: logger, type: .error)
            deliver(request.content)
            return
        }

        // Log field names only; encrypted image URLs contain bearer capabilities.
        os_log("userInfo keys: %{public}@", log: logger, type: .info, request.content.userInfo.keys.map { String(describing: $0) }.joined(separator: ", "))

        // Try to decrypt E2E encrypted payload
        if let decryptedData = decryptPayload(from: request.content.userInfo) {
            os_log("Successfully decrypted E2E payload", log: logger, type: .info)

            // Update notification content with decrypted data
            if let title = decryptedData["title"] as? String {
                bestAttemptContent.title = title
            }
            if let body = notificationBody(from: decryptedData) {
                bestAttemptContent.body = body
            }
            if let subtitle = decryptedData["subtitle"] as? String {
                bestAttemptContent.subtitle = subtitle
            }

            // Merge decrypted data into userInfo for app handling
            var updatedUserInfo = bestAttemptContent.userInfo
            for (key, value) in decryptedData {
                updatedUserInfo[key] = value
            }
            bestAttemptContent.userInfo = updatedUserInfo
        } else {
            os_log("No encrypted payload or decryption failed", log: logger, type: .info)
        }

        // Check for image URL in the notification payload (from encrypted or plain data)
        let imageUrl = notificationImageUrl(from: bestAttemptContent.userInfo)
            ?? notificationImageUrl(from: request.content.userInfo)

        NSLog("[NotificationService] Checking for imageUrl...")
        NSLog("[NotificationService] userInfo keys: %@", bestAttemptContent.userInfo.keys.map { String(describing: $0) }.joined(separator: ", "))

        if let imageUrlString = imageUrl, let url = URL(string: imageUrlString) {
            NSLog("[NotificationService] Found image capability")
            // Download and attach the image
            downloadImage(from: url) { attachment in
                if let attachment = attachment {
                    NSLog("[NotificationService] Successfully created attachment")
                    bestAttemptContent.attachments = [attachment]
                } else {
                    NSLog("[NotificationService] Failed to create attachment")
                }
                self.deliver(bestAttemptContent)
            }
        } else {
            NSLog("[NotificationService] No imageUrl found in payload")
            // No image URL, deliver notification as-is
            deliver(bestAttemptContent)
        }
    }

    override func serviceExtensionTimeWillExpire() {
        // Called just before the extension will be terminated by the system.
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

    /// Decrypt the encrypted payload from the notification
    private func decryptPayload(from userInfo: [AnyHashable: Any]) -> [String: Any]? {
        // Check for encrypted payload structure
        guard let encryptedPayload = extractEncryptedPayload(from: userInfo),
              let senderPublicKeyBase64 = encryptedPayload["senderPublicKey"] as? String,
              let envelope = encryptedPayload["envelope"] as? [String: Any] else {
            os_log("No valid encrypted payload structure found", log: logger, type: .debug)
            return nil
        }

        os_log("Found encrypted payload, attempting decryption", log: logger, type: .info)

        guard let decryptedData = decryptEnvelopeData(senderPublicKeyBase64: senderPublicKeyBase64, envelope: envelope) else {
            return nil
        }

        do {
            if let json = try JSONSerialization.jsonObject(with: decryptedData) as? [String: Any] {
                os_log("Decryption successful", log: logger, type: .info)
                return json
            }
        } catch {
            os_log("Failed to parse decrypted payload JSON: %{public}@", log: logger, type: .error, error.localizedDescription)
        }

        return nil
    }

    private func decryptEnvelopeData(senderPublicKeyBase64: String, envelope: [String: Any]) -> Data? {
        guard let _ = envelope["_aglitEncrypted"] as? Bool,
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

    private func createAttachment(from data: Data, fileExtension: String) -> UNNotificationAttachment? {
        guard let image = notificationAttachmentImage(data) else {
            os_log("Image cannot be converted to a supported notification attachment", log: logger, type: .error)
            return nil
        }
        let normalizedExt = image.fileExtension
        let tempDir = FileManager.default.temporaryDirectory
        let uniqueId = UUID().uuidString
        let destinationUrl = tempDir.appendingPathComponent("\(uniqueId).\(normalizedExt)")

        do {
            try? FileManager.default.removeItem(at: destinationUrl)
            try image.data.write(to: destinationUrl, options: .atomic)
            return try UNNotificationAttachment(
                identifier: uniqueId,
                url: destinationUrl,
                options: [
                    UNNotificationAttachmentOptionsTypeHintKey: self.uniformTypeIdentifier(for: normalizedExt)
                ]
            )
        } catch {
            NSLog("[NotificationService] Failed to create attachment from data: %@", error.localizedDescription)
            return nil
        }
    }

    private func createAttachmentFromEncryptedBlob(data: Data, sourceUrl: URL) -> UNNotificationAttachment? {
        guard let blobObject = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let _ = blobObject["_aglitEncryptedBlob"] as? Bool,
              let senderPublicKey = blobObject["senderPublicKey"] as? String,
              let envelope = blobObject["envelope"] as? [String: Any] else {
            NSLog("[NotificationService] Invalid encrypted blob payload format")
            return nil
        }

        guard let decryptedImageData = decryptEnvelopeData(senderPublicKeyBase64: senderPublicKey, envelope: envelope) else {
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
        return createAttachment(from: decryptedImageData, fileExtension: fileExtension)
    }

    /// Downloads an image from a URL and creates a notification attachment
    private func downloadImage(from url: URL, completion: @escaping (UNNotificationAttachment?) -> Void) {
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
                completion(self.createAttachmentFromEncryptedBlob(data: data, sourceUrl: url))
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

            completion(self.createAttachment(from: data, fileExtension: fileExtension))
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
