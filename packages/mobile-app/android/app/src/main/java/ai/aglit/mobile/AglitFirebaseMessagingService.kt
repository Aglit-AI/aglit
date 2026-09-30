package ai.aglit.mobile

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Parcel
import android.os.Parcelable
import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.enums.NotificationPriority
import expo.modules.notifications.notifications.RemoteMessageSerializer
import expo.modules.notifications.notifications.interfaces.INotificationContent
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationData
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.RemoteNotificationContent
import expo.modules.notifications.notifications.presentation.builders.downloadImage
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.FirebaseMessagingDelegate
import org.json.JSONObject
import java.util.Date

class AglitFirebaseMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    if (BuildConfig.DEBUG) {
      Log.i(
        "AglitFCM",
        "onMessageReceived dataKeys=${remoteMessage.data.keys} hasNotification=${remoteMessage.notification != null}"
      )
    }
    if (AglitNotificationDecryptor.handleMessage(this, remoteMessage)) {
      return
    }
    super.onMessageReceived(remoteMessage)
  }
}

private object AglitNotificationDecryptor {
  private const val TAG = "AglitNotifDecryptor"

  fun handleMessage(context: Context, remoteMessage: RemoteMessage): Boolean {
    val encryptedPayloadRaw = remoteMessage.data["encryptedPayload"] ?: return false
    val encryptedPayload = parseEncryptedPayload(encryptedPayloadRaw) ?: return false
    val senderPublicKey = encryptedPayload.optString("senderPublicKey")
    if (senderPublicKey.isNullOrEmpty()) {
      return false
    }
    val envelope = encryptedPayload.optJSONObject("envelope") ?: return false

    val privateKeyBase64 = EncryptionKeyStore.getPrivateKey(context) ?: return false
    val decrypted = AglitNotificationCrypto.decryptPayload(privateKeyBase64, senderPublicKey, envelope)
      ?: return false

    val updatedData = buildUpdatedData(remoteMessage.data, decrypted)
    if (AglitNotificationActionReceiver.renderActionableNotification(context, updatedData)) {
      return true
    }
    val rebuiltMessage = rebuildRemoteMessage(remoteMessage, updatedData)
    val content =
      if (!updatedData["imageUrl"].isNullOrEmpty()) {
        DecryptedRemoteNotificationContent(updatedData)
      } else {
        RemoteNotificationContent(rebuiltMessage)
      }

    val identifier = remoteMessage.data["tag"] ?: remoteMessage.messageId ?: java.util.UUID.randomUUID().toString()
    val request = NotificationRequest(
      identifier,
      content,
      FirebaseNotificationTrigger(rebuiltMessage)
    )
    val notification = Notification(request, Date(remoteMessage.sentTime))

    NotificationsService.receive(context, notification)
    FirebaseMessagingDelegate.runTaskManagerTasks(
      context.applicationContext,
      RemoteMessageSerializer.toBundle(rebuiltMessage)
    )
    return true
  }

  private fun parseEncryptedPayload(raw: String): JSONObject? {
    return try {
      JSONObject(raw)
    } catch (error: Exception) {
      Log.w(TAG, "Failed to parse encrypted payload JSON", error)
      null
    }
  }

  private fun buildUpdatedData(
    originalData: Map<String, String>,
    decrypted: JSONObject
  ): Map<String, String> {
    val updated = HashMap<String, String>(originalData)

    val decryptedTitle = decrypted.optString("title")
    if (!decryptedTitle.isNullOrEmpty()) {
      updated["title"] = decryptedTitle
    }

    val decryptedMessage = decrypted.optString("message")
    val decryptedBody = decrypted.optString("body")
    val decryptedToolReason = decrypted.optString("toolReason")
    val decryptedActionLabel = decrypted.optString("actionLabel")
    val text =
      if (!decryptedMessage.isNullOrEmpty()) decryptedMessage
      else if (!decryptedBody.isNullOrEmpty()) decryptedBody
      else if (!decryptedToolReason.isNullOrEmpty()) decryptedToolReason
      else decryptedActionLabel
    if (!text.isNullOrEmpty()) {
      updated["message"] = text
    }

    val decryptedSubtitle = decrypted.optString("subtitle")
    if (!decryptedSubtitle.isNullOrEmpty()) {
      updated["subtitle"] = decryptedSubtitle
    }

    val decryptedImageUrl = decrypted.optString("imageUrl")
    val decryptedProofImageUrl = decrypted.optString("proofImageUrl")
    val decryptedThumbnailUrl = decrypted.optString("thumbnailUrl")
    val imageUrl =
      if (!decryptedImageUrl.isNullOrEmpty()) decryptedImageUrl
      else if (!decryptedProofImageUrl.isNullOrEmpty()) decryptedProofImageUrl
      else decryptedThumbnailUrl
    if (!imageUrl.isNullOrEmpty()) {
      updated["imageUrl"] = imageUrl
    }

    val mergedBody = JSONObject()
    for ((key, value) in updated) {
      mergedBody.put(key, value)
    }
    val keys = decrypted.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      mergedBody.put(key, decrypted.get(key))
    }
    updated["body"] = mergedBody.toString()

    return updated
  }

  private fun rebuildRemoteMessage(
    remoteMessage: RemoteMessage,
    updatedData: Map<String, String>
  ): RemoteMessage {
    val builder = RemoteMessage.Builder(remoteMessage.from ?: "aglit")
    for ((key, value) in updatedData) {
      builder.addData(key, value)
    }
    return builder.build()
  }
}

class DecryptedRemoteNotificationContent(
  private val data: Map<String, String>
) : INotificationContent {
  private val notificationData = NotificationData(data)

  override suspend fun getImage(context: Context): Bitmap? {
    val imageUrl = data["imageUrl"] ?: return null
    return downloadImage(Uri.parse(imageUrl))
  }

  override fun containsImage(): Boolean = !data["imageUrl"].isNullOrEmpty()

  override val title: String? = notificationData.title
  override val text: String? = notificationData.message
  override val shouldPlayDefaultSound: Boolean = notificationData.shouldPlayDefaultSound
  override val soundName: String? = notificationData.sound
  override val shouldUseDefaultVibrationPattern: Boolean =
    notificationData.shouldUseDefaultVibrationPattern
  override val vibrationPattern: LongArray? = notificationData.vibrationPattern
  override val body: JSONObject? = notificationData.body
  override val priority: NotificationPriority = NotificationPriority.HIGH
  override val color: Number? = notificationData.color?.let { android.graphics.Color.parseColor(it) }
  override val isAutoDismiss: Boolean = notificationData.autoDismiss
  override val categoryId: String? = notificationData.categoryId
  override val isSticky: Boolean = notificationData.isSticky
  override val subText: String? = notificationData.subText
  override val badgeCount: Number? = notificationData.badge

  override fun describeContents(): Int = 0

  override fun writeToParcel(dest: Parcel, flags: Int) {
    dest.writeMap(data)
  }

  companion object {
    @JvmField
    val CREATOR: Parcelable.Creator<DecryptedRemoteNotificationContent> =
      object : Parcelable.Creator<DecryptedRemoteNotificationContent> {
        override fun createFromParcel(source: Parcel): DecryptedRemoteNotificationContent {
          val restored = (source.readHashMap(String::class.java.classLoader) as? Map<*, *>)
            ?.entries
            ?.mapNotNull { (key, value) ->
              if (key is String && value is String) key to value else null
            }
            ?.toMap()
            .orEmpty()
          return DecryptedRemoteNotificationContent(restored)
        }

        override fun newArray(size: Int): Array<DecryptedRemoteNotificationContent?> =
          arrayOfNulls(size)
      }
  }
}
