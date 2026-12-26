//! Tells when two ids are the same song. YouTube Music has one id for a song
//! and another for its video, and a local file has its own, but only tells
//! signed-in clients which belong together. Its titles and artists agree on
//! most of them, once the labels are off.

/// Words an upload's label is made of: "(Official Music Video)", "[4K]".
const LABEL_WORDS: &[&str] = &[
    "4k",
    "audio",
    "clip",
    "hd",
    "hq",
    "lyric",
    "lyrics",
    "music",
    "mv",
    "m/v",
    "officiel",
    "official",
    "video",
    "visualiser",
    "visualizer",
    "vidéo",
];
const FEATURING: &[&str] = &["feat.", "feat", "ft.", "ft", "featuring"];

/// `title` without what varies between uploads of one recording: case, the
/// artist in front, guest credits and labels like "(Official Video)". What
/// names another recording stays: "(Live)", "(Remix)", "(Acoustic)".
pub fn title_key(title: &str, artist: &str) -> String {
    let whole = plain(title);
    let artist = plain(artist);
    let mut rest = whole.as_str();
    if !artist.is_empty() {
        if let Some(after) = rest.strip_prefix(artist.as_str()) {
            if let Some(name) = [" - ", ": "].iter().find_map(|sep| after.strip_prefix(sep)) {
                rest = name;
            }
        }
    }

    let mut kept = String::new();
    while let Some(open) = rest.find(['(', '[']) {
        let Some(length) = group_length(&rest[open..]) else {
            break;
        };
        kept.push_str(without_guests(&rest[..open]));
        let group = &rest[open..open + length];
        let inside = group[1..group.len() - 1].trim();
        if !is_label(inside) && !is_guests(inside) {
            kept.push(' ');
            kept.push_str(group);
        }
        kept.push(' ');
        rest = &rest[open + length..];
    }
    kept.push_str(without_guests(rest));

    let key = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    if key.is_empty() {
        whole
    } else {
        key
    }
}

/// Lower case, with plain quotes, dashes and single spaces.
fn plain(text: &str) -> String {
    let text: String = text
        .to_lowercase()
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' => '\'',
            '\u{201c}' | '\u{201d}' => '"',
            '\u{2013}' | '\u{2014}' => '-',
            c => c,
        })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// How many bytes the bracketed group `text` opens with takes, brackets
/// inside it included. None when it never closes.
fn group_length(text: &str) -> Option<usize> {
    let mut depth = 0;
    for (at, c) in text.char_indices() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return Some(at + c.len_utf8());
        }
    }
    None
}

fn is_label(inside: &str) -> bool {
    inside
        .split_whitespace()
        .all(|word| LABEL_WORDS.contains(&word))
}

fn is_guests(inside: &str) -> bool {
    inside
        .split_whitespace()
        .next()
        .is_some_and(|word| FEATURING.contains(&word))
}

/// Cuts guests credited without brackets: "Starboy ft. Daft Punk".
fn without_guests(text: &str) -> &str {
    FEATURING
        .iter()
        .filter_map(|word| text.find(&format!(" {word} ")))
        .min()
        .map_or(text, |at| &text[..at])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uploads_of_one_recording_share_a_key() {
        for (video, song, artist) in [
            (
                "Never Gonna Give You Up",
                "Never Gonna Give You Up",
                "Rick Astley",
            ),
            (
                "Daft Punk - Crescendolls (Official Video)",
                "Crescendolls",
                "Daft Punk",
            ),
            (
                "Starboy ft. Daft Punk (Official Video)",
                "Starboy (feat. Daft Punk)",
                "The Weeknd",
            ),
            (
                "The Way I Loved You (Taylor's Version) (Lyric Video)",
                "The Way I Loved You (Taylor\u{2019}s Version)",
                "Taylor Swift",
            ),
            (
                "Rammstein \u{2013} Ohne Dich [Official 4K Video]",
                "Ohne dich",
                "Rammstein",
            ),
            (
                "Damascus (feat. Mos Def [Yasiin Bey])",
                "Damascus",
                "Gorillaz",
            ),
        ] {
            assert_eq!(title_key(video, artist), title_key(song, artist), "{video}");
        }
    }

    #[test]
    fn other_recordings_keep_their_own() {
        for other in [
            "Santé (Live)",
            "Santé ft. Someone (Live)",
            "Santé (Remix)",
            "Santé (Live Video)",
            "Santé (2022 Remaster)",
            "Santé - Acoustic",
        ] {
            assert_ne!(
                title_key(other, "Stromae"),
                title_key("Santé", "Stromae"),
                "{other}"
            );
        }
    }

    #[test]
    fn a_title_is_never_emptied() {
        assert_eq!(title_key("(Video)", "Band"), "(video)");
        assert_eq!(title_key("Broken (Video", "Band"), "broken (video");
        assert_eq!(title_key("Band", "Band"), "band");
        assert_eq!(title_key("Video Games", "Lana Del Rey"), "video games");
    }
}
