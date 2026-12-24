package dev.tony.ymusic.domain

import kotlinx.serialization.Serializable
import kotlin.random.Random

@Serializable
enum class RepeatMode {
    OFF,
    ALL,
    ONE,
}

@Serializable
data class QueueState(
    val items: List<Track> = emptyList(),
    val order: List<Int> = emptyList(),
    val cursor: Int = -1,
    val shuffle: Boolean = false,
    val repeat: RepeatMode = RepeatMode.OFF,
    val playingFrom: String? = null,
    val playlistId: String? = null,
) {
    val current: Track?
        get() = order.getOrNull(cursor)?.let(items::getOrNull)

    val orderedTracks: List<Track>
        get() = order.mapNotNull(items::getOrNull)

    val isEmpty: Boolean
        get() = order.isEmpty()

    val nextTrack: Track?
        get() = nextCursor()?.let { order.getOrNull(it) }?.let(items::getOrNull)

    fun nextCursor(manual: Boolean = false): Int? {
        if (order.isEmpty() || cursor !in order.indices) return null
        if (!manual && repeat == RepeatMode.ONE) return cursor
        val candidate = cursor + 1
        return when {
            candidate < order.size -> candidate
            repeat == RepeatMode.ALL -> 0
            else -> null
        }
    }

    fun previousCursor(): Int? {
        if (order.isEmpty() || cursor !in order.indices) return null
        val candidate = cursor - 1
        return when {
            candidate >= 0 -> candidate
            repeat == RepeatMode.ALL -> order.lastIndex
            else -> null
        }
    }
}

object QueueReducer {
    fun replace(
        tracks: List<Track>,
        startIndex: Int = 0,
        shuffle: Boolean = false,
        playingFrom: String? = null,
        playlistId: String? = null,
        repeat: RepeatMode = RepeatMode.OFF,
        random: Random = Random.Default,
    ): QueueState {
        val playable = tracks.filter { it.isPlayable }
        if (playable.isEmpty()) {
            return QueueState(repeat = repeat, shuffle = shuffle)
        }
        val clampedStart = startIndex.coerceIn(0, playable.lastIndex)
        val order = if (shuffle) {
            val rest = playable.indices.filter { it != clampedStart }.shuffled(random)
            listOf(clampedStart) + rest
        } else {
            playable.indices.toList()
        }
        return QueueState(
            items = playable,
            order = order,
            cursor = if (shuffle) 0 else clampedStart,
            shuffle = shuffle,
            repeat = repeat,
            playingFrom = playingFrom,
            playlistId = playlistId,
        )
    }

    fun playNext(state: QueueState, track: Track): QueueState {
        if (!track.isPlayable) return state
        if (state.isEmpty) return replace(listOf(track), repeat = state.repeat, shuffle = state.shuffle)
        val newIndex = state.items.size
        val insertAt = (state.cursor + 1).coerceIn(0, state.order.size)
        val newOrder = state.order.toMutableList().apply { add(insertAt, newIndex) }
        return state.copy(items = state.items + track, order = newOrder)
    }

    fun addToQueue(state: QueueState, tracks: List<Track>): QueueState {
        val playable = tracks.filter { it.isPlayable }
        if (playable.isEmpty()) return state
        if (state.isEmpty) return replace(playable, repeat = state.repeat, shuffle = state.shuffle)
        val base = state.items.size
        val addedIndices = playable.indices.map { base + it }
        return state.copy(
            items = state.items + playable,
            order = state.order + addedIndices,
        )
    }

    /** Adds [tracks] and shuffles them in with everything still to come. */
    fun addShuffled(state: QueueState, tracks: List<Track>, random: Random = Random.Default): QueueState {
        val added = addToQueue(state, tracks)
        if (state.isEmpty) return added
        val played = added.order.take(state.cursor + 1)
        return added.copy(order = played + added.order.drop(played.size).shuffled(random))
    }

    fun jumpTo(state: QueueState, orderIndex: Int): QueueState {
        if (orderIndex !in state.order.indices) return state
        return state.copy(cursor = orderIndex)
    }

    fun advance(state: QueueState, manual: Boolean = false): QueueState {
        val next = state.nextCursor(manual = manual) ?: return state
        return state.copy(cursor = next)
    }

    fun previous(state: QueueState): QueueState {
        val prev = state.previousCursor() ?: return state
        return state.copy(cursor = prev)
    }

    fun removeAt(state: QueueState, orderIndex: Int): QueueState {
        if (orderIndex !in state.order.indices) return state
        val newOrder = state.order.toMutableList().apply { removeAt(orderIndex) }
        if (newOrder.isEmpty()) return QueueState(repeat = state.repeat, shuffle = state.shuffle)
        val newCursor = when {
            orderIndex < state.cursor -> state.cursor - 1
            orderIndex == state.cursor -> state.cursor.coerceAtMost(newOrder.lastIndex)
            else -> state.cursor
        }
        return state.copy(order = newOrder, cursor = newCursor)
    }

    fun move(state: QueueState, fromOrderIndex: Int, toOrderIndex: Int): QueueState {
        if (fromOrderIndex !in state.order.indices || toOrderIndex !in state.order.indices) return state
        if (fromOrderIndex == toOrderIndex) return state
        val currentItem = state.order.getOrNull(state.cursor)
        val newOrder = state.order.toMutableList().apply {
            val moved = removeAt(fromOrderIndex)
            add(toOrderIndex, moved)
        }
        val newCursor = if (currentItem != null) newOrder.indexOf(currentItem) else state.cursor
        return state.copy(order = newOrder, cursor = newCursor)
    }

    fun toggleShuffle(state: QueueState, random: Random = Random.Default): QueueState {
        if (state.order.isEmpty() || state.cursor !in state.order.indices) {
            return state.copy(shuffle = !state.shuffle)
        }
        val currentItem = state.order[state.cursor]
        return if (!state.shuffle) {
            val rest = state.order.filterIndexed { idx, _ -> idx != state.cursor }.shuffled(random)
            state.copy(
                shuffle = true,
                order = listOf(currentItem) + rest,
                cursor = 0,
            )
        } else {
            val sorted = state.order.sorted()
            state.copy(
                shuffle = false,
                order = sorted,
                cursor = sorted.indexOf(currentItem).coerceAtLeast(0),
            )
        }
    }

    fun cycleRepeat(state: QueueState): QueueState {
        val next = when (state.repeat) {
            RepeatMode.OFF -> RepeatMode.ALL
            RepeatMode.ALL -> RepeatMode.ONE
            RepeatMode.ONE -> RepeatMode.OFF
        }
        return state.copy(repeat = next)
    }

    fun clear(state: QueueState): QueueState =
        QueueState(repeat = state.repeat, shuffle = state.shuffle)
}
