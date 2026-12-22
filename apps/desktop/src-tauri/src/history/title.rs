//! Tells when two ids are the same song. YouTube Music has one id for a song
//! and another for its video, and a local file has its own, but only tells
//! signed-in clients which belong together. Its titles and artists agree on
//! most of them, once the labels, script duplicates and punctuation are off.

use std::collections::{BTreeSet, HashMap};

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

/// How long a title or an artist's name may be. YouTube's own stop at 100.
const MAX_NAME_CHARS: usize = 512;

/// The start of `text`, no longer than a title can be. For text from outside
/// the app, whose length costs time in every comparison.
pub(crate) fn clip(text: &str) -> &str {
    match text.char_indices().nth(MAX_NAME_CHARS) {
        Some((end, _)) => text[..end].trim_end(),
        None => text,
    }
}

/// Words an upload's label is made of: "(Official Music Video)", "[4K]".
pub(crate) const LABEL_WORDS: &[&str] = &[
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
    "stream",
    "video",
    "visualiser",
    "visualizer",
    "vidéo",
];
pub(crate) const FEATURING: &[&str] = &["feat.", "feat", "ft.", "ft", "featuring"];

/// Words that name another take, edition or language of a song. A title left
/// with nothing else names no song at all.
pub(crate) const VERSION_WORDS: &[&str] = &[
    "acoustic",
    "chinese",
    "clean",
    "cover",
    "deluxe",
    "demo",
    "edit",
    "edition",
    "english",
    "explicit",
    "extended",
    "inst",
    "instrumental",
    "japanese",
    "karaoke",
    "korean",
    "live",
    "mix",
    "nightcore",
    "remaster",
    "remastered",
    "remix",
    "reprise",
    "reverb",
    "session",
    "slowed",
    "sped",
    "stripped",
    "unplugged",
    "ver",
    "version",
];

/// Words that only describe a version beside one of `VERSION_WORDS`: "Radio
/// Edit" is a version, "Radio" a song.
const VERSION_FILLERS: &[&str] = &[
    "album", "mono", "original", "radio", "single", "stereo", "up",
];

/// Native-script version, edition, or language markers that must never be
/// dropped when extracting a Latin title alongside a non-Latin prefix.
const NATIVE_VERSION_MARKERS: &[&str] = &[
    "版",
    "ライブ",
    "라이브",
    "버전",
    "カバー",
    "커버",
    "アコースティック",
    "어쿠스틱",
    "リミックス",
    "리믹스",
    "インスト",
    "인스트",
    "デモ",
    "데모",
    "エディット",
    "日本語",
    "韓国語",
    "한국어",
    "英語",
    "영어",
    "中文",
    "國語",
    "粵語",
    "翻唱",
    "现场",
    "現場",
    "伴奏",
    "纯音乐",
    "純音樂",
];

/// The parts of a title written in two scripts.
struct Scripts {
    native: BTreeSet<String>,
    latin: BTreeSet<String>,
    /// Brackets and version words, which belong to the title in both scripts.
    tags: BTreeSet<String>,
}

impl Scripts {
    /// One title may spell out more than the other ("毎日 - Every Day" and
    /// "毎日 - Every Day - Mainichi"), but never on a different version.
    fn agree(&self, other: &Self) -> bool {
        let within = |a: &BTreeSet<String>, b: &BTreeSet<String>| a.is_subset(b) || b.is_subset(a);
        self.tags == other.tags
            && within(&self.native, &other.native)
            && within(&self.latin, &other.latin)
    }

    fn new<'a>(
        native: impl IntoIterator<Item = &'a str>,
        latin: impl IntoIterator<Item = &'a str>,
        base: &str,
        latin_text: &str,
    ) -> Self {
        let fold = |segments: &mut dyn Iterator<Item = &'a str>| {
            segments
                .map(|seg| fold_and_words(strip_parens(seg).trim()))
                .collect()
        };
        Self {
            native: fold(&mut native.into_iter()),
            latin: fold(&mut latin.into_iter()),
            tags: extract_paren_groups(base)
                .iter()
                .map(|group| fold_and_words(group))
                .chain(version_words(latin_text).map(fold_and_words))
                .collect(),
        }
    }
}

#[cfg(test)]
fn same_title(a: &str, b: &str, artist: &str) -> bool {
    Analysed::new(a, artist).same_as(&Analysed::new(b, artist))
}

/// A title worked out once, to compare with others by the same artist: its
/// normalised keys, by the seven rule changes measured in
/// `scripts/title-matching/rules.py`, and its two sides when it has two scripts.
pub(crate) struct Analysed {
    keys: BTreeSet<String>,
    scripts: Option<Scripts>,
}

impl Analysed {
    pub(crate) fn new(title: &str, artist: &str) -> Self {
        let (keys, scripts) = analyse(title, artist);
        Self { keys, scripts }
    }

    pub(crate) fn keys(&self) -> &BTreeSet<String> {
        &self.keys
    }

    /// What to file this title under so that any other `same_as` it shares one
    /// of them: its keys, and the Latin parts of a title in two scripts.
    pub(crate) fn lookups(&self) -> impl Iterator<Item = &String> {
        let latin = self.scripts.iter().flat_map(|scripts| &scripts.latin);
        self.keys.iter().chain(latin)
    }

    /// Whether two titles name the same recording. A title written in two
    /// scripts ("群青 - Gunjō") has a key for each side and matches a title in
    /// either one. Two such titles have to agree on both sides, since one side
    /// alone may be the artist's name or a word many songs share.
    pub(crate) fn same_as(&self, other: &Self) -> bool {
        if let (Some(a), Some(b)) = (&self.scripts, &other.scripts) {
            return a.agree(b);
        }
        !self.keys.is_disjoint(&other.keys)
    }
}

/// The primary normalised key for `title`, useful for tests and quick checks.
#[cfg(test)]
fn title_key(title: &str, artist: &str) -> String {
    title_keys(title, artist)
        .into_iter()
        .next()
        .unwrap_or_else(|| plain(title))
}

#[cfg(test)]
fn title_keys(title: &str, artist: &str) -> BTreeSet<String> {
    analyse(title, artist).0
}

fn analyse(title: &str, artist: &str) -> (BTreeSet<String>, Option<Scripts>) {
    let whole = plain(title);
    let artist = plain(artist);
    let mut rest = without_leading_labels(&whole).to_string();
    let mut trailing_credit = false;

    // 1. Drop a leading credit segment that names the artist among others
    // ("benny blanco, Marshmello & Vance Joy - You") and a trailing "/ Artist".
    if !artist.is_empty() {
        let segs = top_split(&rest, " - ");
        if segs.len() > 1 && segs[0] != artist && is_credit_list(&segs[0], &artist) {
            let title = segs[1..].join(" - ");
            if !names_no_song(&title) {
                rest = title;
            }
        }
        let trailing = format!(" / {artist}");
        if let Some(stripped) = rest.strip_suffix(&trailing) {
            rest = stripped.to_string();
            trailing_credit = true;
        }
    }

    // Double single-quotes read as inches: "7'' Mix" -> "7\" Mix".
    rest = rest.replace("''", "\"");

    // 2. Quoted title after the artist followed only by label words:
    // "YOASOBI「ラブレター」Official Music Video", "BTS 'MIC Drop' Official MV".
    if !artist.is_empty() {
        if let Some(inner) = extract_quoted_title(&rest, &artist) {
            rest = inner;
        }
    }
    if rest.starts_with('"') {
        rest = rest
            .trim_matches('"')
            .replace("\" - ", " - ")
            .replace('"', "");
    }

    // 3. Leading "Artist - ", "Artist-Title", or "Artist: ". What follows the
    // artist's name is not the title when it only says which version this is:
    // "Black Sabbath - Live" is the song "Black Sabbath".
    if !artist.is_empty() {
        if let Some(after) = rest.strip_prefix(artist.as_str()) {
            let seps: &[&str] = if allows_tight_prefix(&artist) {
                &[" - ", ": ", "-"]
            } else {
                &[" - ", ": "]
            };
            if let Some(name) = seps.iter().find_map(|sep| after.strip_prefix(sep)) {
                let trimmed = name.trim();
                let labels_only = is_label(trimmed) && trimmed.contains(' ');
                if !trimmed.is_empty() && !is_version_text(trimmed) && !labels_only {
                    rest = trimmed.to_string();
                }
            }
        }
    }

    // 4. Strip label and guest brackets; compare kept brackets as sorted words.
    let mut kept = String::new();
    let mut slice = rest.as_str();
    while let Some(open) = slice.find(['(', '[']) {
        let Some(length) = group_length(&slice[open..]) else {
            break;
        };
        kept.push_str(&without_guests(&slice[..open]));
        let group = &slice[open..open + length];
        let inside = group[1..group.len() - 1].trim();
        if !is_label(inside) && !is_guests(inside) {
            kept.push(' ');
            kept.push_str(&norm_group(inside));
        }
        kept.push(' ');
        slice = &slice[open + length..];
    }
    kept.push_str(&without_guests(slice));

    let mut base = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    // Drop trailing unbracketed upload labels such as " - Lyric Video" or
    // " | Official Music Video" while keeping real suffixes ("- Live", "- Instrumental").
    base.truncate(without_trailing_labels(&base).len());
    let base = if base.is_empty() { whole } else { base };
    let base = without_repeats(&base);

    let (keys, scripts) = script_keys(&base, &artist, trailing_credit);

    // 7. Fold accents, "&" <-> "and", "ver." -> "version", "-japanese ver.-",
    // and ignore punctuation outside brackets.
    (keys.iter().map(|k| fold_and_words(k)).collect(), scripts)
}

/// The keys of a title written in a native and a Latin script, or `base` alone
/// when it is in one. Never splits when either side says which version this is:
/// "봄날 - Live" is not "봄날", and "X - 日本語版" is not every Japanese version.
fn script_keys(
    base: &str,
    artist: &str,
    trailing_credit: bool,
) -> (BTreeSet<String>, Option<Scripts>) {
    let alone = || (BTreeSet::from([base.to_string()]), None);

    // 5. "群青 - Gunjō": one key per script, keeping any brackets from the
    // dropped side so "(Live ...)" never vanishes.
    let segs: Vec<String> = top_split(base, " - ")
        .into_iter()
        .map(|s| s.trim().to_string())
        .collect();
    if segs.len() > 1 {
        let is_native = |seg: &String| {
            let bare = strip_parens(seg);
            has_letters(&bare) && !is_latin(&bare)
        };
        let native_first = is_native(&segs[0]);
        let (mut native, latin): (Vec<String>, Vec<String>) = segs.into_iter().partition(is_native);
        if native.is_empty() || latin.is_empty() {
            return alone();
        }
        let latin_text = strip_parens(&latin.join(" "));
        if has_native_marker(&strip_parens(&native.join(" "))) || names_no_song(&latin_text) {
            return alone();
        }
        // "米津玄師 - 海の幽霊 Kenshi Yonezu - Spirits of the Sea": two credited
        // titles run together, with the artist's name left in the middle.
        let mut names_artist = trailing_credit;
        let credit = format!(" {artist}");
        if !artist.is_empty() {
            for seg in &mut native {
                if let Some(title) = seg.strip_suffix(&credit) {
                    *seg = title.trim().to_string();
                    names_artist = true;
                }
            }
        }
        // "米津玄師 - Lemon / Kenshi Yonezu" opens with the artist's own name, so
        // the native side alone would be every song of theirs.
        let native_is_credit =
            native_first && (names_artist || contains_whole_phrase(artist, &native[0]));
        let mut keys = BTreeSet::from([combine_with_dropped_groups(&latin, &native)]);
        if !native_is_credit {
            // Version words written on the Latin side belong to both.
            let mut key = combine_with_dropped_groups(&native, &latin);
            for word in version_words(&latin_text) {
                key.push(' ');
                key.push_str(word);
            }
            keys.insert(key);
        }
        let scripts = Scripts::new(
            native.iter().map(String::as_str),
            latin.iter().map(String::as_str),
            base,
            &latin_text,
        );
        return (keys, Some(scripts));
    }

    // 6. Native-script title word(s) leading into a Latin title
    // ("거미줄 VENOM" -> "venom"). Keeps all bracketed groups (including
    // non-Latin ones like "(라이브)") and refuses trailing native suffixes
    // (like "Magic 日本語版").
    let flat = strip_parens(base);
    let tokens: Vec<&str> = flat.split_whitespace().collect();
    let native_words = tokens
        .iter()
        .take_while(|tok| has_letters(tok) && !is_latin(tok))
        .count();
    let (native, latin) = tokens.split_at(native_words);
    let (native, latin) = (native.join(" "), latin.join(" "));
    if native.is_empty()
        || !has_letters(&latin)
        || !is_latin(&latin)
        || has_native_marker(&native)
        || names_no_song(&latin)
    {
        return alone();
    }
    let mut key = latin.clone();
    for group in extract_paren_groups(base) {
        key.push(' ');
        key.push_str(&group);
    }
    let scripts = Scripts::new([native.as_str()], [latin.as_str()], base, &latin);
    (BTreeSet::from([base.to_string(), key]), Some(scripts))
}

/// Cuts the segments off the end that hold nothing but labels. `base` has single
/// spaces. Reads it once from the back, however many of them there are.
fn without_trailing_labels(base: &str) -> &str {
    let mut kept = base.len();
    let mut start = base.len();
    let mut any_label = false;
    for word in base.rsplit(' ') {
        start -= word.len();
        if matches!(word, "-" | "|") && any_label && start > 0 {
            kept = start - 1;
            any_label = false;
        } else if LABEL_WORDS.contains(&word) {
            any_label = true;
        } else {
            break;
        }
        start = start.saturating_sub(1);
    }
    &base[..kept]
}

/// Drops a segment that says the title again: "Watch me! - Watch me! (English
/// Version)" is one title, with the brackets of both.
fn without_repeats(base: &str) -> String {
    let mut kept: Vec<String> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for seg in top_split(base, " - ") {
        let bare = strip_parens(&seg).trim().to_string();
        match seen.get(&bare) {
            Some(&first) if !bare.is_empty() => {
                let first = &mut kept[first];
                for group in extract_paren_groups(&seg) {
                    if !first.contains(&group) {
                        first.push(' ');
                        first.push_str(&group);
                    }
                }
            }
            _ => {
                seen.insert(bare, kept.len());
                kept.push(seg);
            }
        }
    }
    kept.join(" - ")
}

/// Lower case and composed, with plain quotes, dashes, brackets and single spaces.
fn plain(text: &str) -> String {
    let text: String = text
        .to_lowercase()
        .nfc()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' => '\'',
            '\u{201c}' | '\u{201d}' => '"',
            '\u{2013}' | '\u{2014}' => '-',
            '【' => '[',
            '】' => ']',
            c => c,
        })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn top_split(text: &str, sep: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut depth: usize = 0;
    let mut i = 0;
    let bytes = text.as_bytes();
    while i < bytes.len() {
        let rest = &text[i..];
        if depth == 0 && rest.starts_with(sep) {
            out.push(std::mem::take(&mut cur));
            i += sep.len();
            continue;
        }
        let c = rest.chars().next().unwrap();
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
        cur.push(c);
        i += c.len_utf8();
    }
    out.push(cur);
    out
}

/// Combining marks belong to the word they sit on: "ไม่" and "ไม้" only differ
/// by one. The ones that style an emoji are punctuation like the emoji itself.
fn is_word_char(c: char) -> bool {
    let styles_emoji = matches!(c, '\u{FE00}'..='\u{FE0F}' | '\u{20D0}'..='\u{20FF}');
    c.is_alphanumeric() || c == '_' || (is_combining_mark(c) && !styles_emoji)
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !is_word_char(c))
        .filter(|w| !w.is_empty())
}

/// Whether `text` only says which version a song is: "Live", "2011 Remaster",
/// "Radio Edit", "Live at Wembley", or a bare year.
fn is_version_text(text: &str) -> bool {
    let mut any = false;
    let mut named = false;
    let mut last_live = false;
    for word in words(text) {
        any = true;
        if last_live && matches!(word, "at" | "from" | "in" | "on") {
            return true;
        }
        last_live = word == "live";
        if VERSION_WORDS.contains(&word) {
            named = true;
        } else if word.chars().all(|c| c.is_ascii_digit()) {
        } else if !VERSION_FILLERS.contains(&word) && !LABEL_WORDS.contains(&word) {
            return false;
        }
    }
    any && (named || words(text).all(|w| w.chars().all(|c| c.is_ascii_digit())))
}

/// Whether nothing in `text` could be a song's name on its own.
pub(crate) fn names_no_song(text: &str) -> bool {
    words(text).next().is_none() || is_version_text(text) || is_label(text)
}

fn version_words(text: &str) -> impl Iterator<Item = &str> {
    words(text).filter(|word| VERSION_WORDS.contains(word))
}

fn has_native_marker(text: &str) -> bool {
    NATIVE_VERSION_MARKERS.iter().any(|m| text.contains(m))
}

/// Whether "Artist-Title" may be read with no spaces around the hyphen. A
/// short name is too likely to be part of the title: "X-Ray" by X.
pub(crate) fn allows_tight_prefix(artist: &str) -> bool {
    artist.contains(' ') || artist.chars().count() >= 4
}

/// Whether `segment` is a list of names with `artist` among them, such as
/// "benny blanco, Marshmello & Vance Joy" or "BTS (방탄소년단)". The name has to
/// be a whole entry: "Killer Queen" does not credit Queen.
fn is_credit_list(segment: &str, artist: &str) -> bool {
    let joins = |word: &str| matches!(word, "x" | "×" | "and") || FEATURING.contains(&word);
    let mut start = 0;
    while let Some(pos) = segment[start..].find(artist) {
        let at = start + pos;
        let end = at + artist.len();
        let (before, after) = (&segment[..at], &segment[end..]);
        let opens = before.trim().is_empty()
            || before.trim_end().ends_with([',', '&'])
            || (before.ends_with(' ') && before.split_whitespace().next_back().is_some_and(joins));
        let closes = |after: &str| {
            after.trim().is_empty()
                || after.trim_start().starts_with([',', '&'])
                || (after.starts_with(' ') && after.split_whitespace().next().is_some_and(joins))
        };
        if opens && (closes(after) || after_alias(after).is_some_and(closes)) {
            return true;
        }
        start = at + artist.chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// What follows the artist's name in its other script: "(방탄소년단)".
fn after_alias(after: &str) -> Option<&str> {
    let group = after.trim_start();
    if !group.starts_with('(') {
        return None;
    }
    let length = group_length(group)?;
    let alias = &group[..length];
    (!is_latin(alias) && !has_native_marker(alias)).then(|| &group[length..])
}

/// Cuts label brackets off the front: "【MV】群青", "[MV] IU - Palette".
fn without_leading_labels(text: &str) -> &str {
    let mut rest = text;
    while rest.starts_with(['(', '[']) {
        let Some(length) = group_length(rest) else {
            break;
        };
        let after = rest[length..].trim_start();
        if after.is_empty() || !is_label(rest[1..length - 1].trim()) {
            break;
        }
        rest = after;
    }
    rest
}

fn contains_whole_phrase(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let end = abs + needle.len();
        let before_ok = haystack[..abs]
            .chars()
            .next_back()
            .is_none_or(|c| !is_word_char(c));
        let after_ok = haystack[end..]
            .chars()
            .next()
            .is_none_or(|c| !is_word_char(c));
        if before_ok && after_ok {
            return true;
        }
        start = abs + needle.chars().next().map_or(1, char::len_utf8);
    }
    false
}

fn extract_quoted_title(rest: &str, artist: &str) -> Option<String> {
    let (before, inner, after) = split_quoted(rest, '「', '」')
        .or_else(|| split_quoted(rest, '『', '』'))
        .or_else(|| split_single_quoted(rest))?;
    if !before.trim().starts_with(artist) {
        return None;
    }
    let head_after = after.split(" - ").next().unwrap_or("");
    let ok = head_after
        .split(|c: char| !is_word_char(c) && c != '/')
        .filter(|w| !w.is_empty())
        .all(|w| LABEL_WORDS.contains(&w));
    if !ok {
        return None;
    }
    let mut out = inner.to_string();
    if let Some((_, tail)) = after.split_once(" - ") {
        out.push_str(" - ");
        out.push_str(tail);
    }
    Some(out)
}

fn split_quoted(s: &str, open: char, close: char) -> Option<(&str, &str, &str)> {
    let o = s.find(open)?;
    let after_open = &s[o + open.len_utf8()..];
    let c = after_open.find(close)?;
    if c == 0 {
        return None;
    }
    Some((
        &s[..o],
        &after_open[..c],
        &after_open[c + close.len_utf8()..],
    ))
}

fn split_single_quoted(s: &str) -> Option<(&str, &str, &str)> {
    let o = s.find(" '")?;
    let after_open = &s[o + 2..];
    let c = after_open.find('\'')?;
    if c == 0 {
        return None;
    }
    Some((&s[..o], &after_open[..c], &after_open[c + 1..]))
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

fn norm_group(inside: &str) -> String {
    let mut sorted: Vec<&str> = words(inside).collect();
    sorted.sort_unstable();
    format!("({})", sorted.join(" "))
}

fn is_label(inside: &str) -> bool {
    let mut any = false;
    for word in inside.split_whitespace() {
        any = true;
        if !LABEL_WORDS.contains(&word) {
            return false;
        }
    }
    any
}

fn is_guests(inside: &str) -> bool {
    inside
        .split_whitespace()
        .next()
        .is_some_and(|word| FEATURING.contains(&word))
}

/// Cuts guests credited without brackets: "Starboy ft. Daft Punk". The names end
/// at the next " - " or " | ", so "Song ft. Guest - Live" is still live.
fn without_guests(text: &str) -> String {
    let credit = |rest: &str| {
        rest.match_indices(' ').map(|(at, _)| at).find(|at| {
            let word = rest[at + 1..].split(' ').next();
            word.is_some_and(|word| {
                FEATURING.contains(&word) && rest[at + 1 + word.len()..].starts_with(' ')
            })
        })
    };
    let next_part = |rest: &str| {
        rest.match_indices(' ')
            .map(|(at, _)| at)
            .find(|&at| rest[at..].starts_with(" - ") || rest[at..].starts_with(" | "))
    };
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = credit(rest) {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        rest = next_part(after).map_or("", |end| &after[end..]);
    }
    out.push_str(rest);
    out
}

/// Whether a raw title has a bracket that says more than an upload label or a
/// guest credit does.
pub(crate) fn has_kept_brackets(title: &str) -> bool {
    let title = plain(title);
    let mut slice = title.as_str();
    while let Some(open) = slice.find(['(', '[']) {
        let Some(length) = group_length(&slice[open..]) else {
            break;
        };
        let inside = slice[open + 1..open + length - 1].trim();
        if !inside.is_empty() && !is_label(inside) && !is_guests(inside) {
            return true;
        }
        slice = &slice[open + length..];
    }
    false
}

fn has_letters(s: &str) -> bool {
    s.chars().any(char::is_alphabetic)
}

fn is_latin_letter(c: char) -> bool {
    if !c.is_alphabetic() {
        return false;
    }
    let u = c as u32;
    u <= 0x024F || (0x1E00..=0x1EFF).contains(&u)
}

pub(crate) fn is_latin(s: &str) -> bool {
    s.chars().all(|c| !c.is_alphabetic() || is_latin_letter(c))
}

/// Strips combining marks only after Latin base letters and recomposes to NFC,
/// so Latin accents fold ("Été" -> "ete", "Gunjō" -> "gunjo") while non-Latin
/// scripts keep their phonemic marks ("バス" != "ハス", "दिल" != "दल").
fn fold_latin_accents(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_latin = false;
    for c in input.nfkc() {
        if is_combining_mark(c) {
            if !prev_latin {
                out.push(c);
            }
            continue;
        }
        let mut nfd = c.nfd();
        if let Some(first) = nfd.next() {
            if is_latin_letter(first) {
                out.push(first);
                for rest in nfd {
                    if !is_combining_mark(rest) {
                        out.push(rest);
                    }
                }
                prev_latin = true;
            } else {
                out.push(c);
                prev_latin = false;
            }
        }
    }
    out.nfc().collect()
}

fn strip_parens(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth: usize = 0;
    for c in s.chars() {
        match c {
            '(' => depth += 1,
            ')' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    out.push(' ');
                }
            }
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

fn extract_paren_groups(s: &str) -> Vec<String> {
    let mut groups = Vec::new();
    let mut slice = s;
    while let Some(o) = slice.find('(') {
        let Some(len) = group_length(&slice[o..]) else {
            break;
        };
        groups.push(slice[o..o + len].to_string());
        slice = &slice[o + len..];
    }
    groups
}

fn combine_with_dropped_groups(keep: &[String], drop: &[String]) -> String {
    let joined_keep = keep.join(" ");
    let mut parts: Vec<String> = keep.to_vec();
    for seg in drop {
        for g in extract_paren_groups(seg) {
            if !joined_keep.contains(&g) {
                parts.push(g);
            }
        }
    }
    parts
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// A name as its bare words: no case, accents or punctuation, and "&" as "and".
pub(crate) fn fold_name(name: &str) -> String {
    fold_and_words(&plain(name))
}

/// Folds accents and spellings of already `plain` text, and keeps only words.
pub(crate) fn fold_and_words(input: &str) -> String {
    // Strip combining marks only on Latin letters, keeping non-Latin marks intact.
    let mut s = fold_latin_accents(input);

    // "-japanese ver.-" at the end reads as "(japanese ver.)".
    if s.ends_with('-') {
        if let Some(pos) = s[..s.len() - 1].rfind(" -") {
            let inner = &s[pos + 2..s.len() - 1];
            if !inner.is_empty() && !inner.contains('-') {
                s = format!("{} ({inner})", &s[..pos]);
            }
        }
    }

    // Replace punctuation (including brackets now that groups are normalised)
    // with spaces, folding "&" <-> "and" and "ver" -> "version".
    let mut tokens = Vec::new();
    for raw in s.split(|c: char| !is_word_char(c) && c != '&') {
        if raw.is_empty() {
            continue;
        }
        match raw {
            "&" => tokens.push("and"),
            "ver" => tokens.push("version"),
            other => tokens.push(other),
        }
    }
    let out = tokens.join(" ");
    if out.is_empty() {
        s
    } else {
        out
    }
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
            // New rule changes from PLAN.md:
            ("Song (2022 - Remaster)", "Song (2022 Remaster)", "Band"),
            (
                "Song (1992/Live at Reading)",
                "Song (Live at Reading 1992)",
                "Band",
            ),
            (
                "Blue Monday (7'' Mix)",
                "Blue Monday (7\" Mix)",
                "New Order",
            ),
            ("群青 - Gunjō", "群青", "YOASOBI"),
            ("感電 - Kanden", "Kanden", "Kenshi Yonezu"),
            ("거미줄 VENOM", "VENOM", "Stray Kids"),
            (
                "YOASOBI「ラブレター」Official Music Video",
                "ラブレター",
                "YOASOBI",
            ),
            ("BTS 'MIC Drop' Official MV", "MIC Drop", "BTS"),
            (
                "benny blanco, Marshmello & Vance Joy - You",
                "You",
                "benny blanco",
            ),
            (
                "米津玄師 - Flamingo / Kenshi Yonezu",
                "Flamingo",
                "Kenshi Yonezu",
            ),
            ("You and Me", "You & Me", "Artist"),
            (
                "Song (Japanese ver.)",
                "Song -Japanese ver.-",
                "LE SSERAFIM",
            ),
            ("Phantom Pt II", "Phantom Pt. II", "Justice"),
            ("Été", "Ete", "Artist"),
        ] {
            assert!(
                same_title(video, song, artist),
                "expected match: {video:?} vs {song:?}"
            );
        }
    }

    #[test]
    fn other_recordings_keep_their_own() {
        for (other, base, artist) in [
            ("Santé (Live)", "Santé", "Stromae"),
            ("Santé ft. Someone (Live)", "Santé", "Stromae"),
            ("Santé (Remix)", "Santé", "Stromae"),
            ("Santé (Live Video)", "Santé", "Stromae"),
            ("Santé (2022 Remaster)", "Santé", "Stromae"),
            ("Santé - Acoustic", "Santé", "Stromae"),
            // Dropped script keeps its brackets so live never merges with studio.
            ("逆光 - Backlight (Live At Arena)", "逆光", "Ado"),
            // Non-Latin bracketed tags and trailing version/language markers stay apart.
            ("거미줄 VENOM (라이브)", "VENOM", "Stray Kids"),
            ("Magic 日本語版", "Magic", "Artist"),
            // Non-Latin combining marks (Japanese dakuten, Devanagari matras) stay distinct.
            ("バス", "ハス", "Artist"),
            ("दिल", "दल", "Artist"),
        ] {
            assert!(
                !same_title(other, base, artist),
                "expected apart: {other:?} vs {base:?}"
            );
        }
    }

    #[test]
    fn a_title_is_never_emptied() {
        assert_eq!(title_key("(Video)", "Band"), "video");
        assert_eq!(title_key("Broken (Video", "Band"), "broken video");
        assert_eq!(title_key("Band", "Band"), "band");
        assert_eq!(title_key("Video Games", "Lana Del Rey"), "video games");
    }

    fn assert_same(cases: &[(&str, &str, &str)]) {
        for (a, b, artist) in cases {
            assert!(same_title(a, b, artist), "expected match: {a:?} vs {b:?}");
            assert!(same_title(b, a, artist), "expected match: {b:?} vs {a:?}");
        }
    }

    fn assert_apart(cases: &[(&str, &str, &str)]) {
        for (a, b, artist) in cases {
            assert!(!same_title(a, b, artist), "expected apart: {a:?} vs {b:?}");
            assert!(!same_title(b, a, artist), "expected apart: {b:?} vs {a:?}");
        }
    }

    #[test]
    fn a_leading_credit_has_to_list_the_artist() {
        assert_apart(&[
            (
                "Killer Queen - Remastered 2011",
                "The March of the Black Queen - Remastered 2011",
                "Queen",
            ),
            ("Killer Queen - Live", "White Queen - Live", "Queen"),
            // Listed, but what is left only says which version it is.
            ("Bowie & Queen - Live", "Someone & Queen - Live", "Queen"),
            (
                "Under Pressure feat. Queen - Live at Wembley",
                "Innuendo feat. Queen - Live at Wembley",
                "Queen",
            ),
        ]);
        assert_same(&[
            (
                "Queen & David Bowie - Under Pressure",
                "Under Pressure",
                "Queen",
            ),
            (
                "David Bowie x Queen - Under Pressure",
                "Under Pressure",
                "Queen",
            ),
            (
                "David Bowie feat. Queen - Under Pressure",
                "Under Pressure",
                "Queen",
            ),
            (
                "David Bowie and Queen - Under Pressure",
                "Under Pressure",
                "Queen",
            ),
            ("BTS (방탄소년단) - Dynamite", "Dynamite", "BTS"),
        ]);
    }

    #[test]
    fn the_artists_name_before_a_version_is_the_title() {
        assert_apart(&[
            ("Black Sabbath - Live", "Paranoid - Live", "Black Sabbath"),
            ("Black Sabbath - Live", "Black Sabbath", "Black Sabbath"),
        ]);
        assert_eq!(
            title_key("Black Sabbath - Official Video", "Black Sabbath"),
            "black sabbath"
        );
        // One label word can be a song: "Madonna - Music".
        assert_same(&[("Madonna - Music", "Music", "Madonna")]);
    }

    #[test]
    fn a_native_artist_name_is_not_a_title() {
        assert_apart(&[
            (
                "米津玄師 - Lemon / Kenshi Yonezu",
                "米津玄師 - Flamingo / Kenshi Yonezu",
                "Kenshi Yonezu",
            ),
            ("米津玄師 - Lemon", "米津玄師 - Flamingo", "Kenshi Yonezu"),
            (
                "逆光 - Uta from ONE PIECE / Ado",
                "新時代 - Uta from ONE PIECE / Ado",
                "Ado",
            ),
            // A shared Latin word behind different native titles.
            ("봄 Day", "밤 Day", "Artist"),
        ]);
        assert_same(&[
            ("米津玄師 - Lemon / Kenshi Yonezu", "Lemon", "Kenshi Yonezu"),
            (
                "米津玄師 - Lemon / Kenshi Yonezu",
                "米津玄師 - Lemon",
                "Kenshi Yonezu",
            ),
            (
                "米津玄師 - 海の幽霊 Kenshi Yonezu - Spirits of the Sea",
                "海の幽霊 - Spirits of the Sea",
                "Kenshi Yonezu",
            ),
            (
                "毎日 - Every Day",
                "毎日 - Every Day - Mainichi - Every Day",
                "Kenshi Yonezu",
            ),
        ]);
    }

    #[test]
    fn a_version_word_is_never_a_whole_key() {
        assert_apart(&[
            ("X - 日本語版", "Y - 日本語版", "Artist"),
            ("Magic - 日本語版", "Magic", "Artist"),
            ("봄날 - Live", "봄날", "BTS"),
            ("봄날 Live", "이별 Live", "BTS"),
            ("봄날 Live", "봄날", "BTS"),
            ("춤 Remix", "봄 Remix", "Artist"),
            ("群青 - Live", "群青", "YOASOBI"),
            ("群青 - Live", "夜に駆ける - Live", "YOASOBI"),
            (
                "群青 - Live at Budokan",
                "夜に駆ける - Live at Budokan",
                "YOASOBI",
            ),
            ("群青 Remix", "怪物 Remix", "YOASOBI"),
            ("群青 MV", "怪物 MV", "YOASOBI"),
            ("群青 - 2022", "怪物 - 2022", "YOASOBI"),
            ("群青 - Radio Edit", "怪物 - Radio Edit", "YOASOBI"),
            // The version stays with the native side when the Latin one has it.
            ("群青 - Gunjō - Live", "群青", "YOASOBI"),
            ("群青 - Gunjō Live", "群青", "YOASOBI"),
        ]);
        assert_same(&[
            ("群青 - Gunjō Live", "群青 - Live", "YOASOBI"),
            // "Radio" alone is a title.
            ("라디오 - Radio", "Radio", "Artist"),
        ]);
        for title in ["봄날 - Live", "봄날 Live", "群青 MV", "X - 日本語版"] {
            for key in title_keys(title, "Artist") {
                assert!(!names_no_song(&key), "{title:?} gave {key:?}");
            }
        }
    }

    #[test]
    fn guests_end_at_the_next_dash() {
        assert_apart(&[
            ("Song ft. Guest - Live", "Song", "Band"),
            ("Song ft. Guest | Live at Wembley", "Song", "Band"),
        ]);
        assert_same(&[
            ("Song ft. Guest - Live", "Song - Live", "Band"),
            ("Song ft. Guest - Official Video", "Song", "Band"),
            ("Song feat. Guest ft. Other", "Song", "Band"),
        ]);
    }

    #[test]
    fn trailing_labels_come_off_whatever_divides_them() {
        for (title, left) in [
            ("tune - hd - hd", "tune"),
            ("tune | hd - official video | 4k", "tune"),
            ("tune - live - hd", "tune - live"),
            ("tune - hd - live", "tune - hd - live"),
            ("tune - - hd", "tune -"),
            ("tune | - hd", "tune |"),
            ("- hd", "- hd"),
            ("official video", "official video"),
            ("tune hd", "tune hd"),
            ("", ""),
        ] {
            assert_eq!(without_trailing_labels(title), left, "{title}");
        }
    }

    #[test]
    fn a_very_long_title_takes_no_time() {
        let started = std::time::Instant::now();
        let long = |part: &str| format!("x{}", part.repeat(50_000));
        for (title, same) in [
            (long(" - hd"), "x"),
            (long(" | hd"), "x"),
            (long(" ft. y - hd"), "x"),
            (long(" - x"), "x"),
        ] {
            assert!(same_title(&title, same, "Band"), "{}", &title[..12]);
        }
        let distinct: String = (0..50_000).map(|n| format!("a{n} - ")).collect();
        assert!(!same_title(&distinct, "x", "Band"));
        // Well under a second each. Before, minutes.
        assert!(started.elapsed() < std::time::Duration::from_secs(20));
    }

    #[test]
    fn clips_between_characters() {
        assert_eq!(clip("Tune"), "Tune");
        assert_eq!(clip(&"\u{e9}".repeat(512)).len(), 1024);
        assert_eq!(clip(&"\u{e9}".repeat(513)).len(), 1024);
    }

    #[test]
    fn unicode_and_prefix_edges() {
        assert_same(&[
            // A decomposed accent in a label.
            ("Tune (Vide\u{301}o)", "Tune", "Band"),
            ("【MV】群青", "群青", "YOASOBI"),
            ("【MV】YOASOBI - 群青", "群青", "YOASOBI"),
            ("Love \u{2764}\u{FE0F}", "Love \u{2764}", "Band"),
            (
                "SAINT SLUMBER-it's okay to be afraid",
                "it's okay to be afraid",
                "Saint Slumber",
            ),
            ("X - Ray", "Ray", "X"),
        ]);
        assert_apart(&[
            ("ไม่", "ไม้", "Artist"),
            ("X-Ray", "Ray", "X"),
            ("【LIVE】群青", "群青", "YOASOBI"),
        ]);
    }

    /// The labelled pairs behind the rules (`scripts/title-matching`): a change
    /// may find more of them, never fewer, and may not link more wrong ones.
    #[test]
    fn the_labelled_pairs_score_no_worse() {
        let tsv = include_str!("../../../../../scripts/title-matching/pairs.tsv");
        for (set, least_found, most_wrong) in [("dev", 309, 1), ("test", 179, 0)] {
            let (mut found, mut wrong) = (0, 0);
            for line in tsv.lines().skip(1) {
                let columns: Vec<&str> = line.split('\t').collect();
                let [of, artist, video, _, song, _, _, label] = columns[..] else {
                    panic!("unexpected row: {line}");
                };
                if of != set || !same_title(video, song, artist) {
                    continue;
                }
                match label {
                    "1" => found += 1,
                    "0" => wrong += 1,
                    _ => {}
                }
            }
            assert!(found >= least_found, "{set}: found {found}");
            assert!(wrong <= most_wrong, "{set}: linked {wrong} wrong pairs");
        }
    }
}
