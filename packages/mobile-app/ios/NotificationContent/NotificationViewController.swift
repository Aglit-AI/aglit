import UIKit
import UserNotifications
import UserNotificationsUI

final class NotificationViewController: UIViewController, UNNotificationContentExtension {
    func didReceive(_ notification: UNNotification) {
        guard let context = extensionContext else { return }
        let reply = context.notificationActions.first { $0.identifier == "reply" }
        let suggestions = NotificationService().verifiedClarificationSuggestions(for: notification.request) ?? []
        let actions = suggestions.enumerated().map { index, title in
            UNNotificationAction(
                identifier: "reply_suggestion_\(index)",
                title: title,
                options: [.authenticationRequired, .foreground]
            )
        }
        context.notificationActions = actions + (reply.map { [$0] } ?? [])
    }
}
