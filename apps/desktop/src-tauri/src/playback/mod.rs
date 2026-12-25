//! Audio playback through libmpv.
//!
//! mpv streams the audio-only URL itself over HTTP range requests, so there is
//! no local proxy in the path. Two things it needs from us: the headers that
//! resolved the URL (googlevideo binds the stream to that session, so a
//! mismatch is a 403 that looks like a bug elsewhere), and a URL that has not
//! expired yet. The second is the queue's job; the first is handled here.
//!
//! The track after the playing one is appended to mpv's playlist, so mpv opens
//! it ahead of time and joins the two with no gap. Each file carries its own
//! stable volume filter as a per-file option, so the next song's gain never
//! lands on the one still playing.

mod event;
mod event_thread;
mod loudness;
mod stats;

pub use event::{PlaybackEvent, PlaybackStatus, Position};
pub use loudness::{has_limiter, stable_volume_filter, stable_volume_gain, MAX_BOOST_DB};
pub use stats::{limiter_reduction, measured_filter, AudioStats};

use event_thread::{emit, read_position, spawn_event_thread};
use libmpv2::{Format, Mpv};
use loudness::Loudness;
use serde::{Deserialize, Serialize};

use crate::settings::StableVolume;
use crate::volume::{VolumeStore, SETTLE};
use std::{
    collections::HashMap,
    sync::{mpsc, Arc, Mutex},
    thread,
};

/// Where playback events go. In the app this is a Tauri `Channel`; in tests it
/// is a plain vector. Keeping the player behind this trait is what lets the
/// mpv layer be exercised without an app handle or a webview.
pub trait EventSink: Send + Sync + 'static {
    fn send(&self, event: PlaybackEvent);
}

impl EventSink for tauri::ipc::Channel<PlaybackEvent> {
    fn send(&self, event: PlaybackEvent) {
        if let Err(error) = tauri::ipc::Channel::send(self, event) {
            tracing::warn!(%error, "dropping playback event, channel closed");
        }
    }
}

/// The frontend's sink, which `subscribe` replaces, plus observers that live
/// for the whole run, such as the OS media session. Kept apart so a webview
/// reload re-subscribing cannot knock the media session off the event stream.
#[derive(Clone, Default)]
struct Sink {
    frontend: Arc<Mutex<Option<Box<dyn EventSink>>>>,
    observers: Arc<Mutex<Vec<Box<dyn EventSink>>>>,
}

/// Property observer ids. Only used to tell `PropertyChange` events apart.
const OBSERVE_TIME_POS: u64 = 1;
const OBSERVE_DURATION: u64 = 2;
const OBSERVE_PAUSE: u64 = 3;
const OBSERVE_VOLUME: u64 = 4;

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LoadRequest {
    /// The track this stream belongs to, echoed back on `ended` and `error` so
    /// the queue knows which track the event is about.
    pub track_id: String,
    pub url: String,
    /// Replayed verbatim onto mpv's request. Includes the user agent, cookies,
    /// and any PO token that the resolving fetch used.
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub start_paused: bool,
    /// YouTube's loudness for the track, in dB above its reference level.
    #[serde(default)]
    pub loudness_db: Option<f64>,
    /// Where to start, for a queue restored at launch. From the top when None.
    #[serde(default)]
    pub start_ms: Option<u64>,
    /// The InnerTube client that resolved the stream, such as `WEB_REMIX`, and
    /// the format it chose. Only logged: they say which lease mpv was given.
    #[serde(default)]
    pub player_client: Option<String>,
    #[serde(default)]
    pub itag: Option<i64>,
    /// 1 for the first load of the track, 2 for the queue's retry on another
    /// player client after mpv refused the first lease. Only logged.
    pub attempt: u32,
}

/// An output mpv can play through. `name` is what `audio-device` takes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct AudioDevice {
    pub name: String,
    pub description: String,
}

/// An option value for `loadfile`, which splits its options at commas: a
/// filter chain has commas and brackets of its own, so the value goes in
/// mpv's `%length%` form, which takes the next `length` bytes as they are.
pub fn quote_option(value: &str) -> String {
    format!("%{}%{value}", value.len())
}

/// The major and minor version out of `mpv-version`, as in `mpv v0.41.0` or
/// `mpv 0.35.1`.
fn mpv_version(version: &str) -> Option<(u32, u32)> {
    let number = version.strip_prefix("mpv ")?.trim_start_matches('v');
    let mut parts = number.split(['.', '-', '+']);
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    Some((major, minor))
}

/// The track appended after the playing one.
struct Next {
    track_id: String,
    url: String,
    loudness_db: Option<f64>,
}

/// Where the track after the playing one stands.
#[derive(Default)]
enum Upcoming {
    #[default]
    Nothing,
    /// In mpv's playlist, and can still be taken back.
    Appended(Next),
    /// The playing song reached its end with this one behind it, and mpv has
    /// not started it yet. It can no longer be taken back.
    Starting(Next),
}

/// What mpv will play when the current song ends. Locked before the current
/// track and the loudness wherever more than one is held.
#[derive(Default)]
struct Gapless {
    upcoming: Upcoming,
    /// The headers mpv sends, which are global: a next track resolved with
    /// different ones loads after the end instead of being appended.
    headers: HashMap<String, String>,
}

impl Gapless {
    /// The playing song reached its end. Whether a track was appended for mpv
    /// to go on to.
    fn song_ended(&mut self) -> bool {
        self.upcoming = match std::mem::take(&mut self.upcoming) {
            Upcoming::Nothing => return false,
            Upcoming::Appended(next) | Upcoming::Starting(next) => Upcoming::Starting(next),
        };
        true
    }

    /// The track mpv went on to, once, or None when the file starting is one
    /// we loaded.
    fn take_starting(&mut self) -> Option<Next> {
        match std::mem::take(&mut self.upcoming) {
            Upcoming::Starting(next) => Some(next),
            other => {
                self.upcoming = other;
                None
            }
        }
    }
}

/// What the event thread shares with the player.
#[derive(Clone, Default)]
struct State {
    current_track: Arc<Mutex<Option<String>>>,
    loudness: Arc<Mutex<Loudness>>,
    gapless: Arc<Mutex<Gapless>>,
    /// Where mpv's volume goes to be saved once it settles, once
    /// `remember_volume` has started that.
    volume_changes: Arc<Mutex<Option<mpsc::Sender<f64>>>>,
}

pub struct Player {
    mpv: Arc<Mpv>,
    /// The frontend's event sink is None until the UI has asked for events,
    /// which is why the event thread tolerates its absence rather than
    /// treating it as an error.
    sink: Sink,
    state: State,
    /// mpv 0.38 added an index argument to `loadfile`, before the options.
    loadfile_index: bool,
    /// The thread saving the volume, joined on quit so a change still
    /// settling is saved too.
    volume_saver: Mutex<Option<thread::JoinHandle<()>>>,
}

/// libmpv refuses to initialize under a locale where `LC_NUMERIC` is not "C",
/// because its option parser would then read "0,5" for a decimal. GTK sets the
/// locale from the environment during Tauri's startup, so this has to run
/// before the first `mpv_create`, not once at program start, which is too
/// early to survive it.
#[cfg(unix)]
fn force_c_numeric_locale() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // SAFETY: setlocale with a static category and string, called once
        // before any mpv handle exists.
        unsafe {
            libc::setlocale(libc::LC_NUMERIC, c"C".as_ptr());
        }
    });
}

#[cfg(not(unix))]
fn force_c_numeric_locale() {}

impl Player {
    pub fn new() -> Result<Self, String> {
        force_c_numeric_locale();

        let mpv = Mpv::with_initializer(|init| {
            // Audio only: no window, no video decoding, and no cover art
            // masquerading as a video track.
            init.set_property("vid", "no")?;
            init.set_property("audio-display", "no")?;
            init.set_property("terminal", "no")?;
            // mpv must never shell out to yt-dlp. Stream resolution is the data
            // engine's job, and mpv reaching for the network on its own would
            // bypass the session binding entirely.
            init.set_property("ytdl", "no")?;
            // Stay alive with an empty playlist so the handle outlives a track.
            init.set_property("idle", "yes")?;
            init.set_property("keep-open", "no")?;
            init.set_property("gapless-audio", "yes")?;
            init.set_property("prefetch-playlist", "yes")?;
            init.set_property("cache", "yes")?;
            init.set_property("audio-client-name", "yMusic")?;
            // Tests and headless machines have no audio device; `ao=null`
            // decodes everything and discards the samples, which still
            // exercises the whole path up to the sound card.
            if let Ok(ao) = std::env::var("YMUSIC_AUDIO_OUTPUT") {
                init.set_property("ao", ao.as_str())?;
            }
            Ok(())
        })
        .map_err(|error| format!("could not start libmpv: {error}"))?;

        let version = match mpv.get_property::<String>("mpv-version") {
            Ok(version) => {
                tracing::info!("playing through {version}");
                mpv_version(&version)
            }
            Err(error) => {
                tracing::warn!(%error, "could not read the mpv version");
                None
            }
        };
        // A version that doesn't parse is a development build, so newer.
        let loadfile_index = version.is_none_or(|version| version >= (0, 38));

        let mpv = Arc::new(mpv);
        let sink = Sink::default();
        let state = State::default();

        mpv.observe_property("time-pos", Format::Double, OBSERVE_TIME_POS)
            .map_err(|error| format!("could not observe time-pos: {error}"))?;
        mpv.observe_property("duration", Format::Double, OBSERVE_DURATION)
            .map_err(|error| format!("could not observe duration: {error}"))?;
        mpv.observe_property("pause", Format::Flag, OBSERVE_PAUSE)
            .map_err(|error| format!("could not observe pause: {error}"))?;
        // Rust sees every volume change, the slider's and the OS media
        // widget's alike, so it is the one place that can save it.
        mpv.observe_property("volume", Format::Double, OBSERVE_VOLUME)
            .map_err(|error| format!("could not observe volume: {error}"))?;

        spawn_event_thread(Arc::clone(&mpv), sink.clone(), state.clone());

        Ok(Self {
            mpv,
            sink,
            state,
            loadfile_index,
            volume_saver: Mutex::default(),
        })
    }

    pub fn subscribe(&self, sink: impl EventSink) {
        *self.sink.frontend.lock().expect("sink mutex") = Some(Box::new(sink));
    }

    /// Adds a permanent listener alongside the frontend's.
    pub fn observe(&self, observer: impl EventSink) {
        self.sink
            .observers
            .lock()
            .expect("observer mutex")
            .push(Box::new(observer));
    }

    /// The span carries what identifies a load and never the URL or headers,
    /// which hold the stream's signature and can hold a cookie or PO token.
    #[tracing::instrument(
        name = "load",
        skip_all,
        fields(
            track_id = %request.track_id,
            attempt = request.attempt,
            player_client = request.player_client.as_deref(),
            itag = request.itag,
            start_ms = request.start_ms,
            paused = request.start_paused,
        ),
    )]
    pub fn load(&self, request: LoadRequest) -> Result<(), String> {
        tracing::debug!("loading");
        // Replacing the playlist drops whatever was appended after the song
        // this replaces.
        let mut gapless = self.state.gapless.lock().expect("gapless mutex");
        gapless.upcoming = Upcoming::Nothing;
        *self.state.current_track.lock().expect("track mutex") = Some(request.track_id.clone());

        // Headers go on one at a time through change-list rather than as a
        // single comma-joined string: a Cookie or PO token containing a comma
        // would otherwise be split into two broken headers.
        self.command("change-list", &["http-header-fields", "clr", ""])?;
        for (name, value) in &request.headers {
            self.command(
                "change-list",
                &["http-header-fields", "append", &format!("{name}: {value}")],
            )?;
        }
        gapless.headers = request.headers;

        let filter = {
            let mut loudness = self.state.loudness.lock().expect("loudness mutex");
            loudness.track_db = request.loudness_db;
            loudness.filter(request.loudness_db)
        };

        self.set_property("pause", request.start_paused)?;
        self.loadfile(&request.url, "replace", &filter, request.start_ms)
    }

    /// The track mpv has and how far into it playback is, or None with
    /// nothing loaded.
    pub fn position(&self) -> Option<(String, u64)> {
        let track = self
            .state
            .current_track
            .lock()
            .expect("track mutex")
            .clone()?;
        let seconds = self.mpv.get_property::<f64>("time-pos").ok()?;
        Some((track, (seconds.max(0.0) * 1000.0).round() as u64))
    }

    /// Appends the track to play when `after` ends, or with None, takes back
    /// the one appended. Ignored when `after` is no longer playing, because
    /// the queue asked about a song that has since changed.
    #[tracing::instrument(
        skip_all,
        fields(
            after,
            next = request.as_ref().map(|r| r.track_id.as_str()),
            player_client = request.as_ref().and_then(|r| r.player_client.as_deref()),
        ),
    )]
    pub fn queue_next(&self, after: &str, request: Option<LoadRequest>) -> Result<(), String> {
        let mut gapless = self.state.gapless.lock().expect("gapless mutex");
        let current = self
            .state
            .current_track
            .lock()
            .expect("track mutex")
            .clone();
        // Past the song's end, mpv is already starting the old next track. The
        // queue hears `Advanced` for it and loads the right one if it differs.
        if matches!(gapless.upcoming, Upcoming::Starting(_)) || current.as_deref() != Some(after) {
            return Ok(());
        }
        gapless.upcoming = Upcoming::Nothing;
        self.command("playlist-clear", &[])?;
        let Some(request) = request else {
            return Ok(());
        };
        if request.headers != gapless.headers {
            tracing::info!("not appending: its headers differ from the playing song's");
            return Ok(());
        }
        let next = Next {
            track_id: request.track_id,
            url: request.url,
            loudness_db: request.loudness_db,
        };
        self.append(&next)?;
        gapless.upcoming = Upcoming::Appended(next);
        Ok(())
    }

    fn append(&self, next: &Next) -> Result<(), String> {
        let filter = self
            .state
            .loudness
            .lock()
            .expect("loudness mutex")
            .filter(next.loudness_db);
        self.loadfile(&next.url, "append", &filter, None)
    }

    /// Appends the next track again, so a change to stable volume or the
    /// meters reaches its filter too.
    fn refresh_next(&self) -> Result<(), String> {
        let gapless = self.state.gapless.lock().expect("gapless mutex");
        let Upcoming::Appended(next) = &gapless.upcoming else {
            return Ok(());
        };
        self.command("playlist-clear", &[])?;
        self.append(next)
    }

    /// `loadfile` with the track's filter as a per-file option. mpv puts the
    /// global `af` back when a file with its own ends, so every file gets
    /// one, or a song loaded over an appended one would play with whatever
    /// that put back.
    fn loadfile(
        &self,
        url: &str,
        flags: &str,
        filter: &str,
        start_ms: Option<u64>,
    ) -> Result<(), String> {
        let mut options = format!("af={}", quote_option(filter));
        if let Some(start_ms) = start_ms.filter(|&ms| ms > 0) {
            options.push_str(&format!(",start={}", start_ms as f64 / 1000.0));
        }
        if self.loadfile_index {
            self.command("loadfile", &[url, flags, "-1", &options])
        } else {
            self.command("loadfile", &[url, flags, &options])
        }
    }

    /// Applies the settings mpv owns. Called at startup and after each change;
    /// a setting mpv refuses is logged rather than failing the others.
    pub fn apply_settings(&self, settings: &crate::settings::Settings) {
        if let Err(error) = self.set_stable_volume(settings.stable_volume) {
            tracing::warn!(setting = "stable_volume", "{error}");
        }
        if let Err(error) = self.set_audio_device(&settings.audio_device) {
            tracing::warn!(setting = "audio_device", "{error}");
        }
        if let Err(error) = self.set_stats(settings.stats_for_nerds) {
            tracing::warn!(setting = "stats_for_nerds", "{error}");
        }
    }

    /// Stable volume moves YouTube tracks toward YouTube's reference level by
    /// the loudness YouTube measured for them, and has mpv apply ReplayGain
    /// tags to local files.
    pub fn set_stable_volume(&self, mode: StableVolume) -> Result<(), String> {
        {
            let mut loudness = self.state.loudness.lock().expect("loudness mutex");
            // Every settings change lands here. Appending again would throw
            // away what mpv has prefetched. Off matches mpv's own defaults.
            if loudness.stable == mode {
                return Ok(());
            }
            loudness.stable = mode;
            let replaygain = if mode == StableVolume::Off {
                "no"
            } else {
                "track"
            };
            self.set_property("replaygain", replaygain)?;
            self.apply_loudness(&loudness)?;
        }
        self.refresh_next()
    }

    /// Sets the playing song's filter. mpv puts the one it started with back
    /// when it ends, which is harmless: every file brings its own.
    fn apply_loudness(&self, loudness: &Loudness) -> Result<(), String> {
        self.set_property("af", loudness.filter(loudness.track_db).as_str())
    }

    /// Turns the stats for nerds meters on or off. They restart from nothing,
    /// as they do at the start of every song.
    pub fn set_stats(&self, on: bool) -> Result<(), String> {
        {
            let mut loudness = self.state.loudness.lock().expect("loudness mutex");
            if loudness.measure == on {
                return Ok(());
            }
            loudness.measure = on;
            self.apply_loudness(&loudness)?;
        }
        self.refresh_next()
    }

    /// Where the playing song is, for the page to ask once a second. None when
    /// nothing is loaded.
    pub fn progress(&self) -> Option<Position> {
        read_position(&self.mpv)
    }

    /// What stats for nerds shows. The meters read nothing while it is off.
    pub fn stats(&self) -> AudioStats {
        stats::read(&self.mpv, &self.state.loudness)
    }

    /// The outputs to offer, on the audio backend mpv would pick by itself.
    ///
    /// mpv lists every device of every backend it was built with, so the same
    /// speakers show up under PipeWire, PulseAudio and several ALSA names. The
    /// first entry after `auto` is the default of the preferred backend, and
    /// its devices are the ones worth showing.
    pub fn audio_devices(&self) -> Result<Vec<AudioDevice>, String> {
        let json = self
            .mpv
            .get_property::<String>("audio-device-list")
            .map_err(|error| format!("could not list audio devices: {error}"))?;
        let devices: Vec<AudioDevice> = serde_json::from_str(&json)
            .map_err(|error| format!("unexpected audio device list: {error}"))?;
        Ok(preferred_devices(devices))
    }

    /// `auto` follows the system's default output. A saved device that has
    /// since gone away also plays through the default, which mpv does itself.
    pub fn set_audio_device(&self, name: &str) -> Result<(), String> {
        self.set_property("audio-device", name)
    }

    pub fn play(&self) -> Result<(), String> {
        self.set_property("pause", false)
    }

    pub fn pause(&self) -> Result<(), String> {
        self.set_property("pause", true)
    }

    pub fn toggle_pause(&self) -> Result<(), String> {
        self.command("cycle", &["pause"])
    }

    pub fn seek(&self, position_ms: u64) -> Result<(), String> {
        let seconds = position_ms as f64 / 1000.0;
        self.command("seek", &[&seconds.to_string(), "absolute"])
    }

    /// Volume as a slider *position* in 0.0..=1.0, not an amplitude.
    ///
    /// mpv's `volume` property applies a cubic taper, so passing the position
    /// through unchanged is what makes the slider perceptually even: half way
    /// up is 0.125 amplitude, roughly half as loud. `tests/volume.rs` measures
    /// mpv's rendered output and fails if that curve ever changes, because the
    /// alternative is the app quietly getting a linear slider back.
    pub fn set_volume(&self, position: f64) -> Result<(), String> {
        self.set_property("volume", (position.clamp(0.0, 1.0) * 100.0).round())
    }

    /// Starts from `store`'s saved volume and saves the volume to it from now
    /// on. Called at startup, before anything loads.
    pub fn remember_volume(&self, store: VolumeStore) -> Result<(), String> {
        self.set_volume(store.get().volume)?;
        let (send, changes) = mpsc::channel();
        let saver = thread::Builder::new()
            .name("volume-saver".into())
            .spawn(move || store.save_settled(changes, SETTLE))
            .map_err(|error| format!("could not start saving the volume: {error}"))?;
        *self.state.volume_changes.lock().expect("volume mutex") = Some(send);
        *self.volume_saver.lock().expect("saver mutex") = Some(saver);
        Ok(())
    }

    /// Saves a volume change that has not settled yet and stops saving.
    /// Called on quit, so a change made just before it is not lost.
    pub fn flush_volume(&self) {
        // Dropping the sender is what tells the saver to write and return.
        self.state
            .volume_changes
            .lock()
            .expect("volume mutex")
            .take();
        if let Some(saver) = self.volume_saver.lock().expect("saver mutex").take() {
            if saver.join().is_err() {
                tracing::warn!("the volume saver panicked");
            }
        }
    }

    pub fn stop(&self) -> Result<(), String> {
        let mut gapless = self.state.gapless.lock().expect("gapless mutex");
        gapless.upcoming = Upcoming::Nothing;
        *self.state.current_track.lock().expect("track mutex") = None;
        self.command("stop", &[])?;
        drop(gapless);
        emit(
            &self.sink,
            PlaybackEvent::Status {
                status: PlaybackStatus::Idle,
            },
        );
        Ok(())
    }

    fn command(&self, name: &str, args: &[&str]) -> Result<(), String> {
        self.mpv
            .command(name, args)
            .map_err(|error| format!("mpv command `{name}` failed: {error}"))
    }

    fn set_property<T: libmpv2::SetData>(&self, name: &str, value: T) -> Result<(), String> {
        self.mpv
            .set_property(name, value)
            .map_err(|error| format!("mpv property `{name}` failed: {error}"))
    }
}

/// Leaves out mpv's own `auto` entry: the settings page offers it as "System
/// default" itself, and would otherwise list it twice.
fn preferred_devices(devices: Vec<AudioDevice>) -> Vec<AudioDevice> {
    let devices: Vec<AudioDevice> = devices.into_iter().filter(|d| d.name != "auto").collect();
    let Some(backend) = devices.first().map(|d| d.name.as_str()) else {
        return devices;
    };
    let prefix = format!("{}/", backend.split('/').next().unwrap_or(backend));
    let preferred: Vec<AudioDevice> = devices
        .iter()
        .filter(|d| d.name.starts_with(&prefix))
        .cloned()
        .collect();
    if preferred.is_empty() {
        devices
    } else {
        preferred
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(name: &str) -> AudioDevice {
        AudioDevice {
            name: name.into(),
            description: name.into(),
        }
    }

    #[test]
    fn devices_come_from_the_preferred_backend() {
        let devices = vec![
            device("auto"),
            device("pipewire"),
            device("pipewire/speakers"),
            device("pipewire/hdmi"),
            device("pulse/speakers"),
            device("alsa"),
            device("alsa/hw:0"),
        ];
        let names: Vec<_> = preferred_devices(devices)
            .into_iter()
            .map(|d| d.name)
            .collect();
        assert_eq!(names, ["pipewire/speakers", "pipewire/hdmi"]);
    }

    #[test]
    fn reads_the_mpv_version_from_release_and_git_builds() {
        let table: Vec<_> = [
            "mpv v0.41.0",
            "mpv 0.35.1",
            "mpv v0.38.0-123-gabcdef",
            "mpv 38f1b4c",
        ]
        .iter()
        .map(|v| format!("{v} -> {:?}", mpv_version(v)))
        .collect();
        insta::assert_snapshot!(table.join("\n"));
    }

    #[test]
    fn an_option_value_is_quoted_by_its_length_in_bytes() {
        assert_eq!(quote_option(""), "%0%");
        assert_eq!(quote_option("lavfi=[a,b]"), "%11%lavfi=[a,b]");
    }

    #[test]
    fn a_backend_without_named_devices_lists_everything_but_auto() {
        let devices = vec![device("auto"), device("null")];
        assert_eq!(preferred_devices(devices), vec![device("null")]);
    }
}
