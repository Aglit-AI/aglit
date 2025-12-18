//
//  NotificationService.swift
//  NotificationService
//
//  Notification Service Extension for Aglit AI
//  Handles rich notifications with image attachments
//

import UserNotifications

class NotificationService: UNNotificationServiceExtension {

    var contentHandler: ((UNNotificationContent) -> Void)?
    var bestAttemptContent: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        self.contentHandler = contentHandler
        bestAttemptContent = (request.content.mutableCopy() as? UNMutableNotificationContent)

        guard let bestAttemptContent = bestAttemptContent else {
            contentHandler(request.content)
            return
        }

        // Check for image URL in the notification payload
        if let imageUrlString = request.content.userInfo["imageUrl"] as? String,
           let imageUrl = URL(string: imageUrlString) {
            // Download and attach the image
            downloadImage(from: imageUrl) { [weak self] attachment in
                if let attachment = attachment {
                    bestAttemptContent.attachments = [attachment]
                }
                contentHandler(bestAttemptContent)
            }
        } else {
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
        let task = URLSession.shared.downloadTask(with: url) { localUrl, response, error in
            guard let localUrl = localUrl, error == nil else {
                print("[NotificationService] Failed to download image: \(error?.localizedDescription ?? "unknown error")")
                completion(nil)
                return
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
                completion(attachment)
            } catch {
                print("[NotificationService] Failed to create attachment: \(error.localizedDescription)")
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
