package ai.aglit.mobile

import com.facebook.react.bridge.ReadableMap
import java.io.IOException
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.TlsVersion

/** Only the authenticated tunnel-open response supplies the short-lived peer leaf.
 * Go hands off a one-use loopback socket into the paired WireGuard session. */
internal class PrivateSshPeer private constructor(
  val authority: String,
  private val context: SSLContext,
  private val trust: X509TrustManager,
  private val leaf: X509Certificate
) {
  class Unreachable : IOException()

  fun configure(builder: OkHttpClient.Builder) {
    builder.sslSocketFactory(context.socketFactory, trust)
      .connectionSpecs(listOf(ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
        .tlsVersions(TlsVersion.TLS_1_3).build()))
      .hostnameVerifier { host, session ->
        session.peerCertificates.singleOrNull() == leaf &&
          authority.substringBefore(':') == host && matches(leaf, host)
      }
  }

  companion object {
    private fun matches(leaf: X509Certificate, host: String) =
      leaf.subjectAlternativeNames?.any { it[0] == 7 && it[1] == host } == true

    fun select(offer: ReadableMap): PrivateSshPeer {
      val pem = requireNotNull(offer.getString("certificate"))
      require(pem.length in 1..4096)
      val leaf = CertificateFactory.getInstance("X.509")
        .generateCertificate(pem.byteInputStream()) as X509Certificate
      leaf.checkValidity()
      require(leaf.basicConstraints < 0 && leaf.extendedKeyUsage?.contains("1.3.6.1.5.5.7.3.1") == true)
      val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null, null)
        setCertificateEntry("peer", leaf)
      }
      val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
      factory.init(store)
      val trust = factory.trustManagers.filterIsInstance<X509TrustManager>().single()
      val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
      val port = offer.getInt("port")
      require(port in 1024..65535 && matches(leaf,"127.0.0.1"))
      return PrivateSshPeer("127.0.0.1:$port", context, trust, leaf)
    }
  }
}
