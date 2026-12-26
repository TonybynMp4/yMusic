//! Local ONNX Runtime inference for `laya-multilingual` pairwise scoring.

use std::path::Path;
use std::sync::OnceLock;
use std::time::Instant;

use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use serde::Deserialize;
use tokenizers::Tokenizer;

use super::rules::{artist_compatible_for_model, duration_compatible, format_clock, tie_break_key};
use super::{
    CandidateKind, MatchReason, MatcherCandidate, MatcherError, MatcherPick, MatcherQuery, Result,
    MAX_MODEL_CANDIDATES,
};

const MIN_MODEL_CONFIDENCE: f64 = 0.65;
/// Two Laya picks within this probability margin count as a tie and are
/// resolved by release type (non-single album) and then library status.
const MODEL_TIE_MARGIN: f64 = 0.05;

const SONG_INSTRUCTIONS: &str = "\
Are the Video and Song the exact same audio recording by the same artist? \
Ignore upload labels (Official Video, MV, Lyric Video, Audio, 4K), featured artists, \
punctuation, accents, translations/transliterations, or film/album subtitles. \
A fan upload channel may differ when the video title already names the song's artist; \
otherwise different artists mean a cover or different song. \
Videos may be longer due to an intro or outro; a song much longer than the video is another edit.";

const VIDEO_INSTRUCTIONS: &str = "\
Is the Candidate video the official upload of the exact same audio recording by the same artist as the Source? \
Prefer the artist's own channel; reject live performances, remixes, acoustic versions, covers, reactions, sped/slowed edits, other languages, or different songs.";

const OPT_NO: &str = "false: no, different recording (live vs studio, remix, acoustic, instrumental, demo, cover, different artist, reaction, sped/slowed, another language, other edit, remaster mismatch, or different song)";
const OPT_YES: &str = "true: yes, same audio recording by the same artist (differing only by video/MV/lyric labels, featured credits, script/translation, or intro length)";

#[derive(Deserialize)]
struct AgentConfig {
    max_len: usize,
    head_max_len: usize,
    temperature: Vec<f64>,
}

#[derive(Deserialize)]
struct TokenizerConfig {
    cls_token: String,
    sep_token: String,
    mask_token: String,
}

impl AgentConfig {
    /// The lengths size the buffers of every pick, so they are checked before
    /// anything trusts them.
    fn parse(json: &[u8]) -> Result<Self> {
        let cfg: Self = serde_json::from_slice(json)?;
        if !(64..=8192).contains(&cfg.max_len) || !(16..=cfg.max_len).contains(&cfg.head_max_len) {
            return Err(MatcherError::Verification(format!(
                "rl_agent_config.json: lengths out of range (max_len {}, head_max_len {})",
                cfg.max_len, cfg.head_max_len
            )));
        }
        Ok(cfg)
    }
}

/// ONNX Runtime's environment, which `ort` lets a process create once. Kept for
/// as long as the app runs, so the model can be loaded again after an unload.
fn environment() -> Result<&'static Environment> {
    static ENVIRONMENT: OnceLock<std::result::Result<Environment, String>> = OnceLock::new();
    ENVIRONMENT
        .get_or_init(|| {
            ort::init()
                .with_name("ymusic")
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| MatcherError::Ort(e.clone()))
}

pub(super) struct LoadedModel {
    session: Session,
    tokenizer: Tokenizer,
    max_len: usize,
    head_max_len: usize,
    noul_temp: f64,
    cls_id: i64,
    sep_id: i64,
    mask_id: i64,
    mask_token: String,
}

impl LoadedModel {
    pub(super) fn load(dir: &Path) -> Result<Self> {
        let cfg = AgentConfig::parse(&std::fs::read(dir.join("rl_agent_config.json"))?)?;
        let tcfg: TokenizerConfig =
            serde_json::from_slice(&std::fs::read(dir.join("tokenizer/tokenizer_config.json"))?)?;
        let tokenizer = Tokenizer::from_file(dir.join("tokenizer/tokenizer.json"))
            .map_err(|e| MatcherError::Tokenizer(e.to_string()))?;
        let id_of = |tok: &str| -> Result<i64> {
            tokenizer
                .token_to_id(tok)
                .map(i64::from)
                .ok_or_else(|| MatcherError::Tokenizer(format!("missing special token {tok}")))
        };
        let cls_id = id_of(&tcfg.cls_token)?;
        let sep_id = id_of(&tcfg.sep_token)?;
        let mask_id = id_of(&tcfg.mask_token)?;

        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 4))
            .unwrap_or(4);
        let session = Session::builder(environment()?)
            .map_err(|e| MatcherError::Ort(e.to_string()))?
            .with_intra_threads(threads)
            .map_err(|e| MatcherError::Ort(e.to_string()))?
            .commit_from_file(dir.join("model.onnx"))
            .map_err(|e| MatcherError::Ort(e.to_string()))?;

        Ok(Self {
            session,
            tokenizer,
            max_len: cfg.max_len,
            head_max_len: cfg.head_max_len,
            noul_temp: cfg.temperature.get(2).copied().unwrap_or(1.0).max(1e-6),
            cls_id,
            sep_id,
            mask_id,
            mask_token: tcfg.mask_token,
        })
    }

    fn encode_plain(&self, text: &str) -> Result<Vec<i64>> {
        let clean = text.replace(&self.mask_token, " ");
        let enc = self
            .tokenizer
            .encode(clean, false)
            .map_err(|e| MatcherError::Tokenizer(e.to_string()))?;
        Ok(enc.get_ids().iter().map(|&id| i64::from(id)).collect())
    }

    /// Scores one (source, candidate) pair using Laya's calibrated binary
    /// `noul` head (`qtype = 2`).
    fn score_pair(&mut self, instructions: &str, state_text: &str) -> Result<f64> {
        let mut opt_ids: Vec<Vec<i64>> = Vec::with_capacity(2);
        for opt in [OPT_NO, OPT_YES] {
            let mut toks = self.encode_plain(&format!(" {opt}"))?;
            toks.truncate(48);
            let mut span = Vec::with_capacity(toks.len() + 1);
            span.push(self.mask_id);
            span.extend(toks);
            opt_ids.push(span);
        }
        let opt_sum: usize = opt_ids.iter().map(Vec::len).sum();
        let head_budget = self.head_max_len.saturating_sub(opt_sum).max(8);
        let mut head_ids = self.encode_plain(&format!("noul question: {instructions}"))?;
        head_ids.truncate(head_budget);

        let mut ids = Vec::with_capacity(self.max_len);
        ids.push(self.cls_id);
        ids.extend(head_ids);
        ids.push(self.sep_id);

        let mut marker_pos = Vec::with_capacity(2);
        for span in opt_ids {
            marker_pos.push(ids.len() as i64);
            ids.extend(span);
        }
        ids.push(self.sep_id);

        let room = self.max_len.saturating_sub(ids.len() + 1);
        let mut state_ids = self.encode_plain(state_text)?;
        state_ids.truncate(room);
        ids.extend(state_ids);
        ids.push(self.sep_id);
        ids.truncate(self.max_len);

        let seq_len = ids.len();
        let attn = vec![1i64; seq_len];
        let mask = vec![true, true];
        let qtype = vec![2i64]; // 2 = noul (calibrated binary yes/no)

        let input_ids = Tensor::from_array(([1usize, seq_len], ids))
            .map_err(|e| MatcherError::Ort(e.to_string()))?;
        let attention_mask = Tensor::from_array(([1usize, seq_len], attn))
            .map_err(|e| MatcherError::Ort(e.to_string()))?;
        let marker_pos_t = Tensor::from_array(([1usize, 2usize], marker_pos))
            .map_err(|e| MatcherError::Ort(e.to_string()))?;
        let marker_mask_t = Tensor::from_array(([1usize, 2usize], mask))
            .map_err(|e| MatcherError::Ort(e.to_string()))?;
        let qtype_t =
            Tensor::from_array(([1usize], qtype)).map_err(|e| MatcherError::Ort(e.to_string()))?;

        let outputs = self
            .session
            .run(ort::inputs![
                "input_ids" => input_ids,
                "attention_mask" => attention_mask,
                "marker_pos" => marker_pos_t,
                "marker_mask" => marker_mask_t,
                "qtype" => qtype_t,
            ])
            .map_err(|e| MatcherError::Ort(e.to_string()))?;

        let (_shape, raw_logits) = outputs["logits"]
            .try_extract_tensor::<f32>()
            .map_err(|e| MatcherError::Ort(e.to_string()))?;
        if raw_logits.len() < 2 {
            return Err(MatcherError::Ort(format!(
                "expected at least 2 logits, got {}",
                raw_logits.len()
            )));
        }
        let logits = [
            f64::from(raw_logits[0]) / self.noul_temp,
            f64::from(raw_logits[1]) / self.noul_temp,
        ];
        Ok(softmax(&logits)[1])
    }

    pub(super) fn pick(
        &mut self,
        query: &MatcherQuery,
        candidates: &[MatcherCandidate],
    ) -> Result<MatcherPick> {
        let started = Instant::now();
        let capped: &[MatcherCandidate] = &candidates[..candidates.len().min(MAX_MODEL_CANDIDATES)];
        if capped.is_empty() {
            return Ok(MatcherPick {
                choice_id: None,
                choice_index: None,
                reason: MatchReason::None,
                confidence: 1.0,
                none_score: 1.0,
                scores: Vec::new(),
                elapsed_ms: 0,
            });
        }

        let is_video = query.candidate_kind == CandidateKind::Videos;
        let instructions = if is_video {
            VIDEO_INSTRUCTIONS
        } else {
            SONG_INSTRUCTIONS
        };
        let cand_label = if is_video { "Candidate video" } else { "Song" };
        let source_artist = query.artist.trim();

        let mut scores: Vec<Option<f64>> = Vec::with_capacity(candidates.len());
        for c in capped {
            if !artist_compatible_for_model(query, c)
                || !duration_compatible(query.duration_ms, c.duration_ms, is_video)
            {
                scores.push(Some(0.0));
                continue;
            }
            let cand_artist = c.artists.join(", ");
            let mut lines = Vec::new();
            lines.push(format!(
                "Video: {}{}{}",
                query.title,
                if source_artist.is_empty() {
                    String::new()
                } else {
                    format!(" | Channel/Artist: {source_artist}")
                },
                query
                    .duration_ms
                    .map(|ms| format!(" ({})", format_clock(ms)))
                    .unwrap_or_default(),
            ));
            lines.push(format!(
                "{cand_label}: {}{}{}",
                c.title,
                if cand_artist.is_empty() {
                    String::new()
                } else {
                    format!(" | Artist: {cand_artist}")
                },
                c.duration_ms
                    .map(|ms| format!(" ({})", format_clock(ms)))
                    .unwrap_or_default(),
            ));
            let p_yes = self.score_pair(instructions, &lines.join("\n"))?;
            scores.push(Some(p_yes));
        }

        let max_p = scores.iter().filter_map(|s| *s).fold(0.0_f64, f64::max);
        let none_score = (1.0 - max_p).clamp(0.0, 1.0);
        let (choice_index, choice_id, reason, confidence) = if max_p >= MIN_MODEL_CONFIDENCE {
            let best_idx = scores
                .iter()
                .enumerate()
                .filter_map(|(i, s)| s.map(|p| (i, p)))
                .filter(|(_, p)| *p >= MIN_MODEL_CONFIDENCE && max_p - *p <= MODEL_TIE_MARGIN)
                .max_by(|&(ia, pa), &(ib, pb)| {
                    tie_break_key(&capped[ia], is_video)
                        .cmp(&tie_break_key(&capped[ib], is_video))
                        .then_with(|| pa.total_cmp(&pb))
                        .then_with(|| ib.cmp(&ia))
                })
                .map(|(i, _)| i)
                .unwrap_or(0);
            (
                Some(best_idx as u32),
                Some(capped[best_idx].id.clone()),
                MatchReason::Model,
                scores[best_idx].unwrap_or(0.0),
            )
        } else {
            (None, None, MatchReason::None, none_score)
        };

        // Unscored candidates past MAX_MODEL_CANDIDATES stay `None` (null in TS).
        scores.resize(candidates.len(), None);

        Ok(MatcherPick {
            choice_id,
            choice_index,
            reason,
            confidence,
            none_score,
            scores,
            elapsed_ms: started.elapsed().as_millis().min(u32::MAX as u128) as u32,
        })
    }
}

pub(super) fn softmax(logits: &[f64]) -> Vec<f64> {
    let max = logits.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let exps: Vec<f64> = logits.iter().map(|&x| (x - max).exp()).collect();
    let sum: f64 = exps.iter().sum();
    if sum == 0.0 || !sum.is_finite() {
        vec![1.0 / logits.len().max(1) as f64; logits.len()]
    } else {
        exps.into_iter().map(|e| e / sum).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_can_be_built_more_than_once() {
        for _ in 0..2 {
            Session::builder(environment().unwrap()).unwrap();
        }
    }

    #[test]
    fn refuses_lengths_out_of_range() {
        let parse = |max_len: u64, head: u64| {
            let json = format!(
                r#"{{"max_len": {max_len}, "head_max_len": {head}, "temperature": [1.0]}}"#
            );
            AgentConfig::parse(json.as_bytes())
        };
        for (max_len, head) in [(1024, 256), (64, 16), (8192, 8192)] {
            assert!(parse(max_len, head).is_ok(), "{max_len} {head}");
        }
        for (max_len, head) in [
            (0, 0),
            (63, 16),
            (8193, 256),
            (u64::MAX, 256),
            (1024, 1025),
            (1024, 15),
        ] {
            assert!(
                matches!(parse(max_len, head), Err(MatcherError::Verification(_))),
                "{max_len} {head}"
            );
        }
    }

    #[test]
    fn softmax_sums_to_one() {
        let p = softmax(&[1.0, 2.0, 0.0]);
        let sum: f64 = p.iter().sum();
        assert!((sum - 1.0).abs() < 1e-9);
        assert!(p[1] > p[0] && p[0] > p[2]);
    }
}
