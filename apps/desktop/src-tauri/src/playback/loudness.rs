//! Stable volume: the gain a track gets from the loudness YouTube measured for
//! it, and the mpv filter that applies it.

use super::stats::measured_filter;
use crate::settings::StableVolume;

/// Stable volume's state: whether it is on, and the loudness of the track
/// playing, kept so switching it mid-song applies to that song.
#[derive(Default)]
pub(super) struct Loudness {
    pub(super) stable: StableVolume,
    pub(super) track_db: Option<f64>,
    /// Stats for nerds: measure the audio either side of the gain.
    pub(super) measure: bool,
}

impl Loudness {
    /// The `af` for a track this loud, meters included when they are on.
    pub(super) fn filter(&self, track_db: Option<f64>) -> String {
        let gain = stable_volume_filter(self.stable, track_db);
        if self.measure {
            measured_filter(&gain)
        } else {
            gain
        }
    }
}

/// The most a quiet track is turned up. Past this the limiter would be
/// flattening a dynamic track's loudest moments by more than it is worth.
pub const MAX_BOOST_DB: f64 = 6.0;

/// The `af` value that plays a track `loudness_db` above YouTube's reference
/// (below it, when negative) at the reference instead. Empty, so no filter,
/// when there is nothing to change.
///
/// A boost goes through a limiter holding peaks at -1 dBFS: a quiet track can
/// still have peaks at full scale, which a plain gain would clip. It leaves
/// everything under that ceiling untouched.
pub fn stable_volume_filter(mode: StableVolume, loudness_db: Option<f64>) -> String {
    match stable_volume_gain(mode, loudness_db) {
        None => String::new(),
        Some(gain) if has_limiter(gain) => {
            format!("lavfi=[volume={gain:.2}dB,alimiter=limit=0.891:level=disabled]")
        }
        Some(gain) => format!("lavfi=[volume={gain:.2}dB]"),
    }
}

/// Whether stable volume puts `gain_db` through the limiter: a boost can
/// clip, a cut cannot.
pub fn has_limiter(gain_db: f64) -> bool {
    gain_db > 0.0
}

/// The gain stable volume applies, in dB: negative turns a loud track down,
/// positive turns a quiet one up. None when it leaves the track alone.
pub fn stable_volume_gain(mode: StableVolume, loudness_db: Option<f64>) -> Option<f64> {
    match (mode, loudness_db) {
        (StableVolume::Off, _) | (_, None) => None,
        (_, Some(db)) if db > 0.0 => Some(-db),
        (StableVolume::On, Some(db)) if db < 0.0 => Some((-db).min(MAX_BOOST_DB)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The `af` string mpv gets for each mode and YouTube loudness: positive
    /// is louder than the reference, negative quieter.
    #[test]
    fn stable_volume_filter_for_each_mode_and_loudness() {
        let mut table = Vec::new();
        for mode in [StableVolume::Off, StableVolume::On, StableVolume::LoudOnly] {
            for loudness in [None, Some(6.0), Some(0.0), Some(-3.0), Some(-20.0)] {
                let filter = stable_volume_filter(mode, loudness);
                table.push(format!("{mode:?} {loudness:?} -> {filter:?}"));
            }
        }
        insta::assert_snapshot!(table.join("\n"));
    }
}
