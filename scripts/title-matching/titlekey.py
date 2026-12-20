"""title_key from apps/desktop/src-tauri/src/history/title.rs, ported line for
line. Run it to check it against the Rust tests."""
LABEL_WORDS = {"4k","audio","clip","hd","hq","lyric","lyrics","music","mv","m/v","officiel","official","video","visualiser","visualizer","vidéo"}
FEATURING = ["feat.","feat","ft.","ft","featuring"]
def plain(t):
    t = t.lower().translate({0x2018:"'",0x2019:"'",0x201c:'"',0x201d:'"',0x2013:"-",0x2014:"-"})
    return " ".join(t.split())
def group_length(t):
    d = 0
    for i, c in enumerate(t):
        if c in "([": d += 1
        elif c in ")]": d -= 1
        if d == 0: return i + 1
    return None
def is_label(inside, words=LABEL_WORDS): return all(w in words for w in inside.split())
def is_guests(inside):
    w = inside.split(); return bool(w) and w[0] in FEATURING
def without_guests(t):
    at = [t.find(f" {w} ") for w in FEATURING]; at = [a for a in at if a >= 0]
    return t[:min(at)] if at else t
def title_key(title, artist):
    whole = plain(title); artist = plain(artist); rest = whole
    if artist and rest.startswith(artist):
        after = rest[len(artist):]
        for sep in (" - ", ": "):
            if after.startswith(sep): rest = after[len(sep):]; break
    kept = ""
    while True:
        opens = [i for i in (rest.find("("), rest.find("[")) if i >= 0]
        if not opens: break
        o = min(opens); n = group_length(rest[o:])
        if n is None: break
        kept += without_guests(rest[:o]); g = rest[o:o+n]; inside = g[1:-1].strip()
        if not is_label(inside) and not is_guests(inside): kept += " " + g
        kept += " "; rest = rest[o+n:]
    kept += without_guests(rest)
    key = " ".join(kept.split())
    return key or whole
if __name__ == "__main__":
    for v, s, a in [("Never Gonna Give You Up","Never Gonna Give You Up","Rick Astley"),("Daft Punk - Crescendolls (Official Video)","Crescendolls","Daft Punk"),("Starboy ft. Daft Punk (Official Video)","Starboy (feat. Daft Punk)","The Weeknd"),("The Way I Loved You (Taylor's Version) (Lyric Video)","The Way I Loved You (Taylor\u2019s Version)","Taylor Swift"),("Rammstein \u2013 Ohne Dich [Official 4K Video]","Ohne dich","Rammstein"),("Damascus (feat. Mos Def [Yasiin Bey])","Damascus","Gorillaz")]:
        assert title_key(v,a)==title_key(s,a),v
    for o in ["Santé (Live)","Santé ft. Someone (Live)","Santé (Remix)","Santé (Live Video)","Santé (2022 Remaster)","Santé - Acoustic"]:
        assert title_key(o,"Stromae")!=title_key("Santé","Stromae"),o
    assert title_key("(Video)","Band")=="(video)"; assert title_key("Broken (Video","Band")=="broken (video"
    assert title_key("Band","Band")=="band"; assert title_key("Video Games","Lana Del Rey")=="video games"
    print("port ok")
