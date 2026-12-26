//! The thread that reads mpv's events, and what it tells the frontend and the
//! observers about them.

use super::{
    event::{seconds_to_ms, PlaybackEvent, PlaybackStatus, Position},
    Sink, State, OBSERVE_DURATION, OBSERVE_PAUSE, OBSERVE_TIME_POS, OBSERVE_VOLUME,
};
use libmpv2::{events::Event, Mpv};
use reqwest::Url;
use std::{path::Path, sync::Arc, thread};

pub(super) fn spawn_event_thread(mpv: Arc<Mpv>, sink: Sink, state: State) {
    thread::Builder::new()
        .name("mpv-events".into())
        .spawn(move || {
            // Every line from this thread names the track it is about, as a
            // field, since the thread outlives any one song.
            let _span = tracing::info_span!("mpv_events").entered();
            let mut duration_ms: Option<u64> = None;
            // Set on a restart, so the next `time-pos` reaches the page too.
            let mut page_wants_position = false;

            loop {
                let Some(event) = mpv.wait_event(0.5) else {
                    continue;
                };
                let track = || state.current_track.lock().expect("track mutex").clone();

                // libmpv2 hands an `END_FILE` that carries an error back as
                // this `Err`, never as `EndFile(Error)`. Nothing here makes
                // async requests, so the error is a file that failed to load,
                // and the queue has to hear about it to retry on the fallback
                // client rather than sit there loading.
                let event = match event {
                    Ok(event) => event,
                    Err(error) => {
                        report_refused(&sink, track(), Some(&error));
                        continue;
                    }
                };

                match event {
                    Event::StartFile => {
                        duration_ms = None;
                        match advance(&mpv, &state) {
                            Advance::None => emit(
                                &sink,
                                PlaybackEvent::Status {
                                    status: PlaybackStatus::Loading,
                                },
                            ),
                            // No loading status: the song changes with no
                            // gap, and the player bar shouldn't blink.
                            Advance::Joined(track_id) => {
                                emit(&sink, PlaybackEvent::Advanced { track_id })
                            }
                            Advance::Missed(previous) => {
                                emit(
                                    &sink,
                                    PlaybackEvent::Status {
                                        status: PlaybackStatus::Ended,
                                    },
                                );
                                emit(&sink, PlaybackEvent::Ended { track_id: previous });
                            }
                        }
                        release_freed_memory();
                    }
                    // mpv restarts playback after every seek too, including a
                    // seek while paused, so "playing" has to be checked rather
                    // than assumed or a paused scrub flips the UI to playing.
                    Event::PlaybackRestart => {
                        // mpv reports `time-pos` many times a second, and each
                        // message runs a script in the page and updates its
                        // state. At that rate the web process held about 80 MB
                        // more by the end of a session, so the page asks for
                        // the position itself (`Player::progress`) while a
                        // song plays. It only hears it from here when a song
                        // starts or after a seek, which also covers a scrub
                        // while paused, when the page is not asking.
                        //
                        // `time-pos` can still fall short of the seek target
                        // here and only settle in the next change, which mpv
                        // may also have queued before this event. So the page
                        // gets both what mpv reads now and that next change.
                        page_wants_position = true;
                        if let Some(Position {
                            position_ms,
                            duration_ms,
                        }) = read_position(&mpv)
                        {
                            emit(
                                &sink,
                                PlaybackEvent::Position {
                                    position_ms,
                                    duration_ms,
                                },
                            );
                        }
                        let paused = mpv.get_property::<bool>("pause").unwrap_or(false);
                        let status = if paused {
                            PlaybackStatus::Paused
                        } else {
                            PlaybackStatus::Playing
                        };
                        emit(&sink, PlaybackEvent::Status { status });
                    }
                    Event::EndFile(reason) => match reason {
                        libmpv2::mpv_end_file_reason::Eof => {
                            // With a track appended, mpv goes straight on to
                            // it, and `StartFile` reports the change.
                            if state.gapless.lock().expect("gapless mutex").song_ended() {
                                continue;
                            }
                            emit(
                                &sink,
                                PlaybackEvent::Status {
                                    status: PlaybackStatus::Ended,
                                },
                            );
                            emit(&sink, PlaybackEvent::Ended { track_id: track() });
                        }
                        // Unreachable through libmpv2 today (see above), and
                        // kept in case a release starts sending it.
                        libmpv2::mpv_end_file_reason::Error => {
                            report_refused(&sink, track(), None);
                        }
                        // Stop and Quit are our own doing; a redirect is mpv
                        // resolving the URL, not the end of anything.
                        _ => {}
                    },
                    Event::PropertyChange {
                        change,
                        reply_userdata,
                        ..
                    } => match reply_userdata {
                        OBSERVE_TIME_POS => {
                            if let libmpv2::events::PropertyData::Double(seconds) = change {
                                let event = PlaybackEvent::Position {
                                    position_ms: seconds_to_ms(seconds),
                                    duration_ms,
                                };
                                if page_wants_position {
                                    page_wants_position = false;
                                    emit(&sink, event);
                                } else {
                                    emit_to_observers(&sink, event);
                                }
                            }
                        }
                        // mpv reports `None` once the file unloads, so a
                        // finished track's duration never outlives it.
                        OBSERVE_DURATION => match change {
                            libmpv2::events::PropertyData::Double(seconds) => {
                                duration_ms = Some(seconds_to_ms(seconds));
                            }
                            libmpv2::events::PropertyData::None => duration_ms = None,
                            _ => {}
                        },
                        OBSERVE_PAUSE => {
                            if let libmpv2::events::PropertyData::Flag(paused) = change {
                                emit(
                                    &sink,
                                    PlaybackEvent::Status {
                                        status: if paused {
                                            PlaybackStatus::Paused
                                        } else {
                                            PlaybackStatus::Playing
                                        },
                                    },
                                );
                            }
                        }
                        OBSERVE_VOLUME => {
                            if let libmpv2::events::PropertyData::Double(volume) = change {
                                if let Some(send) =
                                    state.volume_changes.lock().expect("volume mutex").as_ref()
                                {
                                    let _ = send.send(volume / 100.0);
                                }
                            }
                        }
                        _ => {}
                    },
                    Event::Shutdown => break,
                    _ => {}
                }
            }
        })
        .expect("spawning the mpv event thread");
}

/// Hands memory freed by the last song, mostly mpv's demuxer cache, back to
/// the system. glibc only returns what sits at the top of the heap on its own,
/// so without this a song's buffers stay in the process after it ends. Called
/// as the next file starts, after the UI has heard about it.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn release_freed_memory() {
    // SAFETY: malloc_trim only walks glibc's own arenas, under their locks.
    unsafe {
        libc::malloc_trim(0);
    }
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn release_freed_memory() {}

/// What a file starting means for the queue.
enum Advance {
    /// A song we loaded.
    None,
    /// The appended track, which is now the current one.
    Joined(String),
    /// The playing song ended into something that is not the appended track.
    /// Not expected, and reported as a plain end so the queue still moves on.
    Missed(Option<String>),
}

fn advance(mpv: &Mpv, state: &State) -> Advance {
    let mut gapless = state.gapless.lock().expect("gapless mutex");
    let Some(next) = gapless.take_starting() else {
        return Advance::None;
    };
    let mut current = state.current_track.lock().expect("track mutex");
    let path = mpv.get_property::<String>("path").ok();
    // The path is a stream URL with its signature in, so it stays out of the
    // log: the track ids say what went wrong.
    if !path.is_some_and(|path| is_path_of(&path, &next.url)) {
        tracing::warn!(
            track_id = current.as_deref(),
            expected = %next.track_id,
            "mpv went on to something other than the appended track"
        );
        return Advance::Missed(current.clone());
    }
    tracing::info!(track_id = %next.track_id, "went on with no gap");
    *current = Some(next.track_id.clone());
    state.loudness.lock().expect("loudness mutex").track_db = next.loudness_db;
    Advance::Joined(next.track_id)
}

/// Whether mpv's `path` is the file we loaded from `url`. mpv turns a `file://`
/// URL into the path it stands for, and gives any other back as it was.
fn is_path_of(path: &str, url: &str) -> bool {
    path == url
        || Url::parse(url)
            .ok()
            .filter(|url| url.scheme() == "file")
            .and_then(|url| url.to_file_path().ok())
            .is_some_and(|file| file == Path::new(path))
}

pub(super) fn read_position(mpv: &Mpv) -> Option<Position> {
    let position_ms = mpv.get_property::<f64>("time-pos").ok()?;
    let duration_ms = mpv.get_property::<f64>("duration").ok();
    Some(Position {
        position_ms: seconds_to_ms(position_ms),
        duration_ms: duration_ms.map(seconds_to_ms),
    })
}

fn emit_to_observers(sink: &Sink, event: PlaybackEvent) {
    for observer in sink.observers.lock().expect("observer mutex").iter() {
        observer.send(event.clone());
    }
}

/// mpv could not play the stream: logged, and sent to the queue, which retries
/// on another player client.
fn report_refused(sink: &Sink, track_id: Option<String>, error: Option<&dyn std::fmt::Display>) {
    tracing::warn!(
        track_id = track_id.as_deref(),
        error = error.map(tracing::field::display),
        "mpv could not play the stream"
    );
    let detail = error.map(|error| format!(" ({error})")).unwrap_or_default();
    emit(
        sink,
        PlaybackEvent::Error {
            track_id,
            message: format!(
                "playback failed: the stream may have expired or been rejected{detail}"
            ),
        },
    );
}

pub(super) fn emit(sink: &Sink, event: PlaybackEvent) {
    emit_to_observers(sink, event.clone());
    if let Some(frontend) = sink.frontend.lock().expect("sink mutex").as_ref() {
        frontend.send(event);
    }
}
