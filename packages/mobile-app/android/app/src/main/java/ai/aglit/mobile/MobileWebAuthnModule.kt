package ai.aglit.mobile

import android.os.Build
import android.os.CancellationSignal
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CreateCredentialResponse
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.GetCredentialException
import com.facebook.react.bridge.*
import org.json.JSONObject
import java.net.URI

/** Provider approval is enforced by Android/provider; origin is never replaced with the app. */
class MobileWebAuthnModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  private var owner: String? = null
  private var cancellation: CancellationSignal? = null
  override fun getName() = "MobileWebAuthnModule"

  @ReactMethod fun capability(promise: Promise) {
    val supported = Build.VERSION.SDK_INT >= 34
    promise.resolve(Arguments.createMap().apply {
      putBoolean("available", supported)
      putBoolean("isUvpaa", false) // No synthetic claim about the selected credential provider.
      if (!supported) putString("reason", "Native forwarding requires Android 14 or later.")
    })
  }

  @ReactMethod fun cancel(id: String) {
    UiThreadUtil.runOnUiThread { if (owner == id) { cancellation?.cancel(); cancellation = null; owner = null } }
  }

  @ReactMethod fun perform(id: String, operation: String, optionsJson: String, origin: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      if (Build.VERSION.SDK_INT < 34) { promise.reject("NotSupportedError", "Android 14 is required."); return@runOnUiThread }
      if (owner != null) { promise.reject("InvalidStateError", "Another credential request is active."); return@runOnUiThread }
      val activity = reactContext.currentActivity
      if (activity == null || activity.isFinishing) { promise.reject("AbortError", "The app is not active."); return@runOnUiThread }
      try {
        require(id.matches(Regex("[a-zA-Z0-9-]{1,100}")) && operation in listOf("get", "create"))
        require(optionsJson.toByteArray(Charsets.UTF_8).size <= 131072 && origin.length <= 2048)
        val uri = URI(origin)
        require(uri.scheme == "https" && uri.host != null && uri.rawUserInfo == null && uri.rawPath.isNullOrEmpty() && uri.rawQuery == null && uri.rawFragment == null)
        val options = JSONObject(optionsJson)
        val extensions = options.getJSONObject("extensions")
        val override = extensions.getJSONObject("remoteDesktopClientOverride")
        require(override.getString("origin") == origin && override.get("sameOriginWithAncestors") is Boolean)
        require(options.getString("challenge").matches(Regex("[A-Za-z0-9_-]+={0,2}")))
        val rp = if (operation == "create") options.getJSONObject("rp").optString("id", uri.host) else options.optString("rpId", uri.host)
        require(rp.isNotEmpty() && (uri.host == rp || uri.host.endsWith(".$rp")))
        extensions.remove("remoteDesktopClientOverride")
        val manager = CredentialManager.create(activity)
        val signal = CancellationSignal()
        owner = id; cancellation = signal
        fun finish() { if (owner == id) { owner = null; cancellation = null } }
        if (operation == "get") {
          val request = GetCredentialRequest(credentialOptions = listOf(GetPublicKeyCredentialOption(options.toString())), origin = origin)
          manager.getCredentialAsync(activity, request, signal, activity.mainExecutor,
            object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
              override fun onResult(result: GetCredentialResponse) {
                if (owner != id) { promise.reject("AbortError", "Canceled."); return }
                finish()
                val credential = result.credential as? PublicKeyCredential
                if (credential == null) promise.reject("NotAllowedError", "No public key credential was returned.")
                else promise.resolve(credential.authenticationResponseJson)
              }
              override fun onError(error: GetCredentialException) { finish(); promise.reject("NotAllowedError", "The credential provider declined the remote website request. Privileged provider approval may be required.") }
            })
        } else {
          val request = CreatePublicKeyCredentialRequest(requestJson = options.toString(), origin = origin)
          manager.createCredentialAsync(activity, request, signal, activity.mainExecutor,
            object : CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException> {
              override fun onResult(result: CreateCredentialResponse) {
                if (owner != id) { promise.reject("AbortError", "Canceled."); return }
                finish()
                if (result is CreatePublicKeyCredentialResponse) promise.resolve(result.registrationResponseJson)
                else promise.reject("NotAllowedError", "No public key credential was returned.")
              }
              override fun onError(error: CreateCredentialException) { finish(); promise.reject("NotAllowedError", "The credential provider declined the remote website request. Privileged provider approval may be required.") }
            })
        }
      } catch (error: SecurityException) {
        if (owner == id) { owner = null; cancellation = null }
        promise.reject("SecurityError", "Android/provider authorization for the remote website origin is required.")
      } catch (error: Exception) {
        if (owner == id) { owner = null; cancellation = null }
        promise.reject("DataError", "Invalid or unsupported remote credential request.")
      }
    }
  }
  override fun invalidate() { cancellation?.cancel(); cancellation = null; owner = null; super.invalidate() }
}
