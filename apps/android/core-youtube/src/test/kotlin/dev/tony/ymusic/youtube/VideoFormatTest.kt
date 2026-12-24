package dev.tony.ymusic.youtube

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VideoFormatTest {
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    @Test
    fun videoFormatsPreferWhatEveryTvDecodes() {
        fun format(mime: String, label: String, height: Int) = StreamResolver.parseVideoFormat(
            "id",
            json("""{"mimeType":"$mime","qualityLabel":"$label","height":$height,"fps":25,"url":"https://a.googlevideo.com/x"}"""),
        )
        val h264 = """video/mp4; codecs=\"avc1.640028\""""
        val vp9 = """video/webm; codecs=\"vp9\""""
        assertNull(format("audio/mp4", "", 0))
        assertNull(format("""video/webm; codecs=\"vp9.2\"""", "2160p60 HDR", 2160))
        // A wide film has fewer lines than its label says.
        val wide = checkNotNull(format(h264, "1080p", 804))
        assertEquals(1080, wide.height)
        val formats = listOfNotNull(format(vp9, "2160p", 2160), format(vp9, "1080p", 804), wide, format(h264, "720p", 536))
        assertEquals(wide, StreamResolver.bestVideoFormat(formats, 1080))
        assertEquals(VideoCodec.VP9, StreamResolver.bestVideoFormat(formats, 2160)?.codec)
        assertEquals(720, StreamResolver.bestVideoFormat(formats, 360)?.height)
        assertNull(StreamResolver.bestVideoFormat(emptyList(), 1080))
    }
}
