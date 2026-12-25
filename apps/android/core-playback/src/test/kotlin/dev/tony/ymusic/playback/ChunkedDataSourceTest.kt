package dev.tony.ymusic.playback

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.ByteArrayDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ChunkedDataSourceTest {
    private val bytes = ByteArray(25) { it.toByte() }
    private val opened = mutableListOf<Pair<Long, Long>>()

    private fun source(length: Int?) = ChunkedDataSource(
        object : DataSource by ByteArrayDataSource(bytes) {
            private val inner = ByteArrayDataSource(bytes)
            override fun open(dataSpec: DataSpec): Long {
                opened += dataSpec.position to dataSpec.length
                return inner.open(dataSpec)
            }
            override fun read(buffer: ByteArray, offset: Int, length: Int) = inner.read(buffer, offset, length)
            override fun close() = inner.close()
            override fun getResponseHeaders() =
                if (length == null) emptyMap() else mapOf("content-range" to listOf("bytes 0-9/$length"))
        },
        chunkBytes = 10,
    )

    private fun readAll(source: DataSource): ByteArray {
        val out = mutableListOf<Byte>()
        val buffer = ByteArray(7)
        while (true) {
            val read = source.read(buffer, 0, buffer.size)
            if (read == C.RESULT_END_OF_INPUT) return out.toByteArray()
            out += buffer.take(read)
        }
    }

    @Test
    fun readsAcrossChunks() {
        val source = source(25)
        assertEquals(25L, source.open(DataSpec(Uri.parse("video:x"))))
        assertArrayEquals(bytes, readAll(source))
        assertEquals(listOf(0L to 10L, 10L to 10L, 20L to 5L), opened)
    }

    @Test
    fun startsInTheMiddleAfterASeek() {
        val source = source(25)
        assertEquals(7L, source.open(DataSpec(Uri.parse("video:x"), 18L, C.LENGTH_UNSET.toLong())))
        assertArrayEquals(bytes.copyOfRange(18, 25), readAll(source))
    }

    @Test
    fun anUnknownLengthIsReadInOneRequest() {
        val source = source(null)
        source.open(DataSpec(Uri.parse("video:x")))
        assertArrayEquals(bytes, readAll(source))
        assertEquals(0L to C.LENGTH_UNSET.toLong(), opened.last())
    }
}
