import UIKit
import UserNotifications
import UserNotificationsUI
import os

final class NotificationViewController: UIViewController, UNNotificationContentExtension {
    private let logger = Logger(subsystem: "ai.aglit.mobile.NotificationContent", category: "Clarification")
    private let heading = UILabel()
    private var fallbackActions: [UNNotificationAction]?

    override func viewDidLoad() {
        super.viewDidLoad()
        heading.text = "Suggested replies"
        heading.font = .preferredFont(forTextStyle: .subheadline)
        heading.adjustsFontForContentSizeCategory = true
        heading.textColor = .secondaryLabel
        heading.isHidden = true
        heading.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(heading)
        NSLayoutConstraint.activate([
            heading.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            heading.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            heading.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }

    func didReceive(_ notification: UNNotification) {
        guard let context = extensionContext else { return }
        let fallback = fallbackActions ?? context.notificationActions
        fallbackActions = fallback
        let suggestions = NotificationService().verifiedClarificationSuggestions(for: notification.request) ?? []
        logger.notice("Verified clarification suggestions: \(suggestions.count, privacy: .public)")
        heading.isHidden = suggestions.isEmpty
        let height = suggestions.isEmpty ? 1 : ceil(heading.font.lineHeight) + 16
        preferredContentSize = CGSize(width: view.bounds.width, height: height)
        guard !suggestions.isEmpty else {
            context.notificationActions = fallback
            return
        }
        let actions = suggestions.enumerated().map { index, title in
            UNNotificationAction(
                identifier: "reply_suggestion_\(index)",
                title: title,
                options: [.authenticationRequired, .foreground]
            )
        }
        context.notificationActions = actions + fallback.filter { $0.identifier == "reply" }
    }
}
