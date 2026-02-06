package ai.aglit.mobile

import android.content.Context
import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.RemoteMessageSerializer
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.RemoteNotificationContent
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
    val rebuiltMessage = rebuildRemoteMessage(remoteMessage, updatedData)

    val identifier = remoteMessage.data["tag"] ?: remoteMessage.messageId ?: java.util.UUID.randomUUID().toString()
    val request = NotificationRequest(
      identifier,
      RemoteNotificationContent(rebuiltMessage),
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
    val text = if (!decryptedMessage.isNullOrEmpty()) decryptedMessage else decryptedBody
    if (!text.isNullOrEmpty()) {
      updated["message"] = text
    }

    val decryptedSubtitle = decrypted.optString("subtitle")
    if (!decryptedSubtitle.isNullOrEmpty()) {
      updated["subtitle"] = decryptedSubtitle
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
