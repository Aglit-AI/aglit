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

  fun decryptPayload(
    privateKeyBase64: String,
    senderPublicKeyBase64: String,
    envelope: JSONObject
  ): JSONObject? {
    return try {
      if (envelope.optString("algorithm") != ENCRYPTED_PAYLOAD_ALGORITHM) {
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
      val plaintext = cipher.doFinal(ciphertext)

      val decoded = String(plaintext, StandardCharsets.UTF_8)
      JSONObject(decoded)
    } catch (error: Exception) {
      Log.w(TAG, "Failed to decrypt payload", error)
      null
    }
  }

  private fun deriveAesKey(privateKeyBase64: String, senderPublicKeyBase64: String): ByteArray? {
    return try {
      var privateKeyBytes = decodeBase64(privateKeyBase64) ?: return null
      if (privateKeyBytes.size == 33 && privateKeyBytes[32] == 0.toByte()) {
        privateKeyBytes = privateKeyBytes.copyOfRange(0, 32)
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
