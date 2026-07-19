package ai.aglit.mobile

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class AglitNotificationActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    Thread {
      try {
        execute(context, intent)
      } finally {
        pending.finish()
      }
    }.start()
  }

  private fun execute(context: Context, intent: Intent) {
    val action = intent.getStringExtra(EXTRA_ACTION)?.trim().orEmpty()
    val endpoint = intent.getStringExtra(EXTRA_ENDPOINT)?.trim().orEmpty()
    val token = intent.getStringExtra(EXTRA_TOKEN)?.trim().orEmpty()
    val idempotencyKey = intent.getStringExtra(EXTRA_IDEMPOTENCY_KEY)?.trim().orEmpty()
    if (action !in SUPPORTED_ACTIONS || endpoint.isEmpty() || token.isEmpty() || idempotencyKey.isEmpty()) {
      Log.w(TAG, "Ignoring incomplete notification action")
      return
    }

    val input = RemoteInput.getResultsFromIntent(intent)
      ?.getCharSequence(REMOTE_INPUT_KEY)?.toString()?.trim().orEmpty()
    val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0)
    if (action == "reopen_todo" && input.isEmpty()) {
      acknowledge(context, notificationId, "Reason required")
      return
    }
    acknowledge(context, notificationId, acknowledgementText(action, completed = false))

    val payload = JSONObject()
      .put("action", action)
      .put("idempotencyKey", idempotencyKey)
    if (input.isNotEmpty()) {
      payload.put(if (action == "reopen_todo") "reason" else "content", input)
    }
    for (key in SCOPE_KEYS) {
      intent.getStringExtra(key)?.trim()?.takeIf { it.isNotEmpty() }?.let { payload.put(key, it) }
    }

    val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
      requestMethod = "POST"
      connectTimeout = 15_000
      readTimeout = 20_000
      doOutput = true
      setRequestProperty("Content-Type", "application/json")
      setRequestProperty("Authorization", "Bearer $token")
      setRequestProperty("Idempotency-Key", idempotencyKey)
    }
    try {
      connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
      val status = connection.responseCode
      Log.i(TAG, "Notification action $action completed with status $status")
      acknowledge(
        context,
        notificationId,
        if (status in 200..299) acknowledgementText(action, completed = true)
        else "Action failed — view the session to retry"
      )
    } catch (error: Exception) {
      Log.w(TAG, "Notification action $action failed", error)
      acknowledge(context, notificationId, "Action failed — view the session to retry")
    } finally {
      connection.disconnect()
    }
  }

  companion object {
    private const val TAG = "AglitNotifActions"
    private const val CHANNEL_ID = "default"
    private const val REMOTE_INPUT_KEY = "aglit_notification_action_input"
    private const val EXTRA_ACTION = "notificationAction"
    private const val EXTRA_ENDPOINT = "notificationActionEndpoint"
    private const val EXTRA_TOKEN = "notificationActionToken"
    private const val EXTRA_IDEMPOTENCY_KEY = "notificationActionIdempotencyKey"
    private const val EXTRA_NOTIFICATION_ID = "notificationId"
    private val SCOPE_KEYS = listOf("agentId", "sessionId", "taskId", "todoId", "deviceId", "workspaceId")
    private val SUPPORTED_ACTIONS = setOf(
      "reply", "approve", "reject", "add_todo", "reopen_todo", "send_clarification"
    )

    fun renderActionableNotification(context: Context, rawData: Map<String, String>): Boolean {
      val data = HashMap(rawData)
      rawData["body"]?.let { raw ->
        runCatching { JSONObject(raw) }.getOrNull()?.let { body ->
          body.keys().forEach { key -> data[key] = body.optString(key) }
        }
      }
      val category = data["categoryId"] ?: data["category"] ?: return false
      val actions = when (category) {
        "tool_approval" -> listOf("approve" to "Approve", "reject" to "Reject")
        "session_reply" -> listOf("reply" to "Reply")
        "task_actions" -> listOf("add_todo" to "Add Todo", "send_clarification" to "Send Clarification")
        "todo_actions" -> listOf(
          "reopen_todo" to "Reopen Todo",
          "add_todo" to "Add Todo",
          "send_clarification" to "Send Clarification"
        )
        else -> return false
      }
      if (data[EXTRA_ENDPOINT].isNullOrBlank() || data[EXTRA_TOKEN].isNullOrBlank()) return false

      val notificationId = (data["id"] ?: data["sessionId"] ?: data.hashCode().toString()).hashCode()
      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(context.applicationInfo.icon)
        .setContentTitle(data["title"] ?: "Aglit AI")
        .setContentText(data["message"] ?: data["body"] ?: "Action required")
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setAutoCancel(false)

      data["deepLink"]?.takeIf { it.isNotBlank() }?.let { deepLink ->
        val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLink), context, MainActivity::class.java)
        val openPendingIntent = PendingIntent.getActivity(
          context,
          notificationId,
          openIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        builder.setContentIntent(openPendingIntent)
        builder.addAction(0, "View Session", openPendingIntent)
      }

      actions.forEachIndexed { index, (action, title) ->
        val intent = Intent(context, AglitNotificationActionReceiver::class.java).apply {
          putExtra(EXTRA_ACTION, action)
          putExtra(EXTRA_NOTIFICATION_ID, notificationId)
          putExtra(EXTRA_ENDPOINT, data[EXTRA_ENDPOINT])
          putExtra(EXTRA_TOKEN, data[EXTRA_TOKEN])
          putExtra(EXTRA_IDEMPOTENCY_KEY, data[EXTRA_IDEMPOTENCY_KEY])
          SCOPE_KEYS.forEach { key -> putExtra(key, data[key]) }
        }
        val pendingIntent = PendingIntent.getBroadcast(
          context,
          notificationId + index + 1,
          intent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )
        val actionBuilder = NotificationCompat.Action.Builder(0, title, pendingIntent)
        if (action in setOf("reply", "add_todo", "reopen_todo", "send_clarification")) {
          val placeholder = if (action == "reopen_todo") "Reason required" else title
          actionBuilder.addRemoteInput(RemoteInput.Builder(REMOTE_INPUT_KEY).setLabel(placeholder).build())
        }
        builder.addAction(actionBuilder.build())
      }

      (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
        .notify(notificationId, builder.build())
      return true
    }

    private fun acknowledge(context: Context, notificationId: Int, result: String) {
      val notification = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(context.applicationInfo.icon)
        .setContentTitle("Aglit AI")
        .setContentText(result)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setAutoCancel(true)
        .build()
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
        .notify(notificationId, notification)
    }

    private fun acknowledgementText(action: String, completed: Boolean): String = when (action) {
      "approve" -> if (completed) "Approved" else "Approving…"
      "reject" -> if (completed) "Rejected" else "Rejecting…"
      "reply" -> if (completed) "Reply sent" else "Sending reply…"
      "add_todo" -> if (completed) "Todo added" else "Adding todo…"
      "reopen_todo" -> if (completed) "Todo reopened" else "Reopening todo…"
      "send_clarification" -> if (completed) "Clarification sent" else "Sending clarification…"
      else -> if (completed) "Action completed" else "Sending…"
    }
  }
}