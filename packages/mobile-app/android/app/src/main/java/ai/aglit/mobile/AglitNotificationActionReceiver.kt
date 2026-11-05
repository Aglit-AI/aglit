package ai.aglit.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Legacy direct notification actions are retired. The normal notification path
 * still presents verified content; its JavaScript actions use the encrypted device API.
 */
class AglitNotificationActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    // Consume any already-delivered legacy action without a plaintext network request.
  }

  companion object {
    @Suppress("UNUSED_PARAMETER")
    fun renderActionableNotification(context: Context, rawData: Map<String, String>): Boolean = false
  }
}
