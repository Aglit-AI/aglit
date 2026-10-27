package ai.aglit.mobile

import android.content.Context
import androidx.core.app.NotificationCompat
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import expo.modules.notifications.service.interfaces.PresentationDelegate

class AglitNotificationsService : NotificationsService() {
  override fun getPresentationDelegate(context: Context): PresentationDelegate =
    object : ExpoPresentationDelegate(context) {
      override suspend fun createNotification(
        notification: Notification,
        notificationBehavior: NotificationBehaviorRecord?
      ): android.app.Notification {
        val original = super.createNotification(notification, notificationBehavior)
        val content = notification.notificationRequest.content as? DecryptedRemoteNotificationContent
          ?: return original
        val image = content.getImage(context) ?: return original
        val builder = NotificationCompat.Builder(context, original)
        AglitNotificationAvatar.apply(context, builder, content.avatarData, image, notification.originDate.time)
        return builder.build()
      }
    }
}
