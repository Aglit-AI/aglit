//
//  NotificationService.swift
//  NotificationService
//
//  Notification Service Extension for Aglit AI
//  Handles rich notifications with image attachments
//

import UserNotifications
import os.log

private let logger = OSLog(subsystem: "ai.aglit.mobile.NotificationService", category: "RichNotification")

class NotificationService: UNNotificationServiceExtension {

    var contentHandler: ((UNNotificationContent) -> Void)?
    var bestAttemptContent: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        os_log("NotificationService didReceive called", log: logger, type: .info)

        self.contentHandler = contentHandler
        bestAttemptContent = (request.content.mutableCopy() as? UNMutableNotificationContent)

        guard let bestAttemptContent = bestAttemptContent else {
            os_log("Failed to get mutable content", log: logger, type: .error)
            contentHandler(request.content)
            return
        }

        // Log the full userInfo for debugging
        os_log("userInfo keys: %{public}@", log: logger, type: .info, request.content.userInfo.keys.map { String(describing: $0) }.joined(separator: ", "))

        // Check for image URL in the notification payload
        if let imageUrlString = request.content.userInfo["imageUrl"] as? String,
           let imageUrl = URL(string: imageUrlString) {
            os_log("Found imageUrl: %{public}@", log: logger, type: .info, imageUrlString)
            // Download and attach the image
            downloadImage(from: imageUrl) { [weak self] attachment in
                if let attachment = attachment {
                    os_log("Successfully created attachment", log: logger, type: .info)
                    bestAttemptContent.attachments = [attachment]
                } else {
                    os_log("Failed to create attachment", log: logger, type: .error)
                }
                contentHandler(bestAttemptContent)
            }
        } else {
            os_log("No imageUrl found in payload", log: logger, type: .info)
            // No image URL, deliver notification as-is
            contentHandler(bestAttemptContent)
        }
    }

    override func serviceExtensionTimeWillExpire() {
        // Called just before the extension will be terminated by the system.
        // Use this as an opportunity to deliver your "best attempt" at modified content,
        // otherwise the original push payload will be used.
        if let contentHandler = contentHandler, let bestAttemptContent = bestAttemptContent {
            contentHandler(bestAttemptContent)
        }
    }

    /// Downloads an image from a URL and creates a notification attachment
    private func downloadImage(from url: URL, completion: @escaping (UNNotificationAttachment?) -> Void) {
        os_log("Starting download from: %{public}@", log: logger, type: .info, url.absoluteString)

        let task = URLSession.shared.downloadTask(with: url) { localUrl, response, error in
            if let error = error {
                os_log("Download failed: %{public}@", log: logger, type: .error, error.localizedDescription)
                completion(nil)
                return
            }

            guard let localUrl = localUrl else {
                os_log("Download succeeded but no local URL", log: logger, type: .error)
                completion(nil)
                return
            }

            if let httpResponse = response as? HTTPURLResponse {
                os_log("HTTP status: %d, content-type: %{public}@", log: logger, type: .info, httpResponse.statusCode, httpResponse.mimeType ?? "unknown")
            }

            // Determine file extension from URL or response
            var fileExtension = url.pathExtension.lowercased()
            if fileExtension.isEmpty {
                if let mimeType = (response as? HTTPURLResponse)?.mimeType {
                    fileExtension = self.fileExtension(for: mimeType)
                }
            }
            if fileExtension.isEmpty {
                fileExtension = "jpg" // Default to jpg
            }

            // Move the file to a temporary location with the correct extension
            let tempDir = FileManager.default.temporaryDirectory
            let uniqueId = UUID().uuidString
            let destinationUrl = tempDir.appendingPathComponent("\(uniqueId).\(fileExtension)")

            do {
                // Remove existing file if it exists
                try? FileManager.default.removeItem(at: destinationUrl)
                try FileManager.default.moveItem(at: localUrl, to: destinationUrl)

                // Create the notification attachment
                let attachment = try UNNotificationAttachment(
                    identifier: uniqueId,
                    url: destinationUrl,
                    options: nil
                )
                os_log("Attachment created successfully at: %{public}@", log: logger, type: .info, destinationUrl.path)
                completion(attachment)
            } catch {
                os_log("Failed to create attachment: %{public}@", log: logger, type: .error, error.localizedDescription)
                completion(nil)
            }
        }
        task.resume()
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
}
