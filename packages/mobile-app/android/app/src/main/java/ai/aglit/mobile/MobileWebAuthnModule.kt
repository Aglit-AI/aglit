package ai.aglit.mobile

import android.app.Activity
import android.app.Application
import android.app.AlertDialog
import android.os.Bundle
import android.content.pm.PackageManager
import android.text.InputType
import android.widget.EditText
import com.facebook.react.bridge.*
import com.yubico.yubikit.android.YubiKitManager
import com.yubico.yubikit.android.transport.nfc.NfcConfiguration
import com.yubico.yubikit.android.transport.usb.UsbConfiguration
import com.yubico.yubikit.core.YubiKeyConnection
import com.yubico.yubikit.core.YubiKeyDevice
import com.yubico.yubikit.core.application.CommandState
import com.yubico.yubikit.core.fido.FidoConnection
import com.yubico.yubikit.core.smartcard.SmartCardConnection
import com.yubico.yubikit.fido.client.BasicWebAuthnClient
import com.yubico.yubikit.fido.client.MultipleAssertionsAvailable
import com.yubico.yubikit.fido.ctap.Ctap2Session
import com.yubico.yubikit.fido.webauthn.PublicKeyCredentialRequestOptions
import com.yubico.yubikit.fido.webauthn.SerializationType
import org.json.JSONObject
import org.json.JSONArray
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean

/** Direct hardware-key operations; no delegation into a user's synced passkey vault. */
class MobileWebAuthnModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context), LifecycleEventListener, Application.ActivityLifecycleCallbacks {
  private class Operation(val id: String, val activity: Activity, val options: JSONObject, val origin: String, val promise: Promise) {
    val claimed = AtomicBoolean(false)
    val command = object : CommandState() { override fun onKeepAliveStatus(status: Byte) {} }
    var manager: YubiKitManager? = null
    @Volatile var connection: YubiKeyConnection? = null
    @Volatile var pin: CharArray? = null
    var prompt: AlertDialog? = null
    var activityVisible = true
  }
  @Volatile private var pending: Operation? = null
  init {
    context.addLifecycleEventListener(this)
    (context.applicationContext as Application).registerActivityLifecycleCallbacks(this)
  }
  override fun getName() = "MobileWebAuthnModule"
  @ReactMethod fun isForeground(promise: Promise) {
    UiThreadUtil.runOnUiThread { promise.resolve(pending?.let { it.activityVisible && !it.activity.isFinishing } ?: false) }
  }

  @ReactMethod fun capability(promise: Promise) {
    val pm = context.packageManager
    val supported = pm.hasSystemFeature(PackageManager.FEATURE_NFC) || pm.hasSystemFeature(PackageManager.FEATURE_USB_HOST)
    promise.resolve(Arguments.createMap().apply {
      putBoolean("available", supported); putBoolean("isUvpaa", false)
      putString("reason", if (supported) "Use a USB or NFC FIDO2 security key. Synced phone passkeys are not supported by this provider." else "This device cannot connect to a security key. Use the Aglit desktop app.")
    })
  }
  private fun clear(op: Operation) {
    if (pending === op) pending = null
    op.command.cancel()
    try { op.manager?.stopUsbDiscovery() } catch (_: Exception) {}
    try { op.manager?.stopNfcDiscovery(op.activity) } catch (_: Exception) {}
    op.manager = null
    op.prompt?.setOnCancelListener(null); op.prompt?.dismiss(); op.prompt = null
    op.pin?.fill('\u0000'); op.pin = null
    try { op.connection?.close() } catch (_: Exception) {}
    op.connection = null
  }
  private fun fail(op: Operation, code: String, message: String) {
    UiThreadUtil.runOnUiThread {
      if (pending !== op) return@runOnUiThread
      clear(op); op.promise.reject(code, message)
    }
  }
  @ReactMethod fun cancel(id: String) {
    UiThreadUtil.runOnUiThread { pending?.takeIf { it.id == id }?.let { fail(it, "AbortError", "Security-key request canceled.") } }
  }
  @ReactMethod fun perform(id: String, operation: String, optionsJson: String, origin: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      if (pending != null) { promise.reject("InvalidStateError", "Another security-key request is active."); return@runOnUiThread }
      val activity = context.currentActivity
      if (activity == null || activity.isFinishing) { promise.reject("AbortError", "The app is not active."); return@runOnUiThread }
      if (operation != "get") { promise.reject("NotSupportedError", "Register the security key with the website first. Mobile key registration is not available yet."); return@runOnUiThread }
      try {
        require(id.matches(Regex("[a-zA-Z0-9-]{1,100}")) && optionsJson.toByteArray(Charsets.UTF_8).size <= 131072 && origin.length <= 2048)
        val uri = URI(origin)
        require(uri.scheme == "https" && uri.host != null && uri.rawUserInfo == null && uri.rawPath.isNullOrEmpty() && uri.rawQuery == null && uri.rawFragment == null)
        val options = JSONObject(optionsJson)
        val extensions = options.getJSONObject("extensions")
        val override = extensions.getJSONObject("remoteDesktopClientOverride")
        require(override.getString("origin") == origin && override.get("sameOriginWithAncestors") is Boolean)
        require(options.getString("challenge").matches(Regex("[A-Za-z0-9_-]+={0,2}")))
        val rp = options.optString("rpId", uri.host)
        require(rp.isNotEmpty() && (uri.host == rp || uri.host.endsWith(".$rp")))
        require(options.optString("userVerification", "preferred") in listOf("required", "preferred", "discouraged"))
        val keys = extensions.keys()
        while (keys.hasNext()) if (keys.next() != "remoteDesktopClientOverride") { promise.reject("NotSupportedError", "This hardware provider does not support the website's requested credential extension."); return@runOnUiThread }
        val allowed = options.optJSONArray("allowCredentials")
        require(!options.has("allowCredentials") || allowed != null)
        require((allowed?.length() ?: 0) <= 64)
        for (i in 0 until (allowed?.length() ?: 0)) {
          val item = allowed!!.getJSONObject(i)
          require(item.getString("type") == "public-key" && item.getString("id").matches(Regex("[A-Za-z0-9_-]+={0,2}")))
        }
        options.put("rpId", rp)
        val op = Operation(id, activity, options, origin, promise); pending = op
        showWaiting(op); discover(op)
      } catch (_: Exception) {
        val op = pending
        if (op?.id == id) fail(op, "DataError", "Invalid or unsupported security-key request.")
        else promise.reject("DataError", "Invalid or unsupported security-key request.")
      }
    }
  }
  private fun showWaiting(op: Operation) {
    if (pending !== op) return
    op.prompt?.dismiss()
    op.prompt = AlertDialog.Builder(op.activity).setTitle("Use your security key")
      .setMessage("Insert your USB key or hold your NFC key against this phone to sign in to ${op.options.getString("rpId")}.")
      .setNegativeButton("Cancel") { _, _ -> fail(op, "AbortError", "Security-key request canceled.") }
      .setOnCancelListener { fail(op, "AbortError", "Security-key request canceled.") }.show()
  }
  private fun discover(op: Operation) {
    if (pending !== op) return
    op.manager?.stopUsbDiscovery(); op.manager?.stopNfcDiscovery(op.activity)
    val manager = YubiKitManager(op.activity); op.manager = manager
    manager.startUsbDiscovery(UsbConfiguration()) { device -> connect(op, device) }
    try { manager.startNfcDiscovery(NfcConfiguration().handleUnavailableNfc(false), op.activity) { device -> connect(op, device) } }
    catch (_: Exception) { /* USB remains available when NFC is absent or off. */ }
  }
  private fun connect(op: Operation, device: YubiKeyDevice) {
    if (pending !== op || !op.claimed.compareAndSet(false, true)) return
    if (device.supportsConnection(FidoConnection::class.java)) {
      device.requestConnection(FidoConnection::class.java) { result ->
        try { runKey(op, result.value) } catch (_: Exception) { fail(op, "NotAllowedError", "The security key could not be opened.") }
      }
    } else if (device.supportsConnection(SmartCardConnection::class.java)) {
      device.requestConnection(SmartCardConnection::class.java) { result ->
        try { runKey(op, result.value) } catch (_: Exception) { fail(op, "NotAllowedError", "The NFC security key could not be opened.") }
      }
    } else fail(op, "NotSupportedError", "This key does not provide a supported FIDO2 connection.")
  }
  private fun runKey(op: Operation, connection: YubiKeyConnection) {
    if (pending !== op) { connection.close(); return }
    op.connection = connection
    try {
      val session = when (connection) {
        is FidoConnection -> Ctap2Session(connection)
        is SmartCardConnection -> Ctap2Session(connection)
        else -> throw IllegalArgumentException()
      }
      BasicWebAuthnClient(session).use { client ->
        if (pending !== op) return
        if (client.isPinConfigured && op.pin == null && op.options.optString("userVerification", "preferred") != "discouraged") {
          UiThreadUtil.runOnUiThread { if (pending === op) askPIN(op) }
          return
        }
        val override = op.options.getJSONObject("extensions").getJSONObject("remoteDesktopClientOverride")
        val data = JSONObject().put("type", "webauthn.get").put("challenge", op.options.getString("challenge").trimEnd('='))
          .put("origin", op.origin).put("crossOrigin", !override.getBoolean("sameOriginWithAncestors")).toString().toByteArray(Charsets.UTF_8)
        val options = PublicKeyCredentialRequestOptions.fromMap(jsonMap(op.options), SerializationType.JSON)
        val credential = client.getAssertion(data, options, URI(op.origin).host!!, op.pin, op.command)
        val response = JSONObject(credential.toMap(SerializationType.JSON)).put("clientExtensionResults", JSONObject()).toString()
        UiThreadUtil.runOnUiThread {
          if (pending !== op) return@runOnUiThread
          clear(op); op.promise.resolve(response)
        }
      }
    } catch (_: MultipleAssertionsAvailable) {
      fail(op, "NotSupportedError", "This key has multiple accounts for the website. Choose an account on the website before trying again.")
    } catch (_: Exception) {
      fail(op, "NotAllowedError", "The key could not sign in. Check the key and PIN. No automatic PIN retries were made.")
    } finally {
      try { connection.close() } catch (_: Exception) {}
      if (op.connection === connection) op.connection = null
    }
  }
  private fun askPIN(op: Operation) {
    if (pending !== op) return
    op.manager?.stopUsbDiscovery(); op.manager?.stopNfcDiscovery(op.activity)
    op.prompt?.dismiss()
    val field = EditText(op.activity).apply {
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
      importantForAutofill = android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
      setSingleLine(true)
    }
    op.prompt = AlertDialog.Builder(op.activity).setTitle("Security key PIN")
      .setMessage("Enter the PIN for your security key, then present the key again. The PIN stays on this phone.")
      .setView(field).setNegativeButton("Cancel") { _, _ -> field.text.clear(); fail(op, "AbortError", "Security-key request canceled.") }
      .setPositiveButton("Continue") { _, _ ->
        if (pending === op) {
          val pin = CharArray(field.length()); field.text.getChars(0, field.length(), pin, 0); field.text.clear()
          if (pin.size < 4 || pin.size > 63) { pin.fill('\u0000'); fail(op, "DataError", "The security-key PIN must contain 4 to 63 characters.") }
          else { op.pin = pin; op.claimed.set(false); showWaiting(op); discover(op) }
        }
      }.setOnCancelListener { field.text.clear(); fail(op, "AbortError", "Security-key request canceled.") }.show()
  }
  private fun jsonMap(value: JSONObject): Map<String, Any?> = value.keys().asSequence().associateWith { key -> jsonValue(value.get(key)) }
  private fun jsonValue(value: Any?): Any? = when (value) {
    is JSONObject -> jsonMap(value)
    is JSONArray -> (0 until value.length()).map { jsonValue(value.get(it)) }
    JSONObject.NULL -> null
    else -> value
  }
  // A translucent system USB permission dialog pauses but does not stop the
  // activity. Preserve only that visible request; actual backgrounding cancels.
  override fun onHostPause() {}
  override fun onHostDestroy() { pending?.let { cancel(it.id) } }
  override fun onHostResume() {}
  override fun onActivityStopped(activity: Activity) { pending?.takeIf { it.activity === activity }?.let { it.activityVisible = false; cancel(it.id) } }
  override fun onActivityStarted(activity: Activity) { pending?.takeIf { it.activity === activity }?.let { it.activityVisible = true } }
  override fun onActivityDestroyed(activity: Activity) { pending?.takeIf { it.activity === activity }?.let { cancel(it.id) } }
  override fun onActivityCreated(activity: Activity, state: Bundle?) {}
  override fun onActivityResumed(activity: Activity) {}
  override fun onActivityPaused(activity: Activity) {}
  override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
  override fun invalidate() {
    context.removeLifecycleEventListener(this)
    (context.applicationContext as Application).unregisterActivityLifecycleCallbacks(this)
    pending?.let { cancel(it.id) }; super.invalidate()
  }
}
