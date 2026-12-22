//! Deterministic song-matching rules, release/library tie-breaking, and
//! duration compatibility guards.

use std::time::Instant;

use super::{
    CandidateKind, LibraryStatus, MatchReason, MatcherCandidate, MatcherPick, MatcherQuery,
};

use crate::history::title::{
    allows_tight_prefix, fold_name, has_kept_brackets, is_latin, names_no_song, Analysed,
    VERSION_WORDS,
};

const TYPO_CONFIDENCE: f64 = 0.85;

/// Words that number the parts of a work. With `title::VERSION_WORDS`, they have
/// to agree exactly before two titles can match by the typo rule.
const PART_WORDS: &[&str] = &[
    "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv",
    "xvi", "xvii", "xviii", "xix", "xx", "pt", "part", "vol", "volume", "no", "act", "chapter",
];

/// How many characters a misspelt word needs. In a shorter one, a single letter
/// makes another word: "Side A" and "Side B", "Summer Love" and "Summer Dove".
const MIN_TYPO_WORD: usize = 5;

/// How many parts of a title are looked at for a credit, for each separator and
/// end. An artist is named at the start or the end, not after the ninth dash.
const MAX_CREDITS: usize = 8;

/// Checks deterministic signals before invoking the neural model:
/// 1. YouTube's own `/next` counterpart id.
/// 2. The same title by `history::title`, with artist agreement and duration check.
/// 3. Strictly only when no exact match exists: a single-character uploader
///    typo match (returned with `MatchReason::Typo` and lower confidence).
pub(super) fn deterministic_pick(
    query: &MatcherQuery,
    candidates: &[MatcherCandidate],
) -> Option<MatcherPick> {
    let started = Instant::now();
    if let Some(counterpart) = query.counterpart.as_deref() {
        if let Some((idx, cand)) = candidates
            .iter()
            .enumerate()
            .find(|(_, c)| c.id == counterpart)
        {
            let mut scores = vec![Some(0.0); candidates.len()];
            scores[idx] = Some(1.0);
            return Some(MatcherPick {
                choice_id: Some(cand.id.clone()),
                choice_index: Some(idx as u32),
                reason: MatchReason::Youtube,
                confidence: 1.0,
                none_score: 0.0,
                scores,
                elapsed_ms: started.elapsed().as_millis().min(u32::MAX as u128) as u32,
            });
        }
    }

    let is_video = query.candidate_kind == CandidateKind::Videos;
    let credits = TitleCredits::new(&query.title);
    let mut exact_indices = Vec::new();
    let mut typo_indices = Vec::new();

    for (idx, cand) in candidates.iter().enumerate() {
        let Some(matched) = matching_artist(query, &credits, cand) else {
            continue;
        };
        let source = Analysed::new(&query.title, &matched.in_source);
        let target = Analysed::new(&cand.title, matched.in_candidate);
        let compatible = duration_compatible(query.duration_ms, cand.duration_ms, is_video);
        if source.same_as(&target) {
            // An artist's own video can run far past the song: "Thriller" is a
            // 14 minute film of a 6 minute song. A reupload that long is more
            // likely a loop or a compilation.
            let long_video = matched.is_uploader
                && !is_video
                && !song_too_long(query.duration_ms, cand.duration_ms);
            if compatible || long_video {
                exact_indices.push(idx);
            }
        } else if compatible && close_typo_match(query, cand, &source, &target) {
            typo_indices.push(idx);
        }
    }

    // Exact matches strictly beat typo matches regardless of album/library rank.
    let (chosen_indices, reason, confidence) = if !exact_indices.is_empty() {
        (exact_indices, MatchReason::Rule, 1.0)
    } else if !typo_indices.is_empty() {
        (typo_indices, MatchReason::Typo, TYPO_CONFIDENCE)
    } else {
        return None;
    };

    let best_idx = chosen_indices.into_iter().max_by(|&ia, &ib| {
        tie_break_key(&candidates[ia], is_video)
            .cmp(&tie_break_key(&candidates[ib], is_video))
            .then_with(|| ib.cmp(&ia))
    })?;
    let mut scores = vec![Some(0.0); candidates.len()];
    scores[best_idx] = Some(confidence);
    Some(MatcherPick {
        choice_id: Some(candidates[best_idx].id.clone()),
        choice_index: Some(best_idx as u32),
        reason,
        confidence,
        none_score: 1.0 - confidence,
        scores,
        elapsed_ms: started.elapsed().as_millis().min(u32::MAX as u128) as u32,
    })
}

/// Tie-breaker between equivalent matching releases:
/// 1. Non-Single/non-EP album release over explicit Single/EP or albumless
///    entries (for songs).
/// 2. User library preference (`liked` > `library` > `none`).
pub(super) fn tie_break_key(cand: &MatcherCandidate, is_video: bool) -> (u8, u8) {
    let release_rank = if is_video { 0 } else { release_priority(cand) };
    let library_rank = match cand.library_status {
        LibraryStatus::Liked => 2,
        LibraryStatus::Library => 1,
        LibraryStatus::None => 0,
    };
    (release_rank, library_rank)
}

/// Release rank from YouTube Music search metadata:
/// - `1`: album release without explicit Single/EP markers (including title-track
///   albums such as "Thriller" on *Thriller*, so compilations do not outrank them)
/// - `0`: explicit Single/EP marker or no album
fn release_priority(cand: &MatcherCandidate) -> u8 {
    let Some(album) = cand
        .album
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
    else {
        return 0;
    };
    let lower = album.to_lowercase();
    if lower.ends_with(" - single")
        || lower.ends_with("(single)")
        || lower.ends_with("[single]")
        || lower.ends_with(" - ep")
        || lower.ends_with("(ep)")
        || lower.ends_with("[ep]")
    {
        0
    } else {
        1
    }
}

/// An artist both sides agree on, as each of them spells it.
struct MatchedArtist<'a> {
    in_source: String,
    in_candidate: &'a str,
    /// The source came from this artist, rather than only naming them.
    is_uploader: bool,
}

/// Finds the candidate artist that agrees with `query`, either through
/// `query.artist` or an explicit artist credit in `query.title` (e.g.
/// "Sleep Token - Ascensionism (Lyric Video)" uploaded by "Arcade Edits").
fn matching_artist<'a>(
    query: &MatcherQuery,
    credits: &TitleCredits,
    cand: &'a MatcherCandidate,
) -> Option<MatchedArtist<'a>> {
    cand.artists.iter().map(|a| a.trim()).find_map(|artist| {
        let credited = credits.of(artist);
        let is_uploader = same_name(&query.artist, artist);
        (is_uploader || credited.is_some()).then(|| MatchedArtist {
            // The title is stripped of the name as the title spells it.
            in_source: credited.unwrap_or(&query.artist).trim().to_string(),
            in_candidate: artist,
            is_uploader,
        })
    })
}

/// Whether two names are one artist's: "Beyonce" and "Beyoncé", "AC/DC" and
/// "ACDC", "Adele" and her channel "AdeleVEVO".
fn same_name(a: &str, b: &str) -> bool {
    let a = compact_name(a);
    !a.is_empty() && a == compact_name(b)
}

fn compact_name(name: &str) -> String {
    let name = fold_name(name).replace(' ', "");
    match name.strip_suffix("vevo") {
        Some(artist) if !artist.is_empty() => artist.to_string(),
        _ => name,
    }
}

/// The parts of a title that could credit an artist, as "Artist - Title" or
/// "Title / Artist", each with its `compact_name`. Worked out once per title,
/// since every artist of every candidate is looked for in them.
struct TitleCredits<'t> {
    leading: Vec<(String, &'t str)>,
    /// Before a hyphen with no spaces: "Artist-Title".
    tight: Vec<(String, &'t str)>,
    trailing: Vec<(String, &'t str)>,
}

impl<'t> TitleCredits<'t> {
    fn new(title: &'t str) -> Self {
        let named = |part: &'t str| (compact_name(part), part);
        let before = |sep: &'static str| {
            let parts = title.match_indices(sep).take(MAX_CREDITS);
            parts.map(move |(at, _)| named(&title[..at]))
        };
        let after = |sep: &'static str| {
            let parts = title.rmatch_indices(sep).take(MAX_CREDITS);
            parts.map(move |(at, sep)| named(&title[at + sep.len()..]))
        };
        Self {
            leading: [" - ", " \u{2013} ", " \u{2014} ", " | ", ": "]
                .into_iter()
                .flat_map(before)
                .collect(),
            tight: before("-").collect(),
            trailing: [
                " - ",
                " \u{2013} ",
                " \u{2014} ",
                " | ",
                ": ",
                " / ",
                " by ",
            ]
            .into_iter()
            .flat_map(after)
            .collect(),
        }
    }

    /// The part of the title that credits `artist`, as the title spells it.
    fn of(&self, artist: &str) -> Option<&'t str> {
        let name = compact_name(artist);
        let tight: &[_] = if allows_tight_prefix(artist) {
            &self.tight
        } else {
            &[]
        };
        self.leading
            .iter()
            .chain(tight)
            .chain(&self.trailing)
            .find(|(part, _)| !part.is_empty() && *part == name)
            .map(|(_, part)| *part)
    }
}

/// A song more than 30 seconds longer than the video is another cut.
fn song_too_long(source_ms: Option<u32>, cand_ms: Option<u32>) -> bool {
    match (source_ms, cand_ms) {
        (Some(q_ms), Some(c_ms)) => to_seconds(c_ms) > to_seconds(q_ms).saturating_add(30),
        _ => false,
    }
}

pub(super) fn duration_compatible(
    source_ms: Option<u32>,
    cand_ms: Option<u32>,
    is_video: bool,
) -> bool {
    let (Some(q_ms), Some(c_ms)) = (source_ms, cand_ms) else {
        return true;
    };
    let q_s = to_seconds(q_ms);
    let c_s = to_seconds(c_ms);
    if is_video {
        q_s.abs_diff(c_s) <= 45
    } else {
        // A video more than 90s longer than the song is likely a compilation.
        !song_too_long(source_ms, cand_ms) && q_s <= c_s.saturating_add(90)
    }
}

/// Checks whether a candidate's artist could plausibly be the same artist as
/// `query` before asking the local model to score them. Prevents same-title
/// covers by unrelated artists from ever passing through Laya while still
/// allowing:
/// - names that match, or hold one another as whole words ("Radiohead Official")
/// - fan/label reuploaders when the candidate artist appears in `query.title`
/// - an artist in another script who is credited in Latin letters, when the
///   song could be the same one too (see `romanized_song`)
pub(super) fn artist_compatible_for_model(query: &MatcherQuery, cand: &MatcherCandidate) -> bool {
    if fold_name(&query.artist).is_empty() || cand.artists.is_empty() {
        return true;
    }
    let credits = TitleCredits::new(&query.title);
    cand.artists.iter().any(|artist| {
        same_name(&query.artist, artist)
            || names_artist(&query.artist, artist)
            || names_artist(artist, &query.artist)
            || names_artist(&query.title, artist)
            || credits.of(artist).is_some()
            || (!is_latin(&query.artist) && is_latin(artist) && romanized_song(query, cand, artist))
    })
}

/// Whether `text` has the name `artist` in it as whole words, so "Om" is not in
/// "Tom Petty". A name of one character is too common a word to go by, and so
/// is one with nothing but punctuation.
fn names_artist(text: &str, artist: &str) -> bool {
    let (text, artist) = (fold_name(text), fold_name(artist));
    let length = artist.chars().count();
    if length < 2 {
        return false;
    }
    // Scripts written without spaces run names into the words around them.
    contains_words(&text, &artist) || (!is_latin(&artist) && length >= 3 && text.contains(&artist))
}

fn contains_words(text: &str, words: &str) -> bool {
    !words.is_empty() && format!(" {text} ").contains(&format!(" {words} "))
}

/// Whether a Latin-script candidate could be the song of an artist written in
/// another script: "米津玄師" is "Kenshi Yonezu", but any other Latin name would
/// look just as good. The titles have to agree, or, when one is a romanization
/// that only the model can read, the lengths do.
fn romanized_song(query: &MatcherQuery, cand: &MatcherCandidate, artist: &str) -> bool {
    if query.candidate_kind != CandidateKind::Songs {
        return false;
    }
    let source = Analysed::new(&query.title, &query.artist);
    let target = Analysed::new(&cand.title, artist);
    let shares_title = source.same_as(&target)
        || source.keys().iter().any(|a| {
            target.keys().iter().any(|b| {
                (contains_words(a, b) && !names_no_song(b))
                    || (contains_words(b, a) && !names_no_song(a))
            })
        });
    let same_length = match (query.duration_ms, cand.duration_ms) {
        (Some(q_ms), Some(c_ms)) => to_seconds(q_ms).abs_diff(to_seconds(c_ms)) <= 10,
        _ => false,
    };
    shares_title || (!is_latin(&query.title) && is_latin(&cand.title) && same_length)
}

pub(super) fn to_seconds(ms: u32) -> u32 {
    ms.saturating_add(500) / 1000
}

pub(super) fn format_clock(ms: u32) -> String {
    let secs = to_seconds(ms);
    format!("{}:{:02}", secs / 60, secs % 60)
}

/// Catches single-character uploader typos (such as "Ascencionism" vs
/// "Ascensionism") for Match Songs review suggestions only, when:
/// - Both durations are known and agree within 5 seconds
/// - Neither raw title has kept (non-label, non-guest) brackets
/// - One word differs, by one character, and has at least `MIN_TYPO_WORD`
/// - Digits, part numbers and version words agree identically
fn close_typo_match(
    query: &MatcherQuery,
    cand: &MatcherCandidate,
    source: &Analysed,
    target: &Analysed,
) -> bool {
    let (Some(q_ms), Some(c_ms)) = (query.duration_ms, cand.duration_ms) else {
        return false;
    };
    if to_seconds(q_ms).abs_diff(to_seconds(c_ms)) > 5
        || has_kept_brackets(&query.title)
        || has_kept_brackets(&cand.title)
    {
        return false;
    }
    source
        .keys()
        .iter()
        .any(|a| target.keys().iter().any(|b| one_word_misspelt(a, b)))
}

fn one_word_misspelt(a: &str, b: &str) -> bool {
    if a.split(' ').count() != b.split(' ').count() {
        return false;
    }
    let mut differing = a.split(' ').zip(b.split(' ')).filter(|(a, b)| a != b);
    let (Some((a, b)), None) = (differing.next(), differing.next()) else {
        return false;
    };
    let means_something = |word: &str| PART_WORDS.contains(&word) || VERSION_WORDS.contains(&word);
    let long_enough = |word: &str| word.chars().count() >= MIN_TYPO_WORD;
    long_enough(a)
        && long_enough(b)
        && !means_something(a)
        && !means_something(b)
        && same_digits(a, b)
        && edit_distance_at_most_one(a, b)
}

fn same_digits(a: &str, b: &str) -> bool {
    a.chars()
        .filter(char::is_ascii_digit)
        .eq(b.chars().filter(char::is_ascii_digit))
}

fn edit_distance_at_most_one(a: &str, b: &str) -> bool {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    if ac.len().abs_diff(bc.len()) > 1 {
        return false;
    }
    let (mut i, mut j, mut edits) = (0usize, 0usize, 0usize);
    while i < ac.len() && j < bc.len() {
        if ac[i] == bc[j] {
            i += 1;
            j += 1;
        } else {
            edits += 1;
            if edits > 1 {
                return false;
            }
            if ac.len() > bc.len() {
                i += 1;
            } else if bc.len() > ac.len() {
                j += 1;
            } else {
                i += 1;
                j += 1;
            }
        }
    }
    edits + (ac.len() - i) + (bc.len() - j) <= 1
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(
        id: &str,
        title: &str,
        artist: &str,
        duration_ms: Option<u32>,
        album: Option<&str>,
        library_status: LibraryStatus,
    ) -> MatcherCandidate {
        MatcherCandidate {
            id: id.into(),
            title: title.into(),
            artists: vec![artist.into()],
            duration_ms,
            album: album.map(str::to_string),
            library_status,
        }
    }

    #[test]
    fn an_audio_stream_is_the_song_and_a_live_stream_is_not() {
        let album = [cand(
            "yt:song",
            "What do you want from me?",
            "Bad Omens",
            Some(176_000),
            Some("THE DEATH OF PEACE OF MIND"),
            LibraryStatus::None,
        )];
        let pick = |label: &str| {
            let query = MatcherQuery {
                title: format!("Bad Omens - What do you want from me? ({label})"),
                artist: "SUMERIAN".into(),
                duration_ms: Some(176_000),
                candidate_kind: CandidateKind::Songs,
                counterpart: None,
            };
            deterministic_pick(&query, &album).and_then(|pick| pick.choice_id)
        };
        assert_eq!(pick("Official Audio Stream").as_deref(), Some("yt:song"));
        assert_eq!(pick("Official Live Stream"), None);
    }

    #[test]
    fn deterministic_pick_matches_reuploaders_and_rejects_live_and_wrong_artists() {
        let geth_query = MatcherQuery {
            title: "Sleep Token - Gethsemane".into(),
            artist: "RockHype".into(),
            duration_ms: Some(384_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let geth_cands = vec![
            cand(
                "yt:live",
                "Gethsemane (Live)",
                "Sleep Token",
                Some(400_000),
                None,
                LibraryStatus::None,
            ),
            cand(
                "yt:om",
                "Gethsemane",
                "Om",
                Some(600_000),
                Some("Advaitic Songs"),
                LibraryStatus::None,
            ),
            cand(
                "yt:geth",
                "Gethsemane",
                "Sleep Token",
                Some(384_000),
                Some("Even In Arcadia"),
                LibraryStatus::None,
            ),
        ];
        let pick = deterministic_pick(&geth_query, &geth_cands).expect("rule match");
        assert_eq!(pick.choice_id.as_deref(), Some("yt:geth"));
        assert_eq!(pick.reason, MatchReason::Rule);

        // Arcade Edits reupload of Sleep Token - Ascensionism (Lyric Video).
        let asc_query = MatcherQuery {
            title: "Sleep Token - Ascensionism (Lyric Video)".into(),
            artist: "Arcade Edits".into(),
            duration_ms: None,
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let asc_cands = vec![
            cand(
                "yt:asc",
                "Ascensionism",
                "Sleep Token",
                Some(429_000),
                Some("Take Me Back To Eden"),
                LibraryStatus::None,
            ),
            cand(
                "yt:dance",
                "I Wanna Dance With Somebody (from the room below)",
                "Sleep Token",
                Some(169_000),
                Some("Sundowning (Deluxe)"),
                LibraryStatus::None,
            ),
        ];
        let asc_pick = deterministic_pick(&asc_query, &asc_cands).expect("asc rule match");
        assert_eq!(asc_pick.choice_id.as_deref(), Some("yt:asc"));
        assert_eq!(asc_pick.reason, MatchReason::Rule);

        // Trailing " - Lyric Video" plus 1-char uploader typo ("Ascencionism")
        // reports MatchReason::Typo with lower confidence than an exact match.
        let typo_query = MatcherQuery {
            title: "Sleep Token - Ascencionism - Lyric Video".into(),
            artist: "Opokalipsa".into(),
            duration_ms: Some(429_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let typo_pick = deterministic_pick(&typo_query, &asc_cands).expect("typo rule match");
        assert_eq!(typo_pick.choice_id.as_deref(), Some("yt:asc"));
        assert_eq!(typo_pick.reason, MatchReason::Typo);
        assert!(typo_pick.confidence < 1.0);

        // Tight "ARTIST-title" with no spaces around the hyphen.
        let tight_query = MatcherQuery {
            title: "SAINT SLUMBER-it's okay to be afraid".into(),
            artist: "VanillaSun".into(),
            duration_ms: Some(204_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let tight_cands = vec![cand(
            "yt:saint",
            "it's okay to be afraid",
            "Saint Slumber",
            Some(203_000),
            Some("BECOMING NOTHING."),
            LibraryStatus::Liked,
        )];
        let tight_pick = deterministic_pick(&tight_query, &tight_cands).expect("tight dash match");
        assert_eq!(tight_pick.choice_id.as_deref(), Some("yt:saint"));
        assert_eq!(tight_pick.reason, MatchReason::Rule);

        // Live and instrumental versions stay strictly apart from the studio vocal.
        let live_query = MatcherQuery {
            title: "Sleep Token - Gethsemane (Live at Wembley)".into(),
            artist: "FanChannel".into(),
            duration_ms: Some(410_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        assert!(deterministic_pick(&live_query, &geth_cands[2..]).is_none());

        let inst_cands = vec![
            cand(
                "yt:asc_inst",
                "Ascensionism (Instrumental)",
                "Sleep Token",
                Some(429_000),
                Some("Take Me Back To Eden (Instrumental)"),
                LibraryStatus::None,
            ),
            cand(
                "yt:asc_dash_inst",
                "Ascensionism - Instrumental",
                "Sleep Token",
                Some(429_000),
                None,
                LibraryStatus::None,
            ),
        ];
        assert!(deterministic_pick(&asc_query, &inst_cands).is_none());

        // Signed-in YouTube counterpart beats everything.
        let cp_query = MatcherQuery {
            title: "Different Video Title".into(),
            artist: "Channel".into(),
            duration_ms: None,
            candidate_kind: CandidateKind::Songs,
            counterpart: Some("yt:geth".into()),
        };
        let cp_pick = deterministic_pick(&cp_query, &geth_cands).expect("counterpart match");
        assert_eq!(cp_pick.choice_id.as_deref(), Some("yt:geth"));
        assert_eq!(cp_pick.reason, MatchReason::Youtube);
    }

    #[test]
    fn typo_rule_rejects_roman_numerals_kept_brackets_and_never_beats_exact() {
        // Roman numeral parts stay strictly apart ("Phantom Pt. I" vs "Phantom Pt. II").
        let pt1 = MatcherQuery {
            title: "Phantom Pt. I".into(),
            artist: "Justice".into(),
            duration_ms: Some(260_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let pt2 = vec![cand(
            "yt:pt2",
            "Phantom Pt. II",
            "Justice",
            Some(260_000),
            Some("Cross"),
            LibraryStatus::None,
        )];
        assert!(deterministic_pick(&pt1, &pt2).is_none());

        // Kept brackets on raw titles disqualify typo matching.
        let bracketed = MatcherQuery {
            title: "Track (Remix A)".into(),
            artist: "Band".into(),
            duration_ms: Some(200_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let bracketed_cand = vec![cand(
            "yt:rb",
            "Track (Remix B)",
            "Band",
            Some(200_000),
            Some("Album"),
            LibraryStatus::None,
        )];
        assert!(deterministic_pick(&bracketed, &bracketed_cand).is_none());

        // Exact match ALWAYS beats a typo match even when the typo candidate has a better album/library rank.
        let exact_query = MatcherQuery {
            title: "Ascensionism".into(),
            artist: "Sleep Token".into(),
            duration_ms: Some(429_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let mixed = vec![
            cand(
                "yt:typo_liked",
                "Ascencionism",
                "Sleep Token",
                Some(429_000),
                Some("Take Me Back To Eden"),
                LibraryStatus::Liked,
            ),
            cand(
                "yt:exact_ep",
                "Ascensionism",
                "Sleep Token",
                Some(429_000),
                Some("Ascensionism - Single"),
                LibraryStatus::None,
            ),
        ];
        let pick = deterministic_pick(&exact_query, &mixed).expect("exact wins");
        assert_eq!(pick.choice_id.as_deref(), Some("yt:exact_ep"));
        assert_eq!(pick.reason, MatchReason::Rule);
    }

    #[test]
    fn tie_break_penalizes_explicit_singles_without_downgrading_title_track_albums() {
        // Explicit Single/EP loses to an album release.
        let query = MatcherQuery {
            title: "The Devil Wears Prada - Ritual (Official Video)".into(),
            artist: "Solid State Records".into(),
            duration_ms: Some(180_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let cands = vec![
            cand(
                "yt:single",
                "Ritual",
                "The Devil Wears Prada",
                Some(180_000),
                Some("Ritual - Single"),
                LibraryStatus::Liked,
            ),
            cand(
                "yt:ep",
                "Ritual",
                "The Devil Wears Prada",
                Some(180_000),
                Some("Ritual - EP"),
                LibraryStatus::Liked,
            ),
            cand(
                "yt:album",
                "Ritual",
                "The Devil Wears Prada",
                Some(180_000),
                Some("Flowers"),
                LibraryStatus::None,
            ),
        ];
        let pick = deterministic_pick(&query, &cands).expect("album wins");
        assert_eq!(pick.choice_id.as_deref(), Some("yt:album"));

        // Title-track album ("Thriller" on Thriller) keeps search order ahead
        // of a compilation ("Thriller" on Number Ones).
        let thriller_q = MatcherQuery {
            title: "Michael Jackson - Thriller (Official Video)".into(),
            artist: "Michael Jackson".into(),
            duration_ms: Some(357_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let thriller_cands = vec![
            cand(
                "yt:orig",
                "Thriller",
                "Michael Jackson",
                Some(357_000),
                Some("Thriller"),
                LibraryStatus::None,
            ),
            cand(
                "yt:comp",
                "Thriller",
                "Michael Jackson",
                Some(357_000),
                Some("Number Ones"),
                LibraryStatus::None,
            ),
        ];
        let thriller_pick = deterministic_pick(&thriller_q, &thriller_cands).expect("orig wins");
        assert_eq!(thriller_pick.choice_id.as_deref(), Some("yt:orig"));
    }

    fn query(title: &str, artist: &str, seconds: u32) -> MatcherQuery {
        MatcherQuery {
            title: title.into(),
            artist: artist.into(),
            duration_ms: Some(seconds * 1000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        }
    }

    fn found(title: &str, artist: &str) -> MatcherCandidate {
        cand(
            "yt:found",
            title,
            artist,
            Some(200_000),
            None,
            LibraryStatus::None,
        )
    }

    #[test]
    fn artist_spellings_agree() {
        for (a, b) in [
            ("Beyonce", "Beyoncé"),
            ("Bjork", "Björk"),
            ("Guns N\u{2019} Roses", "Guns N' Roses"),
            ("Simon & Garfunkel", "Simon and Garfunkel"),
            ("ACDC", "AC/DC"),
            ("AdeleVEVO", "Adele"),
        ] {
            for (source, target) in [(a, b), (b, a)] {
                let cands = [found("Some Song", target)];
                let by_uploader = query("Some Song", source, 200);
                let by_title = query(&format!("{source} - Some Song"), "Fan Uploads", 200);
                for q in [by_uploader, by_title] {
                    assert!(
                        deterministic_pick(&q, &cands).is_some(),
                        "{q:?} should match {target:?}"
                    );
                    assert!(artist_compatible_for_model(&q, &cands[0]), "{q:?}");
                }
            }
        }
    }

    #[test]
    fn artist_names_match_as_whole_words() {
        for (source, target) in [
            ("Tom Petty", "Om"),
            ("Om", "Tom Petty"),
            ("Radiohead", "A"),
            ("A Perfect Circle", "A"),
            ("Some Band", "!!!"),
        ] {
            let q = query("Some Song", source, 200);
            let c = found("Some Song", target);
            assert!(
                !artist_compatible_for_model(&q, &c),
                "{source:?} {target:?}"
            );
            assert!(deterministic_pick(&q, &[c]).is_none());
        }
        for (source, target) in [
            ("Om", "Om"),
            ("A", "A"),
            ("Radiohead Official", "Radiohead"),
            ("Ayase / YOASOBI", "YOASOBI"),
        ] {
            let q = query("Some Song", source, 200);
            assert!(
                artist_compatible_for_model(&q, &found("Other", target)),
                "{source:?} {target:?}"
            );
        }
        // Credited in the title of a reupload.
        let q = query("Sleep Token Ascensionism lyrics", "Arcade Edits", 200);
        assert!(artist_compatible_for_model(
            &q,
            &found("Ascensionism", "Sleep Token")
        ));
        // "Om" is not credited by "Tomorrow".
        let q = query("Tomorrow", "Arcade Edits", 200);
        assert!(!artist_compatible_for_model(&q, &found("Tomorrow", "Om")));
    }

    #[test]
    fn an_artist_in_another_script_needs_the_song_to_fit() {
        let compatible = |q: &MatcherQuery, title: &str, artist: &str, seconds: u32| {
            let mut c = found(title, artist);
            c.duration_ms = Some(seconds * 1000);
            artist_compatible_for_model(q, &c)
        };
        let lemon = query("Lemon", "米津玄師", 256);
        assert!(compatible(&lemon, "Lemon", "Kenshi Yonezu", 200));
        assert!(!compatible(&lemon, "Angel", "Massive Attack", 256));

        // A romanized title can only be told by its length.
        let gunjo = query("群青", "ヨアソビ", 248);
        assert!(compatible(&gunjo, "Gunjō", "YOASOBI", 249));
        assert!(!compatible(&gunjo, "Angel", "Massive Attack", 379));

        // Not on a Videos search, where anyone can be the uploader.
        let mut video = lemon.clone();
        video.candidate_kind = CandidateKind::Videos;
        assert!(!compatible(&video, "Lemon", "Kenshi Yonezu", 256));

        // A Latin channel is not a Japanese artist unless it credits them.
        let fan = query("Lemon", "Arcade Edits", 256);
        assert!(!compatible(&fan, "Lemon", "米津玄師", 256));
        let credited = query("米津玄師MV「Lemon」", "Arcade Edits", 256);
        assert!(compatible(&credited, "Lemon", "米津玄師", 256));
    }

    #[test]
    fn an_artists_own_long_video_still_matches_its_song() {
        let thriller = |q: MatcherQuery| {
            let mut c = found("Thriller", "Michael Jackson");
            c.duration_ms = Some(358_000);
            deterministic_pick(&q, &[c])
        };
        let title = "Michael Jackson - Thriller (Official Video)";
        assert!(thriller(query(title, "Michael Jackson", 822)).is_some());
        // A reupload that long, a song far longer than its video, or a title
        // that is only close stay out.
        assert!(thriller(query(title, "One Hour Loops", 822)).is_none());
        assert!(thriller(query(title, "Michael Jackson", 300)).is_none());
        assert!(thriller(query("Thrillar", "Michael Jackson", 822)).is_none());
    }

    #[test]
    fn a_typo_needs_a_long_enough_word() {
        for (a, b) in [
            ("Side A", "Side B"),
            ("Prelude in A minor", "Prelude in B minor"),
            ("Interlude A", "Interlude B"),
            ("Summer Love", "Summer Dove"),
            ("Movement XII", "Movement XIII"),
            ("Movement XVIII", "Movement XVII"),
            ("Movement XIX", "Movement XX"),
            ("Chapter 11", "Chapter 12"),
            ("Night Remaster", "Night Remastered"),
        ] {
            let cands = [found(b, "Band")];
            assert!(
                deterministic_pick(&query(a, "Band", 200), &cands).is_none(),
                "{a:?} is not {b:?}"
            );
        }
        let cands = [found("Ascensionism", "Band")];
        let pick = deterministic_pick(&query("Ascencionism", "Band", 200), &cands).unwrap();
        assert_eq!(pick.reason, MatchReason::Typo);
    }

    #[test]
    fn to_seconds_does_not_overflow() {
        assert_eq!(to_seconds(u32::MAX), u32::MAX / 1000);
    }

    #[test]
    fn finds_credits_in_a_very_long_title_at_once() {
        let started = Instant::now();
        let title = format!("Band - x{} | Fan", " - hd".repeat(50_000));
        let credits = TitleCredits::new(&title);
        assert_eq!(credits.of("BAND"), Some("Band"));
        assert_eq!(credits.of("Fan"), Some("Fan"));
        assert_eq!(credits.of("Nobody"), None);
        assert_eq!(credits.of("!"), None);
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }
}
