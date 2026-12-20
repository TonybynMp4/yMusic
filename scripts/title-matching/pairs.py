"""Turns collect.py's JSON into the pairs worth labelling, as TSV rows with an
empty label: same main artist, and titles that agree under title_key or are
close once brackets and punctuation are off. The rest are different songs,
and no rule in rules.py links any of them.
Usage: pairs.py SET OUT.json >> pairs.tsv"""
import json, re, sys, unicodedata
from rapidfuzz import fuzz
from titlekey import title_key
def bare(t, artist):
    k = re.sub(r"[\(\[].*?[\)\]]", " ", title_key(t, artist))
    k = "".join(c for c in unicodedata.normalize("NFKD", k) if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^\w\s]", " ", k).split())
def pairs(videos):
    for x in videos:
        v = x["video"]; a = v["artists"][0][0]; seen = set()
        for s in x["songs"]:
            if s["title"] in seen: continue
            seen.add(s["title"])
            bv, bs = bare(v["title"], a), bare(s["title"], a)
            close = title_key(s["title"], a) == title_key(v["title"], a) or (bv and bs and fuzz.partial_ratio(bv, bs) >= 60)
            if close:
                yield [a, v["title"], str(v["duration"]), s["title"], str(s["duration"]), s["album"] or ""]
if __name__ == "__main__":
    for row in pairs(json.load(open(sys.argv[2]))):
        print("\t".join([sys.argv[1], *row, ""]))
