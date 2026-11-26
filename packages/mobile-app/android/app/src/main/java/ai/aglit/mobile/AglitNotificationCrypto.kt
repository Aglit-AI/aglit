package ai.aglit.mobile

import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.math.BigInteger
import java.nio.charset.StandardCharsets
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object AglitNotificationCrypto {
  private const val TAG = "AglitNotifCrypto"
  private const val ENCRYPTED_PAYLOAD_ALGORITHM = "AES-256-GCM"
  private const val GCM_TAG_BITS = 128

  fun verifyAndDecrypt(context: android.content.Context, encrypted: JSONObject, recordReplay: Boolean = false): JSONObject? = try {
    verifyAndDecryptBytes(context, encrypted, recordReplay)?.let { plaintext ->
      JSONObject(String(plaintext, StandardCharsets.UTF_8))
        .put("encryptedPayload", encrypted)
        .put("_aglitVerifiedAccountHash", encrypted.getJSONObject("authentication").getString("recipientAccountHash"))
    }
  } catch (_: Exception) { null }

  fun verifyAndDecryptBytes(context: android.content.Context, encrypted: JSONObject, recordReplay: Boolean = false): ByteArray? = try {
    if (!EncryptionKeyStore.notificationTrustAllowed(context)) null else {
      val auth = encrypted.getJSONObject("authentication")
      val trust = EncryptionKeyStore.getNotificationTrust(context)
      val account = auth.getString("recipientAccountHash")
      val source = auth.getString("sourceDeviceId")
      val created = auth.getLong("createdAt")
      val expires = auth.getLong("expiresAt")
      val now = System.currentTimeMillis()
      val messageId = auth.getString("messageId")
      java.util.UUID.fromString(messageId)
      if (auth.getInt("version") != 1 || trust == null || trust.optString("activeAccountHash") != account ||
          EncryptionKeyStore.getNotificationKeyFingerprint(context) != auth.getString("recipientKeyFingerprint") ||
          created > now + 60000 || expires <= now || expires <= created || expires - created > 86400000) null
      else {
        val pem = trust.getJSONObject("anchors").getString(source)
        val keyBytes = Base64.decode(pem.lines().filter { !it.startsWith("-----") }.joinToString(""), Base64.DEFAULT)
        val key = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(keyBytes))
        val envelope = encrypted.getJSONObject("envelope")
        val sender = encrypted.getString("senderPublicKey")
        val canonical = listOf("aglit-notification-v1", source, account, auth.getString("recipientKeyFingerprint"),
          created.toString(), expires.toString(), messageId, sender, envelope.getString("nonce"), envelope.getString("ciphertext")).joinToString("\n")
        val verifier = java.security.Signature.getInstance("SHA256withRSA")
        verifier.initVerify(key); verifier.update(canonical.toByteArray(Charsets.UTF_8))
        if (!verifier.verify(Base64.decode(auth.getString("signature"), Base64.DEFAULT))) null
        else {
          val privateKey = EncryptionKeyStore.getPrivateKey(context)
          val decrypted = privateKey?.let { decryptEnvelope(it, sender, envelope) }
          if (decrypted == null || (recordReplay && !EncryptionKeyStore.recordNotificationProof(context, "$account\n$source\n$messageId", expires))) null
          else decrypted
        }
      }
    }
  } catch (_: Exception) { null }

  private fun decryptEnvelope(
    privateKeyBase64: String,
    senderPublicKeyBase64: String,
    envelope: JSONObject
  ): ByteArray? {
    return try {
      if (!envelope.optBoolean("_aglitEncrypted") || envelope.optString("algorithm") != ENCRYPTED_PAYLOAD_ALGORITHM) {
        return null
      }
      val nonceBase64 = envelope.optString("nonce")
      if (nonceBase64.isNullOrEmpty()) {
        return null
      }
      val ciphertextBase64 = envelope.optString("ciphertext")
      if (ciphertextBase64.isNullOrEmpty()) {
        return null
      }

      val aesKey = deriveAesKey(privateKeyBase64, senderPublicKeyBase64) ?: return null
      val nonce = decodeBase64(nonceBase64) ?: return null
      val ciphertext = decodeBase64(ciphertextBase64) ?: return null

      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      val spec = GCMParameterSpec(GCM_TAG_BITS, nonce)
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(aesKey, "AES"), spec)
      cipher.doFinal(ciphertext)
    } catch (error: Exception) {
      Log.w(TAG, "Failed to decrypt payload", error)
      null
    }
  }

  private fun deriveAesKey(privateKeyBase64: String, senderPublicKeyBase64: String): ByteArray? {
    return try {
      var privateKeyBytes = decodeBase64(privateKeyBase64) ?: return null
      // Big-endian scalar: a 33-byte encoding carries a leading 0x00 sign byte.
      if (privateKeyBytes.size == 33 && privateKeyBytes[0] == 0.toByte()) {
        privateKeyBytes = privateKeyBytes.copyOfRange(1, 33)
      }
      // A big-number export may drop one or two leading zero bytes.
      if (privateKeyBytes.size == 30 || privateKeyBytes.size == 31) {
        privateKeyBytes = ByteArray(32 - privateKeyBytes.size) + privateKeyBytes
      }
      if (privateKeyBytes.size != 32) {
        Log.w(TAG, "Invalid private key length: ${privateKeyBytes.size}")
        return null
      }

      val publicKeyBytes = decodeBase64(senderPublicKeyBase64) ?: return null
      val publicKey = parsePublicKey(publicKeyBytes) ?: return null

      val keyAgreement = KeyAgreement.getInstance("ECDH")
      keyAgreement.init(createPrivateKey(privateKeyBytes))
      keyAgreement.doPhase(publicKey, true)
      val sharedSecret = keyAgreement.generateSecret()

      MessageDigest.getInstance("SHA-256").digest(sharedSecret)
    } catch (error: Exception) {
      Log.w(TAG, "Failed to derive AES key", error)
      null
    }
  }

  private fun parsePublicKey(publicKeyBytes: ByteArray): PublicKey? {
    return try {
      val keyFactory = KeyFactory.getInstance("EC")
      when {
        publicKeyBytes.size >= 65 && publicKeyBytes[0] == 0x04.toByte() -> {
          val ecSpec = getEcSpec()
          val x = BigInteger(1, publicKeyBytes.copyOfRange(1, 33))
          val y = BigInteger(1, publicKeyBytes.copyOfRange(33, 65))
          val point = ECPoint(x, y)
          keyFactory.generatePublic(ECPublicKeySpec(point, ecSpec))
        }
        else -> keyFactory.generatePublic(X509EncodedKeySpec(publicKeyBytes))
      }
    } catch (error: Exception) {
      Log.w(TAG, "Failed to parse public key", error)
      null
    }
  }

  private fun createPrivateKey(privateKeyBytes: ByteArray) =
    KeyFactory.getInstance("EC").generatePrivate(
      ECPrivateKeySpec(BigInteger(1, privateKeyBytes), getEcSpec())
    )

  private fun getEcSpec(): ECParameterSpec {
    val params = AlgorithmParameters.getInstance("EC")
    params.init(ECGenParameterSpec("secp256r1"))
    return params.getParameterSpec(ECParameterSpec::class.java)
  }

  private fun decodeBase64(value: String): ByteArray? {
    return try {
      Base64.decode(value.replace("\\s".toRegex(), ""), Base64.DEFAULT)
    } catch (error: Exception) {
      Log.w(TAG, "Failed to decode base64", error)
      null
    }
  }
}
