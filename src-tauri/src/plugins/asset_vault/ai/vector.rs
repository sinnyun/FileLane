//! Pure-Rust IEEE-754 f16 vector quantization, parallel cosine search,
//! CJK 2-gram tokenizer for SQLite FTS5, and Reciprocal Rank Fusion (RRF).

use rayon::prelude::*;
use std::collections::HashMap;

/// Convert IEEE-754 `f32` to `f16` bit representation.
#[inline]
pub fn f32_to_f16(val: f32) -> u16 {
    let bits = val.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xFF) as i32;
    let mant = bits & 0x007F_FFFF;

    if exp == 0xFF {
        // Inf or NaN
        return sign | 0x7C00 | if mant != 0 { 0x0200 } else { 0 };
    }
    let new_exp = exp - 127 + 15;
    if new_exp >= 0x1F {
        // Overflow -> Inf
        return sign | 0x7C00;
    }
    if new_exp <= 0 {
        if new_exp < -10 {
            return sign;
        }
        let m = (mant | 0x0080_0000) >> (1 - new_exp);
        return sign | ((m + 0x0000_1000) >> 13) as u16;
    }
    let rounded = mant + 0x0000_1000;
    if (rounded & 0x0080_0000) != 0 {
        let bumped_exp = new_exp + 1;
        if bumped_exp >= 0x1F {
            return sign | 0x7C00;
        }
        return sign | ((bumped_exp as u16) << 10);
    }
    sign | ((new_exp as u16) << 10) | ((rounded >> 13) as u16)
}

/// Convert IEEE-754 `f16` bit representation back to `f32`.
#[inline]
pub fn f16_to_f32(bits: u16) -> f32 {
    let sign = ((bits & 0x8000) as u32) << 16;
    let exp = ((bits >> 10) & 0x1F) as i32;
    let mant = (bits & 0x03FF) as u32;

    let out_bits = if exp == 0 {
        if mant == 0 {
            sign
        } else {
            let mut m = mant;
            let mut e = -14i32;
            while (m & 0x0400) == 0 {
                m <<= 1;
                e -= 1;
            }
            m &= 0x03FF;
            sign | (((e + 127) as u32) << 23) | (m << 13)
        }
    } else if exp == 0x1F {
        sign | 0x7F80_0000 | (mant << 13)
    } else {
        sign | (((exp - 15 + 127) as u32) << 23) | (mant << 13)
    };
    f32::from_bits(out_bits)
}

/// L2-normalize a vector in place; returns false if the norm is zero/non-finite.
pub fn normalize_l2(vec: &mut [f32]) -> bool {
    let sum_sq: f64 = vec.iter().map(|&v| (v as f64) * (v as f64)).sum();
    if !sum_sq.is_finite() || sum_sq <= 1e-12 {
        return false;
    }
    let inv = (1.0 / sum_sq.sqrt()) as f32;
    for v in vec.iter_mut() {
        *v *= inv;
    }
    true
}

/// L2-normalize and encode an `f32` embedding vector as little-endian `f16` bytes.
pub fn encode_f16_le(vec: &[f32]) -> Vec<u8> {
    let mut norm = vec.to_vec();
    let _ = normalize_l2(&mut norm);
    let mut out = Vec::with_capacity(norm.len() * 2);
    for v in norm {
        out.extend_from_slice(&f32_to_f16(v).to_le_bytes());
    }
    out
}

/// Decode little-endian `f16` bytes into `Vec<u16>`.
pub fn blob_to_f16_vec(blob: &[u8]) -> Vec<u16> {
    blob.chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect()
}

/// Compute dot product between a normalized `f32` query vector and a normalized `f16` vector.
#[inline]
pub fn dot_f32_f16(query: &[f32], target: &[u16]) -> f32 {
    let n = query.len().min(target.len());
    let mut acc = 0.0f32;
    for i in 0..n {
        acc += query[i] * f16_to_f32(target[i]);
    }
    acc
}

/// In-memory vector index for a single asset vault.
/// Stores normalized `f16` embeddings (~1.5 KB per 768-dim entry => ~150 MB for 100k items).
#[derive(Default)]
pub struct VaultVectorIndex {
    pub model_sig: String,
    pub dim: usize,
    entries: Vec<(String, Vec<u16>)>,
    positions: HashMap<String, usize>,
}

impl VaultVectorIndex {
    pub fn new(model_sig: String, dim: usize) -> Self {
        Self {
            model_sig,
            dim,
            entries: Vec::new(),
            positions: HashMap::new(),
        }
    }

    pub fn from_rows(rows: Vec<(String, String, usize, Vec<u8>)>) -> Self {
        let Some((_, first_model, first_dim, _)) = rows.first() else {
            return Self::default();
        };
        let mut idx = Self::new(first_model.clone(), *first_dim);
        for (id, model, dim, blob) in rows {
            if model != idx.model_sig || dim != idx.dim {
                continue;
            }
            let vec16 = blob_to_f16_vec(&blob);
            if vec16.len() == idx.dim {
                let pos = idx.entries.len();
                idx.positions.insert(id.clone(), pos);
                idx.entries.push((id, vec16));
            }
        }
        idx
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn upsert(&mut self, entry_id: String, model_sig: &str, raw_vec: &[f32]) {
        if raw_vec.is_empty() {
            return;
        }
        if self.entries.is_empty() || self.model_sig != model_sig || self.dim != raw_vec.len() {
            if self.model_sig != model_sig || self.dim != raw_vec.len() {
                self.entries.clear();
                self.positions.clear();
                self.model_sig = model_sig.to_string();
                self.dim = raw_vec.len();
            }
        }
        let mut norm = raw_vec.to_vec();
        if !normalize_l2(&mut norm) {
            return;
        }
        let vec16: Vec<u16> = norm.into_iter().map(f32_to_f16).collect();
        if let Some(&pos) = self.positions.get(&entry_id) {
            self.entries[pos].1 = vec16;
        } else {
            let pos = self.entries.len();
            self.positions.insert(entry_id.clone(), pos);
            self.entries.push((entry_id, vec16));
        }
    }

    pub fn search_by_vector(
        &self,
        raw_query: &[f32],
        top_k: usize,
        min_score: f32,
    ) -> Vec<(String, f32)> {
        self.search_filtered(raw_query, top_k, min_score, None, None)
    }
    pub fn search_filtered(
        &self,
        raw_query: &[f32],
        top_k: usize,
        min_score: f32,
        scope: Option<&std::collections::HashSet<String>>,
        exclude: Option<&str>,
    ) -> Vec<(String, f32)> {
        if self.entries.is_empty() || raw_query.len() != self.dim || top_k == 0 {
            return Vec::new();
        }
        let mut q = raw_query.to_vec();
        if !normalize_l2(&mut q) {
            return Vec::new();
        }
        let mut scores: Vec<_> = self
            .entries
            .par_iter()
            .filter_map(|(id, v)| {
                if exclude == Some(id.as_str()) || scope.is_some_and(|set| !set.contains(id)) {
                    return None;
                }
                let s = dot_f32_f16(&q, v);
                (s >= min_score).then_some((id, s))
            })
            .collect();
        let cmp =
            |a: &(&String, f32), b: &(&String, f32)| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(b.0));
        if scores.len() > top_k {
            scores.select_nth_unstable_by(top_k, cmp);
            scores.truncate(top_k);
        }
        scores.sort_unstable_by(cmp);
        scores.into_iter().map(|(i, s)| (i.clone(), s)).collect()
    }
    pub fn vector_for(&self, id: &str) -> Option<Vec<f32>> {
        let pos = *self.positions.get(id)?;
        Some(
            self.entries[pos]
                .1
                .iter()
                .copied()
                .map(f16_to_f32)
                .collect(),
        )
    }

    pub fn search_similar_to(
        &self,
        entry_id: &str,
        top_k: usize,
        min_score: f32,
    ) -> Vec<(String, f32)> {
        let Some(&pos) = self.positions.get(entry_id) else {
            return Vec::new();
        };
        let query: Vec<f32> = self.entries[pos].1.iter().map(|&h| f16_to_f32(h)).collect();
        let mut scored = self.search_by_vector(&query, top_k.saturating_add(1), min_score);
        scored.retain(|(id, _)| id != entry_id);
        scored.truncate(top_k);
        scored
    }
}

#[inline]
fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF
            | 0x3400..=0x4DBF
            | 0xF900..=0xFAFF
            | 0x3040..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

/// Tokenize mixed CJK/ASCII text into space-separated terms for SQLite FTS5.
/// Continuous CJK runs emit unigrams and bigrams so Chinese substring queries match reliably.
pub fn tokenize_cjk_bigrams(text: &str) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let mut ascii_buf = String::new();
    let mut cjk_buf: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
        if !buf.is_empty() {
            out.push(buf.to_ascii_lowercase());
            buf.clear();
        }
    };
    let flush_cjk = |buf: &mut Vec<char>, out: &mut Vec<String>| {
        if buf.is_empty() {
            return;
        }
        if buf.len() == 1 {
            out.push(buf[0].to_string());
        } else {
            for &ch in buf.iter() {
                out.push(ch.to_string());
            }
            for win in buf.windows(2) {
                let mut s = String::with_capacity(8);
                s.push(win[0]);
                s.push(win[1]);
                out.push(s);
            }
        }
        buf.clear();
    };

    for ch in text.chars() {
        if is_cjk(ch) {
            flush_ascii(&mut ascii_buf, &mut tokens);
            cjk_buf.push(ch);
        } else if ch.is_ascii_alphanumeric() {
            flush_cjk(&mut cjk_buf, &mut tokens);
            ascii_buf.push(ch);
        } else {
            flush_ascii(&mut ascii_buf, &mut tokens);
            flush_cjk(&mut cjk_buf, &mut tokens);
        }
    }
    flush_ascii(&mut ascii_buf, &mut tokens);
    flush_cjk(&mut cjk_buf, &mut tokens);
    tokens.join(" ")
}

/// Build an FTS5 MATCH expression for `entries_ai_fts`.
/// Single-char CJK tokens are emitted directly; multi-char CJK runs are emitted as bigrams.
pub fn escape_ai_fts_query(raw: &str) -> Option<String> {
    let mut terms: Vec<String> = Vec::new();
    for part in raw.split_whitespace() {
        let mut ascii = String::new();
        let mut cjk: Vec<char> = Vec::new();
        let flush_a = |buf: &mut String, out: &mut Vec<String>| {
            if !buf.is_empty() {
                let clean = buf.replace('"', "");
                if !clean.is_empty() {
                    out.push(format!("\"{clean}\"*"));
                }
                buf.clear();
            }
        };
        let flush_c = |buf: &mut Vec<char>, out: &mut Vec<String>| {
            if buf.is_empty() {
                return;
            }
            if buf.len() == 1 {
                out.push(format!("\"{}\"", buf[0]));
            } else {
                for win in buf.windows(2) {
                    out.push(format!("\"{}{}\"", win[0], win[1]));
                }
            }
            buf.clear();
        };
        for ch in part.chars() {
            if is_cjk(ch) {
                flush_a(&mut ascii, &mut terms);
                cjk.push(ch);
            } else if ch.is_ascii_alphanumeric() {
                flush_c(&mut cjk, &mut terms);
                ascii.push(ch);
            } else {
                flush_a(&mut ascii, &mut terms);
                flush_c(&mut cjk, &mut terms);
            }
        }
        flush_a(&mut ascii, &mut terms);
        flush_c(&mut cjk, &mut terms);
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

/// Reciprocal Rank Fusion merging keyword FTS results and vector search results.
pub fn rrf_merge(fts_ids: &[String], vec_ids: &[String], k: f32) -> Vec<String> {
    let mut scores: HashMap<&str, f32> = HashMap::new();
    for (rank, id) in fts_ids.iter().enumerate() {
        *scores.entry(id.as_str()).or_insert(0.0) += 1.0 / (k + (rank as f32) + 1.0);
    }
    for (rank, id) in vec_ids.iter().enumerate() {
        *scores.entry(id.as_str()).or_insert(0.0) += 1.0 / (k + (rank as f32) + 1.0);
    }
    let mut ranked: Vec<(&str, f32)> = scores.into_iter().collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    ranked.into_iter().map(|(id, _)| id.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f16_roundtrip_preserves_embedding_precision() {
        for v in [0.0f32, -0.0, 1.0, -1.0, 0.12345, -0.7891, 0.0012, 3.5] {
            let back = f16_to_f32(f32_to_f16(v));
            assert!((back - v).abs() < 0.005, "v={v} back={back}");
        }
    }

    #[test]
    fn vector_index_ranks_cosine_neighbors() {
        let mut idx = VaultVectorIndex::new("test-embed@1".into(), 3);
        idx.upsert("a".into(), "test-embed@1", &[1.0, 0.0, 0.0]);
        idx.upsert("b".into(), "test-embed@1", &[0.9, 0.1, 0.0]);
        idx.upsert("c".into(), "test-embed@1", &[0.0, 1.0, 0.0]);
        let res = idx.search_by_vector(&[1.0, 0.0, 0.0], 2, 0.5);
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].0, "a");
        assert_eq!(res[1].0, "b");
        let sim = idx.search_similar_to("a", 2, 0.5);
        assert_eq!(sim.len(), 1);
        assert_eq!(sim[0].0, "b");
    }

    #[test]
    fn cjk_bigram_tokenizer_and_query_match() {
        let doc = tokenize_cjk_bigrams("暖色调极简木质客厅 Poster01");
        assert!(doc.contains("木质"));
        assert!(doc.contains("客厅"));
        assert!(doc.contains("poster01"));
        let q = escape_ai_fts_query("木质客厅").unwrap();
        assert!(q.contains("\"木质\""));
        assert!(q.contains("\"质客\""));
        assert!(q.contains("\"客厅\""));
    }

    #[test]
    fn rrf_merge_boosts_shared_hits() {
        let fts = vec!["a".into(), "b".into(), "c".into()];
        let vec_r = vec!["c".into(), "d".into(), "a".into()];
        let merged = rrf_merge(&fts, &vec_r, 60.0);
        assert!(merged[0] == "a" || merged[0] == "c");
        assert!(merged[1] == "a" || merged[1] == "c");
        assert_eq!(merged.len(), 4);
    }
}
