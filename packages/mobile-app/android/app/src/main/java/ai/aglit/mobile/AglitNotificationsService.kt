package ai.aglit.mobile

import android.app.NotificationManager
import android.content.Context
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.notifications.model.TextInputNotificationAction
import expo.modules.notifications.notifications.presentation.builders.ExpoNotificationBuilder
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoHandlingDelegate
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import expo.modules.notifications.service.delegates.SharedPreferencesNotificationCategoriesStore
import expo.modules.notifications.service.interfaces.HandlingDelegate
import expo.modules.notifications.service.interfaces.PresentationDelegate
import java.io.IOException

class AglitNotificationsService : NotificationsService() {
  // Foreground actions start MainActivity. Leave headless execution to
  // background actions so a normal tap doesn't start React twice.
  override fun getHandlingDelegate(context: Context): HandlingDelegate =
    ExpoHandlingDelegate(context, runTaskForForegroundActions = false)

  override fun getPresentationDelegate(context: Context): PresentationDelegate =
    object : ExpoPresentationDelegate(context) {
      override suspend fun createNotification(
        notification: Notification,
        notificationBehavior: NotificationBehaviorRecord?
      ): android.app.Notification {
        val content = notification.notificationRequest.content as? DecryptedRemoteNotificationContent
        val choices = content?.clarificationChoices.orEmpty()
        val original = if (choices.isEmpty()) super.createNotification(notification, notificationBehavior)
          else buildClarificationNotification(context, notification, notificationBehavior, choices)
        val image = content?.takeIf { it.containsImage() }?.getImage(context)
        val result = if (content != null && image != null) {
          val builder = NotificationCompat.Builder(context, original)
          AglitNotificationAvatar.apply(context, builder, content.avatarData, image, notification.originDate.time)
          builder.build()
        } else original
        // Expo posts immediately after this returns, for foreground and background alerts.
        makeRoomForAlert(context, notification.notificationRequest.identifier)
        return result
      }
    }

  private fun makeRoomForAlert(context: Context, incomingTag: String) {
    // Android 10 drops the next post at 25 entries, including group summaries.
    // Leave room for concurrent deliveries without touching ongoing work or the inbox.
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    try {
      val active = manager.activeNotifications
      val keepBeforePost = 19
      if (active.size <= keepBeforePost || active.any { it.id == 0 && it.tag == incomingTag }) return
      active.asSequence()
        .filter { it.isClearable && !it.isOngoing && it.id == 0 && it.tag != null &&
          it.notification.flags and android.app.Notification.FLAG_GROUP_SUMMARY == 0 &&
          it.notification.extras.containsKey(ExpoNotificationBuilder.EXTRAS_MARSHALLED_NOTIFICATION_REQUEST_KEY) }
        .sortedBy { it.postTime }
        .take(active.size - keepBeforePost)
        .forEach { manager.cancel(it.tag, it.id) }
    } catch (error: RuntimeException) {
      // A system service failure must not prevent Expo from attempting delivery.
      Log.w("AglitNotifications", "Could not trim old alerts", error)
    }
  }

  private suspend fun buildClarificationNotification(
    context: Context,
    notification: Notification,
    behavior: NotificationBehaviorRecord?,
    choices: List<String>
  ): android.app.Notification {
    val categories = SharedPreferencesNotificationCategoriesStore(context)
    return object : ExpoNotificationBuilder(context, notification, categories) {
      override fun addActionsToBuilder(builder: NotificationCompat.Builder, categoryIdentifier: String) {
        val reply = try {
          categories.getNotificationCategory(categoryIdentifier)?.actions
            ?.filterIsInstance<TextInputNotificationAction>()?.firstOrNull { it.identifier == "reply" }
        } catch (_: IOException) {
          null
        } catch (_: ClassNotFoundException) {
          null
        }
        if (reply == null) {
          super.addActionsToBuilder(builder, categoryIdentifier)
          return
        }
        val intent = NotificationsService.createNotificationResponseIntent(context, notification, reply)
        val remoteInput = RemoteInput.Builder(NotificationsService.USER_TEXT_RESPONSE_KEY)
          .setLabel(reply.placeholder)
          .setChoices(choices.toTypedArray())
          .setEditChoicesBeforeSending(RemoteInput.EDIT_CHOICES_BEFORE_SENDING_DISABLED)
          .build()
        builder.addAction(NotificationCompat.Action.Builder(icon, reply.title, intent)
          .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
          .setAllowGeneratedReplies(false)
          .addRemoteInput(remoteInput)
          .build())
      }
    }.apply { setAllowedBehavior(behavior) }.build()
  }
}
