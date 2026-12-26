"""A sentence-embedding model as the judge: cosine between the two title keys.
Usage: score_embeddings.py MODEL_DIR [PREFIX], where MODEL_DIR holds a
Hugging Face ONNX export (onnx/model_quantized.onnx, tokenizer.json), such as
Xenova/multilingual-e5-small (with PREFIX "query: ")."""
import sys, time, numpy as np, onnxruntime as ort
from tokenizers import Tokenizer  # tokenizers < 1
from common import load, residue, at
from titlekey import title_key
path, prefix = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "")
opts = ort.SessionOptions(); opts.intra_op_num_threads = 1
sess = ort.InferenceSession(f"{path}/onnx/model_quantized.onnx", opts)
tok = Tokenizer.from_file(f"{path}/tokenizer.json")
inputs = [i.name for i in sess.get_inputs()]
cache = {}
def embed(text):
    if text not in cache:
        e = tok.encode(prefix + text); ids = np.array([e.ids]); mask = np.array([e.attention_mask])
        feed = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in inputs: feed["token_type_ids"] = np.zeros_like(ids)
        h = sess.run(None, feed)[0][0]; v = (h * mask[0][:, None]).sum(0) / mask.sum()
        cache[text] = v / np.linalg.norm(v)
    return cache[text]
rows = load()
def judge(R): return [(float(embed(title_key(r["video"], r["artist"])) @ embed(title_key(r["song"], r["artist"]))), r["label"]) for r in R]
t0 = time.perf_counter(); dev = judge(residue(rows, "dev")); ms = (time.perf_counter() - t0) / len(cache) * 1000
test = judge(residue(rows, "test"))
strict = max(p for p, l in dev if l == 0) + 1e-6
print(f"{path.rstrip('/').split('/')[-1]}: {ms:.1f} ms a title on one thread")
for th in (strict, 0.9, 0.95, 0.97):
    print(f"  cosine >= {th:.3f}: dev found/wrong {at(dev, th)} of {sum(l for _, l in dev)}, test {at(test, th)} of {sum(l for _, l in test)}")
