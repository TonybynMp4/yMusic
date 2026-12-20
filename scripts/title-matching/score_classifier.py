"""Logistic regression and gradient boosting on hand-made features, trained
on one set and judging the other set's residue."""
import re, time, unicodedata, numpy as np
from rapidfuzz import fuzz
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
from common import load, residue, at
from titlekey import title_key
from rules import key, same, is_latin
VERSION = set("live remix mix edit acoustic remaster remastered version ver instrumental extended demo sped slowed cover session sessions unplugged radio clean explicit english japanese korean spanish reprise stripped orchestral remixes club dub vip piano full".split())
def fold(s): return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))
def words(s): return set(re.findall(r"\w+", fold(s.lower())))
def feats(r):
    v, s, a = r["video"], r["song"], r["artist"]
    kv, ks = title_key(v, a), title_key(s, a)
    bv, bs = min(key(v, a), key=len), min(key(s, a), key=len)
    wv, ws = words(kv), words(ks); only = wv ^ ws; d = r["sdur"] - r["vdur"]
    nl = lambda t: not is_latin(re.sub(r"[\W\d_]", "", t))
    return [float(kv == ks), float(same(v, s, a)), fuzz.ratio(kv, ks) / 100, fuzz.token_set_ratio(kv, ks) / 100,
            fuzz.partial_ratio(bv, bs) / 100, fuzz.token_sort_ratio(bv, bs) / 100, len(wv & ws) / max(1, len(wv | ws)),
            len(only & VERSION), float("live" in only), float(bool(only & {"remix", "mix", "edit"})),
            max(-1, min(1, d / 60)), abs(d) / 60, float(d > 30), float(d < -30), float(bool(r["album"])),
            float(nl(v)), float(nl(s)), float(nl(v) != nl(s)), abs(len(kv) - len(ks)) / max(len(kv), len(ks), 1)]
rows = load()
def train_set(s):
    R = [r for r in rows if r["set"] == s and r["label"] != "E"]
    return np.array([feats(r) for r in R]), np.array([r["label"] for r in R])
for name, make in [("logistic", lambda: LogisticRegression(max_iter=2000, class_weight="balanced")),
                   ("boosting", lambda: HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_depth=3))]:
    for trn, tst in (("dev", "test"), ("test", "dev")):
        X, Y = train_set(trn); m = make().fit(X, Y)
        p = m.predict_proba(X)[:, 1]
        strict = max(p[Y == 0]) + 1e-9  # the lowest threshold with no wrong link on the training set
        R = residue(rows, tst)
        t0 = time.perf_counter(); q = m.predict_proba(np.array([feats(r) for r in R]))[:, 1]
        us = (time.perf_counter() - t0) / len(R) * 1e6
        S = list(zip(q, [r["label"] for r in R]))
        print(f"{name} trained on {trn}, judging {tst}'s {len(R)} left-apart pairs ({sum(l for _, l in S)} same): "
              f"found/wrong at strict {at(S, strict)}, 0.5 {at(S, 0.5)}, 0.9 {at(S, 0.9)}; {us:.0f} us a pair with features")
