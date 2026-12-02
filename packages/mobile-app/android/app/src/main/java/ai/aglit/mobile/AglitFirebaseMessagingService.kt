package ai.aglit.mobile

import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.Parcel
import android.os.Parcelable
import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.enums.NotificationPriority
import expo.modules.notifications.notifications.interfaces.INotificationContent
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationData
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.RemoteNotificationContent
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.service.NotificationsService
import org.json.JSONArray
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

private const val CLARIFICATION_CHOICES = "_aglitNativeClarificationChoices"

private object AglitNotificationDecryptor {
  private const val TAG = "AglitNotifDecryptor"

  fun handleMessage(context: Context, remoteMessage: RemoteMessage): Boolean {
    // Provider-controlled plaintext never reaches display or notification actions.
    val raw = remoteMessage.data["encryptedPayload"] ?: return true
    val encrypted = parseEncryptedPayload(raw) ?: return true
    val decrypted = AglitNotificationCrypto.verifyAndDecrypt(context, encrypted, recordReplay = true) ?: return true
    val updatedData = buildUpdatedData(decrypted)
    if (!EncryptionKeyStore.notificationTrustAllowed(context) ||
        EncryptionKeyStore.getNotificationTrust(context)?.optString("activeAccountHash") != decrypted.optString("_aglitVerifiedAccountHash")) return true
    if (AglitNotificationActionReceiver.renderActionableNotification(context, updatedData)) {
      return true
    }
    val rebuiltMessage = rebuildRemoteMessage(remoteMessage, updatedData)
    val content =
      if (!updatedData["imageUrl"].isNullOrEmpty() || updatedData.containsKey(CLARIFICATION_CHOICES)) {
        DecryptedRemoteNotificationContent(updatedData)
      } else {
        RemoteNotificationContent(rebuiltMessage)
      }

    val identifier = encrypted.getJSONObject("authentication").getString("messageId")
    val request = NotificationRequest(
      identifier,
      content,
      FirebaseNotificationTrigger(rebuiltMessage)
    )
    val notification = Notification(request, Date(remoteMessage.sentTime))

    NotificationsService.receive(context, notification)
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
    decrypted: JSONObject
  ): Map<String, String> {
    val updated = HashMap<String, String>()
    decrypted.keys().forEach { key -> updated[key] = decrypted.get(key).toString() }
    // Derive actions from verified content, never from provider category metadata.
    updated.remove("category")
    updated.remove("categoryId")
    updated.remove(CLARIFICATION_CHOICES)
    fun has(key: String) = (decrypted.opt(key) as? String)?.isNotBlank() == true
    val isClarification = decrypted.optString("type") == "task_clarification_required"
    val hasQuestionTarget = has("nativeQuestionId") && has("id")
    val isStalled = decrypted.optString("clarificationReason") == "stalled"
    val suggestions = if (isClarification && hasQuestionTarget && !isStalled) clarificationSuggestions(decrypted) else null
    val category = if (!has("employeeId")) null else when (decrypted.optString("type")) {
      "tool_approval_required" -> when {
        !has("id") -> null
        has("sessionId") && decrypted.optBoolean("hasApprovalResource") -> "tool_approval_resource"
        else -> "tool_approval"
      }
      "task_clarification_required" -> if (
        has("sessionId") && !decrypted.optBoolean("nativeQuestionRequiresChat") &&
        (if (decrypted.has("notificationSpec")) suggestions != null else hasQuestionTarget || isStalled)
      ) "session_reply" else null
      "task_created", "task_updated" -> when {
        !has("sessionId") -> null
        has("taskId") && !decrypted.has("pipelineId") -> "task_management"
        else -> "task_actions"
      }
      "session_completed", "session_error", "agent_message" ->
        if (has("sessionId")) "task_actions" else null
      "todo_completed", "todo_cancelled" ->
        if (has("sessionId") && has("todoId")) "todo_actions" else null
      else -> null
    }
    updated["categoryId"] = category ?: "notification_open"
    val replyChoices = suggestions?.takeIf { category == "session_reply" }
    val supportsReplyChips = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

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
      updated["message"] = if (replyChoices != null && !supportsReplyChips) {
        "$text\n\nSuggested replies: ${replyChoices.joinToString(" · ")}"
      } else text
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
    if (replyChoices != null && supportsReplyChips) {
      updated[CLARIFICATION_CHOICES] = JSONArray(replyChoices).toString()
    }
    return updated
  }

  private fun clarificationSuggestions(payload: JSONObject): List<String>? {
    val spec = payload.optJSONObject("notificationSpec") ?: return null
    if (spec.keys().asSequence().toSet() != setOf("version", "destination", "actions", "suggestedReplies") ||
        spec.opt("version") != 1 || spec.opt("destination") != "chat") return null
    val actions = spec.optJSONArray("actions") ?: return null
    val reply = actions.optJSONObject(0) ?: return null
    if (actions.length() != 1 || reply.length() != 2 || reply.opt("kind") != "reply" || reply.opt("label") != "Reply") return null
    val choices = spec.optJSONArray("suggestedReplies") ?: return null
    if (choices.length() !in 1..4) return null
    val invalid = Regex("[\\p{Cc}\\p{Zl}\\p{Zp}\u202a-\u202e\u2066-\u2069]")
    val suggestions = (0 until choices.length()).map { index ->
      val choice = choices.opt(index) as? String ?: return null
      if (choice.isBlank() || choice.trim() != choice || choice.toByteArray(Charsets.UTF_8).size > 48 || invalid.containsMatchIn(choice)) return null
      choice
    }
    return suggestions.takeIf {
      it.map { choice -> java.text.Normalizer.normalize(choice, java.text.Normalizer.Form.NFC) }.toSet().size == it.size
    }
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
  internal val avatarData: Map<String, String> get() = data
  internal val clarificationChoices: List<String>
    get() {
      val encoded = data[CLARIFICATION_CHOICES] ?: return emptyList()
      val choices = JSONArray(encoded)
      return List(choices.length()) { choices.getString(it) }
    }
  private var imageLoaded = false
  private var image: Bitmap? = null
  private val notificationData = NotificationData(data)

  override suspend fun getImage(context: Context): Bitmap? {
    if (!imageLoaded) {
      image = AglitNotificationAvatar.load(context, data["imageUrl"])
      imageLoaded = true
    }
    return image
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
