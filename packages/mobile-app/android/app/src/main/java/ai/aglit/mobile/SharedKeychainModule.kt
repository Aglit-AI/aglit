package ai.aglit.mobile

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class SharedKeychainModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SharedKeychainModule"

  // Background Reply may only consume an envelope accepted by the same native
  // account/trust boundary that controls notification presentation.
  @ReactMethod
  fun verifyNotificationPayload(encryptedPayload: String, promise: Promise) {
    if (encryptedPayload.length > 16384) { promise.resolve(null); return }
    try {
      val envelope = org.json.JSONObject(encryptedPayload)
      val payload = AglitNotificationCrypto.verifyAndDecrypt(reactContext, envelope)
      if (payload != null) {
        payload.put("deviceId", envelope.getJSONObject("authentication").getString("sourceDeviceId"))
      }
      promise.resolve(payload?.toString())
    } catch (_: Exception) { promise.resolve(null) }
  }

  @ReactMethod
  fun setNotificationKeyFingerprint(publicKeyBase64: String, promise: Promise) {
    if (EncryptionKeyStore.storeNotificationKeyFingerprint(reactContext, publicKeyBase64)) promise.resolve(true)
    else promise.reject("KEYSTORE_ERROR", "Failed to persist notification key fingerprint")
  }

  @ReactMethod
  fun setNotificationTrust(userEmail: String, deviceId: String, managedPublicKeyPem: String, promise: Promise) {
    if (EncryptionKeyStore.storeNotificationTrust(reactContext, userEmail, deviceId, managedPublicKeyPem)) promise.resolve(true)
    else promise.reject("KEYSTORE_ERROR", "Failed to persist verified notification trust")
  }

  @ReactMethod
  fun activateNotificationAccount(userEmail: String, promise: Promise) {
    try {
      promise.resolve(EncryptionKeyStore.activateNotificationAccount(reactContext, userEmail))
    } catch (error: Exception) {
      promise.reject("KEYSTORE_ERROR", "Failed to reconcile notification account", error)
    }
  }

  @ReactMethod
  fun clearNotificationTrust(promise: Promise) {
    if (EncryptionKeyStore.clearNotificationTrust(reactContext)) promise.resolve(true)
    else promise.reject("KEYSTORE_ERROR", "Failed to clear notification trust")
  }

  @ReactMethod
  fun storeEncryptionKey(privateKeyBase64: String, promise: Promise) {
    val success = EncryptionKeyStore.storePrivateKey(reactContext, privateKeyBase64)
    if (success) {
      promise.resolve(true)
    } else {
      promise.reject("KEYSTORE_ERROR", "Failed to store encryption key")
    }
  }

  @ReactMethod
  fun getEncryptionKey(promise: Promise) {
    try {
      promise.resolve(EncryptionKeyStore.getPrivateKey(reactContext))
    } catch (error: Exception) {
      promise.reject("KEYSTORE_ERROR", "Failed to read encryption key", error)
    }
  }

  @ReactMethod
  fun deleteEncryptionKey(promise: Promise) {
    val success = EncryptionKeyStore.deletePrivateKey(reactContext)
    if (success) {
      promise.resolve(true)
    } else {
      promise.reject("KEYSTORE_ERROR", "Failed to delete encryption key")
    }
  }

  @ReactMethod
  fun hasEncryptionKey(promise: Promise) {
    try {
      promise.resolve(EncryptionKeyStore.hasPrivateKey(reactContext))
    } catch (error: Exception) {
      promise.reject("KEYSTORE_ERROR", "Failed to check encryption key", error)
    }
  }
}
