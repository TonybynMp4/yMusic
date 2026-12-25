package dev.tony.ymusic.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import dev.tony.ymusic.youtube.CookieRotator
import dev.tony.ymusic.youtube.RotateResult
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface SessionStore {
    val session: StateFlow<YouTubeSession?>
    suspend fun save(session: YouTubeSession)
    suspend fun clear()
    suspend fun update(transform: (YouTubeSession) -> YouTubeSession)
}

/**
 * Seals [YouTubeSession] at rest using an AES-256-GCM key held in Android Keystore.
 * Cookie values are never written to logs.
 */
class KeystoreSessionStore(
    context: Context,
    private val keyAlias: String = "ymusic_session_aes_key",
    private val fileName: String = "ymusic_session.bin",
    private val json: Json = Json { ignoreUnknownKeys = true },
) : SessionStore {
    private val file = File(context.applicationContext.filesDir, fileName)
    private val lock = Mutex()
    private val _session = MutableStateFlow<YouTubeSession?>(loadSync())
    override val session: StateFlow<YouTubeSession?> = _session.asStateFlow()

    override suspend fun save(session: YouTubeSession) {
        lock.withLock {
            withContext(Dispatchers.IO) {
                val plaintext = json.encodeToString(session).toByteArray(Charsets.UTF_8)
                val encrypted = encrypt(plaintext)
                val tmp = File(file.parentFile, "$fileName.tmp")
                tmp.writeBytes(encrypted)
                if (!tmp.renameTo(file)) {
                    file.writeBytes(encrypted)
                    tmp.delete()
                }
            }
            _session.value = session
        }
    }

    override suspend fun clear() {
        lock.withLock {
            withContext(Dispatchers.IO) {
                if (file.exists()) file.delete()
            }
            _session.value = null
        }
    }

    override suspend fun update(transform: (YouTubeSession) -> YouTubeSession) {
        lock.withLock {
            val current = _session.value ?: return
            val updated = transform(current)
            withContext(Dispatchers.IO) {
                val plaintext = json.encodeToString(updated).toByteArray(Charsets.UTF_8)
                val encrypted = encrypt(plaintext)
                file.writeBytes(encrypted)
            }
            _session.value = updated
        }
    }

    private fun loadSync(): YouTubeSession? {
        if (!file.exists()) return null
        return runCatching {
            val bytes = file.readBytes()
            val plaintext = decrypt(bytes)
            json.decodeFromString<YouTubeSession>(plaintext.toString(Charsets.UTF_8))
        }.getOrNull()
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getEntry(keyAlias, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext)
        return ByteArray(1 + iv.size + ciphertext.size).apply {
            this[0] = iv.size.toByte()
            System.arraycopy(iv, 0, this, 1, iv.size)
            System.arraycopy(ciphertext, 0, this, 1 + iv.size, ciphertext.size)
        }
    }

    private fun decrypt(payload: ByteArray): ByteArray {
        require(payload.size > 13) { "Sealed session payload too short" }
        val ivLen = payload[0].toInt() and 0xFF
        require(ivLen in 12..16 && payload.size > 1 + ivLen) { "Invalid IV length" }
        val iv = payload.copyOfRange(1, 1 + ivLen)
        val ciphertext = payload.copyOfRange(1 + ivLen, payload.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        return cipher.doFinal(ciphertext)
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}

/**
 * Periodically rotates the device's own standalone YouTube session cookies
 * every 10 minutes via `accounts.youtube.com/RotateCookies`.
 */
class SessionRotationScheduler(
    private val sessionStore: SessionStore,
    private val rotator: CookieRotator,
    private val intervalMs: Long = 10L * 60L * 1000L,
) {
    private var job: Job? = null

    fun start(scope: CoroutineScope) {
        if (job?.isActive == true) return
        job = scope.launch(Dispatchers.IO) {
            while (isActive) {
                val current = sessionStore.session.value
                if (current != null && current.hasAuthCookies()) {
                    runCatching {
                        when (val result = rotator.rotate(current)) {
                            // Signing out or switching account during the request wins over the rotation.
                            is RotateResult.Rotated -> sessionStore.update { latest ->
                                if (latest.cookieHeader == current.cookieHeader) {
                                    latest.copy(
                                        cookieHeader = result.session.cookieHeader,
                                        updatedAtMs = result.session.updatedAtMs,
                                    )
                                } else {
                                    latest
                                }
                            }
                            RotateResult.TooSoon, RotateResult.Unchanged, is RotateResult.Failed -> Unit
                        }
                    }
                }
                delay(intervalMs)
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }
}
