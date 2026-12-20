"""A small instruct model (GGUF, through llama-cpp-python) as the judge.
p(yes) is read from the logits of the first answer token, so one forward pass
over the pair is the whole cost; the system prompt stays in the KV cache.
Usage: score_llm.py MODEL.gguf [THREADS] [LIMIT]"""
import math, resource, sys, time
import llama_cpp, numpy as np
from common import load, residue, at
path = sys.argv[1]; threads = int(sys.argv[2]) if len(sys.argv) > 2 else 4
limit = int(sys.argv[3]) if len(sys.argv) > 3 else None
think = "qwen3" in path.lower() and "2507" not in path  # hybrid Qwen3: skip the thinking block
llm = llama_cpp.Llama(model_path=path, n_ctx=1024, n_threads=threads, verbose=False)
SYSTEM = """You decide whether two YouTube Music entries by the same artist are the same recording, so their plays can be counted together.
Say yes when they differ only by: labels such as Official Video, Audio, Lyric Video, MV, 4K, HD; the artist's name in front; featured-artist credits; punctuation, case or accents; a title also written in another script or transliterated (群青 and 群青 - Gunjō); the name of the film or album it is from.
Say no when one is a live version, remix, acoustic, instrumental, demo, cover, sped up or slowed, a version in another language, another edit (radio edit, extended, single version), a remaster when the other is not, or another song.
The video may be longer than the song because of an intro or an ending. A song much longer than the video is usually another edit.
Answer with one word: yes or no."""
def clock(s): return f"{s // 60}:{s % 60:02d}"
def prompt(r):
    user = (f"Artist: {r['artist']}\nVideo: {r['video']} ({clock(r['vdur'])})\nSong: {r['song']} ({clock(r['sdur'])})"
            + (f", album {r['album']}" if r["album"] else "") + "\nSame recording?")
    return (f"<|im_start|>system\n{SYSTEM}<|im_end|>\n<|im_start|>user\n{user}<|im_end|>\n<|im_start|>assistant\n"
            + ("<think>\n\n</think>\n\n" if think else ""))
first = lambda w: llm.tokenize(w.encode(), add_bos=False, special=False)[0]
YES, NO = [first("yes"), first("Yes")], [first("no"), first("No")]
def p_yes(r):
    toks = llm.tokenize(prompt(r).encode(), add_bos=False, special=True)
    k = 0  # keep the cached prefix (the system prompt), evaluate the rest
    while k < min(len(toks), llm.n_tokens) - 1 and llm._input_ids[k] == toks[k]: k += 1
    llm.n_tokens = k; llm._ctx.kv_cache_seq_rm(-1, k, -1)
    llm.eval(toks[k:])
    logits = np.ctypeslib.as_array(llama_cpp.llama_get_logits_ith(llm._ctx.ctx, -1), shape=(llm.n_vocab(),))
    return 1 / (1 + math.exp(max(logits[t] for t in NO) - max(logits[t] for t in YES)))
rows = load(); sets = {s: residue(rows, s)[:limit] for s in ("dev", "test")}
p_yes(sets["dev"][0])
t0 = time.perf_counter(); out = {s: [(p_yes(r), r["label"]) for r in R] for s, R in sets.items()}
ms = (time.perf_counter() - t0) / sum(map(len, out.values())) * 1000
print(f"{path.split('/')[-1]}: {ms:.0f} ms a decision on {threads} threads, peak RSS {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024} MB")
for s, S in out.items():
    print(f"  {s}: {len(S)} pairs, {sum(l for _, l in S)} same; found/wrong at p >= 0.5 {at(S, 0.5)}, 0.8 {at(S, 0.8)}, 0.9 {at(S, 0.9)}, 0.97 {at(S, 0.97)}")
