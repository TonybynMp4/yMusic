"""Signed-out YouTube Music search: official videos per artist, then the
songs a search for each video's title returns, by the same main artist.
Usage: collect.py ARTISTS.txt OUT.json. Public catalogue data only."""
import json, sys, concurrent.futures as cf
from yt import post, find
SONGS = "EgWKAQIIAWoKEAkQBRAKEAMQBA=="
VIDEOS = "EgWKAQIQAWoKEAkQChAFEAMQBA=="
def secs(t):
    p = t.split(":")
    if not all(x.isdigit() for x in p): return None
    s = 0
    for x in p: s = s * 60 + int(x)
    return s
def rows(q, params):
    out = []
    for i in find(post("search", {"query": q, "params": params}), "musicResponsiveListItemRenderer"):
        cols = [next(find(c, "text")).get("runs", []) for c in i["flexColumns"]]
        vid = next(find(i, "videoId"), None)
        kind = next(find(i, "musicVideoType"), None)
        title = "".join(r["text"] for r in cols[0])
        artists, album, dur = [], None, None
        for r in cols[1]:
            b = r.get("navigationEndpoint", {}).get("browseEndpoint", {}).get("browseId", "")
            if b.startswith("UC"): artists.append([r["text"], b])
            elif b.startswith("MPRE"): album = r["text"]
            elif secs(r["text"]) is not None: dur = secs(r["text"])
        if vid and artists:
            out.append(dict(id=vid, kind=kind, title=title, artists=artists, album=album, duration=dur))
    return out
def one(artist):
    videos = [r for r in rows(artist, VIDEOS) if r["kind"] == "MUSIC_VIDEO_TYPE_OMV"][:8]
    res = []
    for v in videos:
        ch = v["artists"][0][1]
        songs = [s for s in rows(v["title"] + " " + v["artists"][0][0], SONGS) if s["artists"][0][1] == ch]
        res.append(dict(video=v, songs=songs))
    return res
if __name__ == "__main__":
    artists = open(sys.argv[1]).read().split("\n")
    artists = [a for a in artists if a.strip()]
    out = [x for l in cf.ThreadPoolExecutor(6).map(one, artists) for x in l]
    json.dump(out, open(sys.argv[2], "w"), ensure_ascii=False, indent=1)
    print(len(out), "videos", sum(len(x["songs"]) for x in out), "pairs")
