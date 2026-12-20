"""Loads pairs.tsv. Label 1: same recording (a video's intro or ending may make
it longer). 0: another recording (live, remix, cover, other language, other
song). E: the same song in another cut or mix, or unclear; either answer is
acceptable, so E is left out of every score."""
import csv
def load(path="pairs.tsv"):
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE))
    for r in rows:
        r["vdur"], r["sdur"] = int(r.pop("video_seconds")), int(r.pop("song_seconds"))
        r["label"] = r["label"] if r["label"] == "E" else int(r["label"])
    return rows
def score(rows, linked):
    """found, missed, wrong over the rows labelled 0 or 1."""
    found = missed = wrong = 0
    for r, y in zip(rows, linked):
        if r["label"] == "E": continue
        found += y and r["label"] == 1; wrong += y and r["label"] == 0; missed += (not y) and r["label"] == 1
    return found, missed, wrong
def residue(rows, s):
    """The pairs of set s the rules leave apart: what a judge would be asked."""
    from rules import same
    return [r for r in rows if r["set"] == s and r["label"] != "E" and not same(r["video"], r["song"], r["artist"])]
def at(scored, threshold):
    """found and wrong among (p, label) pairs at p >= threshold."""
    return (sum(1 for p, l in scored if p >= threshold and l == 1), sum(1 for p, l in scored if p >= threshold and l == 0))
