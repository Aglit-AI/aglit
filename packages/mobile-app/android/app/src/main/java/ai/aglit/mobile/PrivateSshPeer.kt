package ai.aglit.mobile

import com.facebook.react.bridge.ReadableMap
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.TlsVersion

/** Only the authenticated tunnel-open response supplies the short-lived peer leaf.
 * Probe TLS before the one signed WebSocket upgrade. Never send the account token. */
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
      val endpoints = requireNotNull(offer.getArray("endpoints"))
      require(endpoints.size() in 1..4)
      var tlsFailure: javax.net.ssl.SSLException? = null
      var attempted = false
      for (i in 0 until endpoints.size()) {
        val endpoint = endpoints.getMap(i) ?: continue
        val host = endpoint.getString("address") ?: continue
        val port = endpoint.getInt("port")
        val parts = host.split('.')
        if (port !in 1024..65535 || parts.size != 4 || parts.any {
            val n = it.toIntOrNull()
            n == null || n !in 0..255 || n.toString() != it
          } || !matches(leaf, host)) continue
        val address = InetAddress.getByAddress(parts.map { it.toInt().toByte() }.toByteArray())
        if (!address.isSiteLocalAddress && !(parts[0] == "100" && parts[1].toInt() in 64..127)) continue
        try {
          attempted = true
          Socket(java.net.Proxy.NO_PROXY).use { socket ->
            socket.connect(InetSocketAddress(address, port), 750)
            (context.socketFactory.createSocket(socket, host, port, true) as SSLSocket).use { tls ->
              tls.soTimeout = 1200
              tls.enabledProtocols = arrayOf("TLSv1.3")
              tls.startHandshake()
              require(tls.session.peerCertificates.singleOrNull() == leaf)
            }
          }
          return PrivateSshPeer(host + ":" + port, context, trust, leaf)
        } catch (error: javax.net.ssl.SSLException) {
          tlsFailure = error
        } catch (_: IOException) { /* No credentials were sent. Try the next private address. */ }
      }
      require(attempted)
      tlsFailure?.let { throw it }
      throw Unreachable()
    }
  }
}
