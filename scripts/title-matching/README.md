# Title matching measurements

These scripts measure how well `history/title.rs` tells two YouTube Music entries apart, compared with candidate rule changes and with on-device models. The findings are in [PLAN.md](../../PLAN.md), under "Better song matching". The scripts are Python and outside every workspace, so nothing here reaches the app build.

## The data

`pairs.tsv` holds 1,098 labelled pairs. Each one is an official music video (`MUSIC_VIDEO_TYPE_OMV`) and a song by the same main artist, taken from a signed-out YouTube Music search in December 2026. Only public catalogue data is in it: titles, lengths and album names.

- `dev` comes from the 55 artists in `dev-artists.txt`. The rules were written while reading it.
- `test` comes from the 32 artists in `test-artists.txt`. It was labelled after the first round of rule changes, and is the held-out check.

The file only keeps the pairs worth labelling: titles equal under `title_key`, or close once brackets and punctuation are off. The other 5,064 pairs the search returned are different songs, and no rule in `rules.py` links any of them.

Labels: `1` is the same recording (a video can be longer because of an intro or an ending). `0` is another recording: live, remix, acoustic, cover, another language or another song. `E` is the same song in another cut or mix (radio edit, video edit, clean, a remaster), or a pair I couldn't settle. Either answer is fine for those, so `E` is left out of every score.

## Running

```sh
pip install numpy scikit-learn onnxruntime "tokenizers<1" rapidfuzz llama-cpp-python jinja2
python titlekey.py          # checks the port against the Rust tests
python score_rules.py
python score_classifier.py
python score_embeddings.py path/to/Xenova__multilingual-e5-small "query: "
python score_llm.py path/to/Qwen3-1.7B-Q4_K_M.gguf 4
python score_decision.py laya path/to/mizchi__laya-multilingual-onnx 4
```

The embedding models are the ONNX exports `Xenova/multilingual-e5-small` and `Xenova/paraphrase-multilingual-MiniLM-L12-v2`. The language models are `Qwen/Qwen2.5-0.5B-Instruct-GGUF`, `Qwen/Qwen2.5-1.5B-Instruct-GGUF`, `unsloth/Qwen3-1.7B-GGUF` and `unsloth/Qwen3-4B-Instruct-2507-GGUF`, all at Q4_K_M. The calibrated "System One" decision models are `onnx-community/d1-omni-600M-ONNX` (int8), `mizchi/laya-multilingual-onnx` (fp16), `midudev/kev-0.8b-ONNX` (int4/int8) and `bombdefuser-124/Intern-Decision-0.8B-GGUF` (Q8_0).

To extend the set, `collect.py ARTISTS.txt OUT.json` searches YouTube Music, and `pairs.py SET OUT.json >> pairs.tsv` appends the close pairs with an empty label to fill in by hand.
