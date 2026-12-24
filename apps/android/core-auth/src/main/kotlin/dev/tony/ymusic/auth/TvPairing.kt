package dev.tony.ymusic.auth

import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * QR/LAN pairing offer published by the Android TV app so the mobile app
 * can mint a dedicated YouTube session and push it encrypted over LAN.
 */
@Serializable
data class PairingOffer(
    val host: String,
    val port: Int,
    /** Base64url-encoded 256-bit AES-GCM key. */
    val keyBase64Url: String,
    /** Short human-readable verification code, also bound as GCM AAD. */
    val code: String,
    val deviceName: String = "Android TV",
) {
    fun toUri(): String {
        val encName = URLEncoder.encode(deviceName, Charsets.UTF_8.name())
        return "ymusic-pair://v1?host=$host&port=$port&key=$keyBase64Url&code=$code&name=$encName"
    }

    fun httpBaseUrl(): String = "http://$host:$port"

    companion object {
        fun parse(uriString: String): PairingOffer? {
            val uri = runCatching { URI(uriString.trim()) }.getOrNull() ?: return null
            if (uri.scheme != "ymusic-pair" || uri.host != "v1") return null
            val query = uri.rawQuery ?: return null
            val params = query.split('&').mapNotNull { part ->
                val eq = part.indexOf('=')
                if (eq <= 0) return@mapNotNull null
                val k = URLDecoder.decode(part.substring(0, eq), Charsets.UTF_8.name())
                val v = URLDecoder.decode(part.substring(eq + 1), Charsets.UTF_8.name())
                k to v
            }.toMap()
            val host = params["host"]?.takeIf { it.isNotBlank() } ?: return null
            val port = params["port"]?.toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            val key = params["key"]?.takeIf { it.isNotBlank() } ?: return null
            val code = params["code"]?.takeIf { it.isNotBlank() } ?: return null
            val name = params["name"]?.takeIf { it.isNotBlank() } ?: "Android TV"
            return PairingOffer(host = host, port = port, keyBase64Url = key, code = code, deviceName = name)
        }
    }
}

@Serializable
data class EncryptedPairingPayload(
    val iv: String,
    val ciphertext: String,
)

object PairingCrypto {
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128
    private const val CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    private val random = SecureRandom()
    private val json = Json { ignoreUnknownKeys = true }

    fun generateKeyBase64Url(): String {
        val key = ByteArray(32).also(random::nextBytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(key)
    }

    fun generateCode(length: Int = 6): String = buildString(length) {
        repeat(length) {
            append(CODE_ALPHABET[random.nextInt(CODE_ALPHABET.length)])
        }
    }

    fun encryptSession(session: YouTubeSession, offer: PairingOffer): EncryptedPairingPayload {
        val keyBytes = Base64.getUrlDecoder().decode(offer.keyBase64Url)
        require(keyBytes.size == 32) { "Pairing key must be 256 bits" }
        val iv = ByteArray(12).also(random::nextBytes)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(aad(offer.code))
        val plaintext = json.encodeToString(session).toByteArray(Charsets.UTF_8)
        val encrypted = cipher.doFinal(plaintext)
        val enc = Base64.getUrlEncoder().withoutPadding()
        return EncryptedPairingPayload(
            iv = enc.encodeToString(iv),
            ciphertext = enc.encodeToString(encrypted),
        )
    }

    fun decryptSession(payload: EncryptedPairingPayload, offer: PairingOffer): YouTubeSession {
        val keyBytes = Base64.getUrlDecoder().decode(offer.keyBase64Url)
        require(keyBytes.size == 32) { "Pairing key must be 256 bits" }
        val dec = Base64.getUrlDecoder()
        val iv = dec.decode(payload.iv)
        val ciphertext = dec.decode(payload.ciphertext)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(aad(offer.code))
        val plaintext = cipher.doFinal(ciphertext)
        return json.decodeFromString(plaintext.toString(Charsets.UTF_8))
    }

    private fun aad(code: String): ByteArray = "ymusic-pair-v1:$code".toByteArray(Charsets.UTF_8)
}

/**
 * Ephemeral LAN HTTP receiver started by Android TV while showing the pairing QR screen.
 * Accepts one AES-256-GCM encrypted [YouTubeSession] on `POST /session` and stops immediately.
 */
class TvPairingServer(
    private val json: Json = Json { ignoreUnknownKeys = true },
) {
    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null
    private var sessionDeferred: CompletableDeferred<YouTubeSession>? = null
    private var currentOffer: PairingOffer? = null

    fun start(
        scope: CoroutineScope,
        deviceName: String = "Android TV",
        hostOverride: String? = null,
    ): PairingOffer {
        stop()
        val socket = ServerSocket(0)
        val host = hostOverride ?: detectLanIpv4() ?: "127.0.0.1"
        val offer = PairingOffer(
            host = host,
            port = socket.localPort,
            keyBase64Url = PairingCrypto.generateKeyBase64Url(),
            code = PairingCrypto.generateCode(),
            deviceName = deviceName,
        )
        val deferred = CompletableDeferred<YouTubeSession>()
        serverSocket = socket
        currentOffer = offer
        sessionDeferred = deferred

        acceptJob = scope.launch(Dispatchers.IO) {
            while (isActive && !socket.isClosed && !deferred.isCompleted) {
                val client = try {
                    socket.accept()
                } catch (_: IOException) {
                    break
                }
                launch { handleClient(client, offer, deferred) }
            }
        }
        return offer
    }

    suspend fun awaitSession(): YouTubeSession {
        val deferred = sessionDeferred ?: error("TvPairingServer has not been started")
        return try {
            deferred.await()
        } finally {
            stop()
        }
    }

    fun stop() {
        acceptJob?.cancel()
        acceptJob = null
        runCatching { serverSocket?.close() }
        serverSocket = null
        currentOffer = null
        sessionDeferred?.cancel()
        sessionDeferred = null
    }

    private fun handleClient(
        socket: Socket,
        offer: PairingOffer,
        deferred: CompletableDeferred<YouTubeSession>,
    ) {
        socket.use { s ->
            s.soTimeout = 10_000
            val input = BufferedInputStream(s.getInputStream())
            val req = readHttpRequest(input) ?: return
            when {
                req.method == "GET" && req.path == "/status" -> {
                    writeHttpResponse(s, 200, "application/json", """{"ok":true,"code":"${offer.code}"}""")
                }
                req.method == "POST" && req.path == "/session" -> {
                    val result = runCatching {
                        val payload = json.decodeFromString<EncryptedPairingPayload>(req.body)
                        val session = PairingCrypto.decryptSession(payload, offer)
                        require(session.hasAuthCookies()) { "Session is missing YouTube auth cookies" }
                        session
                    }
                    result.fold(
                        onSuccess = { session ->
                            writeHttpResponse(s, 200, "application/json", """{"ok":true}""")
                            deferred.complete(session)
                        },
                        onFailure = {
                            writeHttpResponse(s, 400, "application/json", """{"ok":false,"error":"invalid_payload"}""")
                        },
                    )
                }
                else -> {
                    writeHttpResponse(s, 404, "application/json", """{"ok":false,"error":"not_found"}""")
                }
            }
        }
    }

    private data class SimpleHttpRequest(val method: String, val path: String, val body: String)

    private fun readHttpRequest(input: BufferedInputStream): SimpleHttpRequest? {
        val headerBuf = ByteArrayOutputStream()
        var state = 0
        while (headerBuf.size() < 16_384) {
            val b = input.read()
            if (b == -1) return null
            headerBuf.write(b)
            state = when {
                state == 0 && b == '\r'.code -> 1
                state == 1 && b == '\n'.code -> 2
                state == 2 && b == '\r'.code -> 3
                state == 3 && b == '\n'.code -> 4
                b == '\r'.code -> 1
                else -> 0
            }
            if (state == 4) break
        }
        val headerText = headerBuf.toString(Charsets.UTF_8.name())
        val lines = headerText.split("\r\n")
        val requestLine = lines.firstOrNull()?.split(' ') ?: return null
        if (requestLine.size < 2) return null
        val method = requestLine[0]
        val path = requestLine[1].substringBefore('?')
        val contentLength = lines.drop(1)
            .firstOrNull { it.startsWith("Content-Length:", ignoreCase = true) }
            ?.substringAfter(':')
            ?.trim()
            ?.toIntOrNull()
            ?.coerceIn(0, 256_000)
            ?: 0

        val bodyBytes = ByteArray(contentLength)
        var read = 0
        while (read < contentLength) {
            val n = input.read(bodyBytes, read, contentLength - read)
            if (n <= 0) break
            read += n
        }
        return SimpleHttpRequest(method, path, bodyBytes.copyOf(read).toString(Charsets.UTF_8))
    }

    private fun writeHttpResponse(socket: Socket, status: Int, contentType: String, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val statusText = when (status) {
            200 -> "OK"
            400 -> "Bad Request"
            else -> "Not Found"
        }
        val header = buildString {
            append("HTTP/1.1 $status $statusText\r\n")
            append("Content-Type: $contentType; charset=utf-8\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n\r\n")
        }
        val out = socket.getOutputStream()
        out.write(header.toByteArray(Charsets.UTF_8))
        out.write(bytes)
        out.flush()
    }

    companion object {
        fun detectLanIpv4(): String? = runCatching {
            val interfaces = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            for (iface in interfaces) {
                if (!iface.isUp || iface.isLoopback || iface.isVirtual) continue
                for (addr in iface.inetAddresses.toList()) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                        return@runCatching addr.hostAddress
                    }
                }
            }
            null
        }.getOrNull()
    }
}

/**
 * Used by the Android mobile app after minting a dedicated YouTube session
 * in a clean WebView to send it securely to the waiting Android TV.
 */
class TvPairingClient(
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.SECONDS)
        .build(),
    private val json: Json = Json { ignoreUnknownKeys = true },
) {
    suspend fun checkReachable(offer: PairingOffer): Boolean = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url("${offer.httpBaseUrl()}/status")
            .get()
            .build()
        runCatching {
            httpClient.newCall(req).execute().use { it.isSuccessful }
        }.getOrDefault(false)
    }

    suspend fun pushSession(offer: PairingOffer, session: YouTubeSession) = withContext(Dispatchers.IO) {
        require(session.hasAuthCookies()) { "Cannot send a session without YouTube auth cookies" }
        val encrypted = PairingCrypto.encryptSession(session, offer)
        val body = json.encodeToString(encrypted)
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        val req = Request.Builder()
            .url("${offer.httpBaseUrl()}/session")
            .post(body)
            .build()
        httpClient.newCall(req).execute().use { response ->
            if (!response.isSuccessful) {
                throw IOException("TV rejected paired session with HTTP ${response.code}")
            }
        }
    }
}
