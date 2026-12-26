"""Calibrated "System One" (single-pass decision) models as the judge.
Supports four local exports on CPU:
  score_decision.py d1     DIR [THREADS]   # onnx-community/d1-omni-600M-ONNX (model_quantized.onnx)
  score_decision.py laya   DIR [THREADS]   # mizchi/laya-multilingual-onnx
  score_decision.py kev    DIR [THREADS]   # midudev/kev-0.8b-ONNX
  score_decision.py intern FILE [THREADS]  # bombdefuser-124/Intern-Decision-0.8B-GGUF
"""
import json, math, re, resource, sys, time
import numpy as np
from common import load, residue, at

kind, path = sys.argv[1], sys.argv[2]
threads = int(sys.argv[3]) if len(sys.argv) > 3 else 4

INSTR = (
    "Are the Video and Song the exact same audio recording by this artist? "
    "Ignore video labels (Official Video, MV, Lyric, Audio, 4K), featured artists, "
    "punctuation, accents, translations/transliterations, or film/album subtitles. "
    "Videos may be longer due to an intro or outro; a song much longer than the video is another edit."
)
OPT_NO = "different recording: live vs studio, remix, acoustic, instrumental, demo, cover, sped/slowed, another language, other edit, remaster mismatch, or different song"
OPT_YES = "same studio or live recording (differing only by video/MV labels, credits, script/translation, or intro length)"
_SPECIAL = re.compile(r"<\|([A-Za-z0-9_]+)\|>")

def clock(s): return f"{s // 60}:{s % 60:02d}"
def state_text(r):
    return (f"Artist: {r['artist']}\nVideo: {r['video']} ({clock(r['vdur'])})\nSong: {r['song']} ({clock(r['sdur'])})"
            + (f"\nAlbum: {r['album']}" if r["album"] else ""))
def softmax2(z):
    z = np.asarray(z, dtype=np.float64); z -= z.max(); e = np.exp(z); return float(e[1] / e.sum())

def make_scorer():
    if kind in ("d1", "laya", "kev"):
        import onnxruntime as ort
        from tokenizers import Tokenizer
        so = ort.SessionOptions(); so.intra_op_num_threads = threads; so.log_severity_level = 3

    if kind == "d1":
        cfg = json.load(open(f"{path}/config.json")); T = cfg["temperatures"]["noul:2"]
        tok = Tokenizer.from_file(f"{path}/tokenizer.json"); bos = cfg["bos_token_id"]
        D = {k: tok.token_to_id(v) for k, v in {"s": "<|reserved_7|>", "q": "<|reserved_8|>", "o": "<|reserved_9|>",
                                                "e": "<|reserved_10|>", "d": "<|reserved_11|>", "m": "<|mask|>"}.items()}
        enc = lambda s: tok.encode(_SPECIAL.sub(r"<¦\1¦>", s), add_special_tokens=False).ids
        q_ids = ([D["q"]] + enc(INSTR))[:96]; marks = []
        for opt in (f"false: no, {OPT_NO}", f"true: yes, {OPT_YES}"):
            marks.append(len(q_ids) + 1); q_ids += [D["o"], D["m"]] + enc(" " + opt)[:45] + [D["e"]]
        q_ids.append(D["d"])
        sess = ort.InferenceSession(f"{path}/onnx/model_quantized.onnx", so, providers=["CPUExecutionProvider"])
        def p_yes(r):
            s_ids = [D["s"]] + enc(state_text(r))
            ids = [bos] + s_ids + q_ids; m = [x + 1 + len(s_ids) for x in marks]
            z = sess.run(None, {"input_ids": np.array([ids], np.int64), "attention_mask": np.ones((1, len(ids)), np.int64),
                                "prefix_len": np.zeros(1, np.int64), "marker_pos": np.array([m], np.int64),
                                "marker_mask": np.ones((1, 2), np.int64), "qtype": np.array([2], np.int64)})[0][0]
            return softmax2(z / T)
        return p_yes

    if kind == "laya":
        cfg = json.load(open(f"{path}/rl_agent_config.json")); T = cfg["temperature"][2]
        tcfg = json.load(open(f"{path}/tokenizer/tokenizer_config.json"))
        tok = Tokenizer.from_file(f"{path}/tokenizer/tokenizer.json")
        cls_id, sep_id, mask_id, mt = (tok.token_to_id(tcfg["cls_token"]), tok.token_to_id(tcfg["sep_token"]),
                                       tok.token_to_id(tcfg["mask_token"]), tcfg["mask_token"])
        enc = lambda s: tok.encode(s.replace(mt, " "), add_special_tokens=False).ids
        opts = [[mask_id] + enc(" " + o)[:48] for o in (f"false: no, {OPT_NO}", f"true: yes, {OPT_YES}")]
        head = enc("noul question: " + INSTR)[: max(8, cfg["head_max_len"] - sum(map(len, opts)))]
        pref = [cls_id] + head + [sep_id]; marks = []
        for o in opts: marks.append(len(pref)); pref.extend(o)
        pref.append(sep_id); room = cfg["max_len"] - len(pref) - 1
        sess = ort.InferenceSession(f"{path}/model.onnx", so, providers=["CPUExecutionProvider"])
        def p_yes(r):
            ids = (pref + enc(state_text(r))[:room] + [sep_id])[:cfg["max_len"]]
            z = sess.run(None, {"input_ids": np.array([ids], np.int64), "attention_mask": np.ones((1, len(ids)), np.int64),
                                "marker_pos": np.array([marks], np.int64), "marker_mask": np.ones((1, 2), bool),
                                "qtype": np.array([2], np.int64)})[0][0]
            return softmax2(z / T)
        return p_yes

    if kind == "kev":
        cfg = json.load(open(f"{path}/kev.json")); T, H, DP, TK = cfg["temperature"], cfg["hidden_size"], cfg["head_dim"], cfg["tokens"]
        raw = np.fromfile(f"{path}/{cfg['head_file']}", dtype=np.float32)
        qw, qb = raw[:DP * H].reshape(DP, H), raw[DP * H:DP * H + DP]
        kw, kb = raw[DP * H + DP:2 * DP * H + DP].reshape(DP, H), raw[2 * DP * H + DP:]
        tok = Tokenizer.from_file(f"{path}/tokenizer.json")
        enc = lambda s: tok.encode(_SPECIAL.sub(r"<¦\1¦>", s), add_special_tokens=False).ids
        qi = [TK["question"]] + enc(INSTR)
        s0 = [TK["option"]] + enc(f"no: {OPT_NO}") + [TK["option_end"]]
        s1 = [TK["option"]] + enc(f"yes: {OPT_YES}") + [TK["option_end"]]
        br = qi + s0 + s1 + [TK["decide"]]
        o0, o1, dec = len(qi) + len(s0) - 1, len(qi) + len(s0) + len(s1) - 1, len(br) - 1
        sess = ort.InferenceSession(f"{path}/{cfg['onnx']['model']}", so, providers=["CPUExecutionProvider"])
        zeros = {i.name: (np.zeros((1, 2, 0, 256), np.float32) if i.name.startswith("past_key_values.") else
                          np.zeros((1, 6144, 3), np.float32) if i.name.endswith(".conv") else
                          np.zeros((1, 16, 128, 128), np.float32))
                 for i in sess.get_inputs() if i.name.startswith("past")}
        def p_yes(r):
            st = [TK["state"]] + enc(state_text(r)); ids = st + br; L = len(ids)
            pos = np.broadcast_to(np.arange(L, dtype=np.int64), (3, 1, L)).copy()
            h = sess.run(["hidden_states"], {"input_ids": np.array([ids], np.int64), "attention_mask": np.ones((1, L), np.int64),
                                             "position_ids": pos, **zeros})[0][0]
            b = len(st); q = h[b + dec] @ qw.T + qb; k = h[[b + o0, b + o1]] @ kw.T + kb
            return softmax2((k @ q) / math.sqrt(DP) / T)
        return p_yes

    if kind == "intern":
        import jinja2, llama_cpp
        T = 2.747760550703
        SYS = ("You are a careful decision assistant. Use the state and decision schema in the user message to make the "
               "requested decisions. For every field, choose exactly one answer symbol (e.g. A, B, C, ...) from its listed "
               "options and return one valid JSON object mapping each field name to its chosen symbol. Use the field names "
               "and symbols exactly as given. Do not include explanations, Markdown, or extra text.")
        llm = llama_cpp.Llama(model_path=path, n_ctx=1024, n_threads=threads, verbose=False)
        tmpl = jinja2.Template(llm.metadata["tokenizer.chat_template"])
        ta, tb = llm.tokenize(b"A", add_bos=False, special=False)[0], llm.tokenize(b"B", add_bos=False, special=False)[0]
        td = llm.tokenize(b"<decision>", add_bos=False, special=True)[0]
        def p_yes(r):
            st = {"artist": r["artist"], "video": f"{r['video']} ({clock(r['vdur'])})", "song": f"{r['song']} ({clock(r['sdur'])})"}
            if r["album"]: st["album"] = r["album"]
            user = (f"Return one answer for every field using the supplied answer symbols.\n\n## State\n"
                    f"{json.dumps(st, ensure_ascii=False, indent=2)}\n## Decision schema\n"
                    f"same_recording: {INSTR}\n    A = no: no, {OPT_NO}\n    B = yes: yes, {OPT_YES}")
            msgs = [{"role": "system", "content": SYS}, {"role": "user", "content": user},
                    {"role": "assistant", "content": json.dumps({"same_recording": "<decision>"}, indent=4)}]
            toks = llm.tokenize(tmpl.render(messages=msgs, add_generation_prompt=False, enable_thinking=False).encode(), add_bos=False, special=True)
            llm.reset(); llm.eval(toks[:toks.index(td)])
            logits = np.ctypeslib.as_array(llama_cpp.llama_get_logits_ith(llm._ctx.ctx, -1), shape=(llm.n_vocab(),))
            return 1 / (1 + math.exp((float(logits[ta]) - float(logits[tb])) / T))
        return p_yes

    raise SystemExit(f"unknown model kind: {kind}")

p_yes = make_scorer()
rows = load(); sets = {s: residue(rows, s) for s in ("dev", "test")}
p_yes(sets["dev"][0])
t0 = time.perf_counter(); out = {s: [(p_yes(r), r["label"]) for r in R] for s, R in sets.items()}
ms = (time.perf_counter() - t0) / sum(map(len, out.values())) * 1000
print(f"{kind} ({path.rstrip('/').split('/')[-1]}): {ms:.0f} ms a decision on {threads} threads, peak RSS {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024} MB")
for s, S in out.items():
    print(f"  {s}: {len(S)} pairs, {sum(l for _, l in S)} same; "
          f"found/wrong at p >= 0.5 {at(S, 0.5)}, 0.7 {at(S, 0.7)}, 0.8 {at(S, 0.8)}, 0.9 {at(S, 0.9)}, 0.95 {at(S, 0.95)}")
