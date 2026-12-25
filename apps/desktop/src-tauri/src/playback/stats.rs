//! Stats for nerds: the meters either side of the gain, and what they and mpv
//! say about the song playing.

use super::loudness::{has_limiter, stable_volume_gain, Loudness};
use crate::settings::StableVolume;
use libmpv2::Mpv;
use serde::Serialize;
use std::{collections::HashMap, sync::Mutex};

/// The meter ffmpeg's `ebur128` filter runs, publishing through mpv's
/// `af-metadata/<label>`: loudness per EBU R128, and the true peak so far.
/// It converts samples to doubles but keeps their rate, so it changes nothing
/// that plays.
const METER: &str = "lavfi=[ebur128=metadata=1:peak=true]";

/// `gain` between two meters, `in` before it and `out` after it. With no gain
/// there is nothing to compare, and one meter is enough.
pub fn measured_filter(gain: &str) -> String {
    if gain.is_empty() {
        format!("@in:{METER}")
    } else {
        format!("@in:{METER},{gain},@out:{METER}")
    }
}

/// How far the limiter pulled the loudest peak down, in dB. The gain is
/// linear, so without the limiter the output peak would be the input's plus
/// the gain exactly; measurement noise under 0.05 dB reads as none.
pub fn limiter_reduction(peak_db: f64, gain_db: f64, output_peak_db: f64) -> f64 {
    let reduction = peak_db + gain_db - output_peak_db;
    if reduction < 0.05 {
        0.0
    } else {
        reduction
    }
}

/// Stats for nerds, for the song playing. Each is None when mpv or the meters
/// have nothing to say yet.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioStats {
    pub codec: Option<String>,
    pub sample_rate: Option<u64>,
    pub channels: Option<String>,
    /// Bits per second, as mpv estimates it from the stream.
    pub bitrate: Option<i64>,
    /// How far YouTube measured the track above its reference level.
    pub youtube_loudness_db: Option<f64>,
    /// Stable volume's gain; None when it leaves the track alone.
    pub gain_db: Option<f64>,
    /// The ReplayGain tag mpv applies to a local file with stable volume on.
    pub replaygain_db: Option<f64>,
    /// Loudness over the song so far, in LUFS: its average level.
    pub integrated_lufs: Option<f64>,
    /// Loudness over the last 400 ms.
    pub momentary_lufs: Option<f64>,
    /// The track's loudest true peak so far, before the gain, in dBTP.
    pub peak_db: Option<f64>,
    /// The loudest true peak after the gain and limiter. None under
    /// ReplayGain, which no meter sees.
    pub output_peak_db: Option<f64>,
    /// How far the limiter pulled peaks down; None when there is no limiter.
    pub limiter_db: Option<f64>,
}

/// One `ebur128` meter's readings.
struct Meter {
    integrated: Option<f64>,
    momentary: Option<f64>,
    peak_db: Option<f64>,
}

impl Meter {
    /// mpv gives filter metadata as a JSON object of strings.
    fn parse(json: &str) -> Option<Self> {
        let values: HashMap<String, String> = serde_json::from_str(json).ok()?;
        let number = |key: &str| values.get(key)?.parse::<f64>().ok();
        // ebur128 reports silence as -70 LUFS or below; that is no reading.
        let loudness = |key: &str| number(key).filter(|lufs| *lufs > -70.0);
        Some(Self {
            integrated: loudness("lavfi.r128.I"),
            momentary: loudness("lavfi.r128.M"),
            peak_db: number("lavfi.r128.true_peak")
                .filter(|linear| *linear > 0.0)
                .map(|linear| 20.0 * linear.log10()),
        })
    }
}

/// What stats for nerds shows. The meters read nothing while it is off.
pub(super) fn read(mpv: &Mpv, loudness: &Mutex<Loudness>) -> AudioStats {
    let (stable, track_db) = {
        let loudness = loudness.lock().expect("loudness mutex");
        (loudness.stable, loudness.track_db)
    };
    let gain_db = stable_volume_gain(stable, track_db);

    let string = |name: &str| mpv.get_property::<String>(name).ok();
    let params: Option<serde_json::Value> =
        string("audio-params").and_then(|json| serde_json::from_str(&json).ok());
    let input = string("af-metadata/in").and_then(|json| Meter::parse(&json));
    let output = string("af-metadata/out").and_then(|json| Meter::parse(&json));
    let peak_db = input.as_ref().and_then(|m| m.peak_db);
    let output_peak_db = output.as_ref().and_then(|m| m.peak_db);
    // mpv applies a local file's ReplayGain after the `af` chain, where
    // neither meter sees it.
    let replaygain_db = if stable == StableVolume::Off {
        None
    } else {
        mpv.get_property::<f64>("current-tracks/audio/replaygain-track-gain")
            .ok()
    };

    AudioStats {
        codec: string("audio-codec-name"),
        sample_rate: params.as_ref().and_then(|p| p.get("samplerate")?.as_u64()),
        channels: params
            .as_ref()
            .and_then(|p| Some(p.get("hr-channels")?.as_str()?.to_string())),
        bitrate: mpv.get_property::<i64>("audio-bitrate").ok(),
        youtube_loudness_db: track_db,
        gain_db,
        replaygain_db,
        integrated_lufs: input.as_ref().and_then(|m| m.integrated),
        momentary_lufs: input.as_ref().and_then(|m| m.momentary),
        peak_db,
        // With no gain there is no `out` meter, and nothing between the
        // two: the output peak is the input's, unless ReplayGain moved it.
        output_peak_db: match (gain_db, replaygain_db) {
            (Some(_), _) => output_peak_db,
            (None, None) => peak_db,
            (None, Some(_)) => None,
        },
        limiter_db: match (gain_db, peak_db, output_peak_db) {
            (Some(gain), Some(peak), Some(out)) if has_limiter(gain) => {
                Some(limiter_reduction(peak, gain, out))
            }
            _ => None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_meter_reads_loudness_and_converts_the_peak_to_db() {
        let meter = Meter::parse(
            r#"{"lavfi.r128.I":"-14.2","lavfi.r128.M":"-70.0","lavfi.r128.true_peak":"0.5"}"#,
        )
        .expect("a reading");
        assert_eq!(meter.integrated, Some(-14.2));
        assert_eq!(meter.momentary, None, "silence is no reading");
        let peak = meter.peak_db.expect("a peak");
        assert!(
            (peak + 6.02).abs() < 0.01,
            "half scale is -6 dB, got {peak}"
        );
    }

    #[test]
    fn a_silent_meter_has_no_peak() {
        let meter = Meter::parse(r#"{"lavfi.r128.true_peak":"0"}"#).expect("a reading");
        assert_eq!(meter.peak_db, None);
        assert!(Meter::parse("not json").is_none());
    }
}
