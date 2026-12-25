package dev.tony.ymusic.tv.data

import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.playback.VideoHost
import dev.tony.ymusic.youtube.WatchPage
import dev.tony.ymusic.youtube.YouTubeExtras
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Remembers what YouTube says around the last few songs, which the player asks for several times. */
class WatchPages(
    private val extras: YouTubeExtras,
    private val maxVideoHeight: () -> Int?,
) : VideoHost {
    private val lock = Mutex()
    private val pages = lru<WatchPage>()
    private val videos = lru<String>()

    private fun <T> lru() = object : LinkedHashMap<String, T>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, T>?) = size > MAX_PAGES
    }

    suspend fun page(videoId: String): WatchPage {
        lock.withLock { pages[videoId] }?.let { return it }
        val page = extras.watch(videoId)
        lock.withLock { pages[videoId] = page }
        return page
    }

    suspend fun clear() = lock.withLock { pages.clear() }

    override fun maxVideoHeight(): Int? = maxVideoHeight.invoke()

    override suspend fun videoIdFor(track: Track): String? {
        val id = track.id.videoId ?: return null
        lock.withLock { videos[id] }?.let { return it }
        val page = page(id)
        val found = if (page.isVideo) id else page.counterpartId ?: extras.findMusicVideo(track)
        if (found != null) lock.withLock { videos[id] = found }
        return found
    }

    private companion object {
        const val MAX_PAGES = 60
    }
}
