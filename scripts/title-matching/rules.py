"""The candidate rule changes on top of title_key, each behind a flag so
score_rules.py can score them one at a time. key() returns a set: a title
written in two scripts has a key for each, and two titles match when their
sets meet."""
import re, unicodedata
from titlekey import plain, group_length, is_label, is_guests, without_guests, LABEL_WORDS
def is_latin(s):
    return all(unicodedata.name(c, "").startswith(("LATIN", "DIGIT", "SPACE", "APOSTROPHE", "QUOTATION", "FULL STOP", "COMMA", "HYPHEN", "EXCLAMATION", "QUESTION", "AMPERSAND", "COLON", "SOLIDUS", "LEFT", "RIGHT", "NUMBER", "PLUS", "DOLLAR", "ASTERISK", "COMBINING", "PERCENT", "SEMICOLON")) or not c.isalpha() for c in s)
def has_letters(s): return any(c.isalpha() for c in s)
def top_split(t, sep=" - "):
    """Splits on sep outside brackets."""
    out, d, cur, i = [], 0, "", 0
    while i < len(t):
        c = t[i]
        if c in "([": d += 1
        elif c in ")]": d = max(0, d - 1)
        if d == 0 and t.startswith(sep, i):
            out.append(cur); cur = ""; i += len(sep); continue
        cur += c; i += 1
    out.append(cur); return out
def norm_group(inside):
    """A bracket's words without punctuation or order: "(2022 - Remaster)",
    "(Live at Reading 1992)" and "(1992/Live at Reading)" agree."""
    words = re.findall(r"\w+", inside)
    return "(" + " ".join(sorted(words)) + ")"
def key(title, artist, punct=True, translit=True, quoted=True, words=True, credit=True, fold=True, runs=True):
    whole = plain(title); a = plain(artist); rest = whole
    if credit and a:
        # "benny blanco, marshmello & vance joy - you", "米津玄師 - flamingo / kenshi yonezu"
        segs = top_split(rest)
        if len(segs) > 1 and re.search(r"(^|\W)" + re.escape(a) + r"(\W|$)", segs[0]) and segs[0] != a:
            rest = " - ".join(segs[1:])
        rest = re.sub(r"\s+/\s+" + re.escape(a) + r"$", "", rest)
    rest = rest.replace("''", '"')
    if quoted:
        # YOASOBI「ラブレター」Official Music Video, BTS (방탄소년단) 'MIC Drop' Official MV
        m = re.match(r"^(.*?)[「『](.+?)[」』](.*)$", rest) or re.match(r"^(.*?)\s'(.+?)'(.*)$", rest)
        if m:
            before, inner, after = m.groups()
            after_words = re.sub(r"[^\w/]+", " ", after.split(" - ")[0]).split()
            if a and before.strip().startswith(a) and all(w in LABEL_WORDS for w in after_words):
                rest = inner + ((" - " + " - ".join(after.split(" - ")[1:])) if " - " in after else "")
        rest = rest.strip().strip("“”\"").replace("” - ", " - ").replace("“", "").replace("”", "") if rest.startswith("“") else rest
    if a and rest.startswith(a):
        after = rest[len(a):]
        for sep in (" - ", ": "):
            if after.startswith(sep): rest = after[len(sep):]; break
    kept = ""
    while True:
        opens = [i for i in (rest.find("("), rest.find("[")) if i >= 0]
        if not opens: break
        o = min(opens); n = group_length(rest[o:])
        if n is None: break
        kept += without_guests(rest[:o]); g = rest[o:o+n]; inside = g[1:-1].strip()
        if not is_label(inside) and not is_guests(inside):
            kept += " " + (norm_group(inside) if punct else g)
        kept += " "; rest = rest[o+n:]
    kept += without_guests(rest)
    k = " ".join(kept.split()) or whole
    keys = {k}
    if translit:
        segs = [s.strip() for s in top_split(k)]
        if len(segs) > 1:
            native = [s for s in segs if has_letters(re.sub(r"\(.*?\)", "", s)) and not is_latin(re.sub(r"\(.*?\)", "", s))]
            latin = [s for s in segs if s not in native]
            if native and latin:
                # a dropped segment keeps its brackets: "(live ...)" must not vanish
                def with_groups(keep, drop):
                    groups = [g for s in drop for g in re.findall(r"\(.*?\)", s) if g not in " ".join(keep)]
                    return " ".join(" ".join(keep + groups).split())
                keys = {with_groups(native, latin), with_groups(latin, native)}
    if runs:
        # "거미줄 venom" and "venom": a native-script word in front of a Latin title
        more = set()
        for k in keys:
            if " - " in k: continue
            flat = re.sub(r"\(.*?\)", " ", k)
            toks = flat.split()
            nat = [t for t in toks if has_letters(t) and not is_latin(t)]
            lat = [t for t in toks if t not in nat]
            if nat and lat and has_letters(" ".join(lat)):
                groups = [g for g in re.findall(r"\(.*?\)", k) if is_latin(g)]
                more.add(" ".join(lat + groups))
        keys |= more
    if fold:
        # accents, "&" for "and", "ver." for "version", and "-japanese ver.-" as a bracket
        def f(k):
            k = "".join(c for c in unicodedata.normalize("NFKD", k) if not unicodedata.combining(c))
            k = re.sub(r"\s-(\w[^-]*)-$", r" (\1)", k)
            k = re.sub(r"\band\b", "&", k)
            k = re.sub(r"\bver\b\.?", "version", k)
            return re.sub(r"[()]", " ", k)
        keys = {f(k) for k in keys}
    if words:
        # "phantom pt ii" = "phantom pt. ii", "est-ce que tu m'aimes ?" = "est-ce que tu m'aimes?"
        keys = {" ".join(re.sub(r"[^\w()]+", " ", k).split()) or k for k in keys}
    return keys
def same(a_title, b_title, artist, **kw):
    return bool(key(a_title, artist, **kw) & key(b_title, artist, **kw))
