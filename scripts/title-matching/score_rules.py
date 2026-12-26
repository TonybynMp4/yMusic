"""Scores the app's rule and each candidate change on pairs.tsv."""
from common import load, score
from titlekey import title_key
from rules import same
rows = load()
FLAGS = ["punct", "translit", "quoted", "words", "credit", "fold", "runs"]
def only(*on): return {f: f in on for f in FLAGS}
def short_enough(r, slack=30):
    """A song more than `slack` seconds longer than the video is another cut."""
    return r["sdur"] - r["vdur"] <= slack
current = lambda r: title_key(r["video"], r["artist"]) == title_key(r["song"], r["artist"])
new = lambda r: same(r["video"], r["song"], r["artist"])
tests = [("current rule", current),
         ("current + length 10s", lambda r: current(r) and short_enough(r, 10)),
         ("current + length 30s", lambda r: current(r) and short_enough(r))]
tests += [(f"current + {f}", lambda r, f=f: same(r["video"], r["song"], r["artist"], **only(f))) for f in FLAGS]
tests += [("all seven", new), ("all seven + length 30s", lambda r: new(r) and short_enough(r))]
print(f"{'':28s}  {'dev found/missed/wrong':24s}  test found/missed/wrong   edits linked (dev+test)")
for name, f in tests:
    out = []
    for s in ("dev", "test"):
        R = [r for r in rows if r["set"] == s]
        out.append("%3d / %3d / %d" % score(R, [f(r) for r in R]))
    e = sum(1 for r in rows if r["label"] == "E" and f(r))
    print(f"{name:28s}  {out[0]:24s}  {out[1]:24s}  {e}")
