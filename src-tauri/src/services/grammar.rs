// services/grammar.rs
//
// Offline grammar, spelling, punctuation, capitalization, and style linter powered by
// `harper-core` (v3.2.0). Runs locally in <5-10ms with zero cloud calls across Windows, macOS,
// and Linux — backing Screen OCR, Image OCR, Briefcast Docs, Design Board, Whiteboard, and
// Video Captions.
//
// Also exports fast curated-dictionary helpers (`is_known_word`, `repair_ocr_split_words`) used by
// `services/screen_ocr` v2 to score multi-pass OCR candidates and heal split OCR words like
// `challe nging` -> `challenging` without touching code, URLs, or file paths.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use harper_core::linting::{LintGroup, LintKind, Linter, Suggestion};
use harper_core::parsers::PlainEnglish;
use harper_core::spell::{Dictionary, FstDictionary, MergedDictionary, MutableDictionary};
use harper_core::{Dialect, DictWordMetadata, Document};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::services::responsiveness::blocking;

const BUILTIN_DOMAIN_WORDS: &[&str] = &[
    "Briefcast",
    "WebView",
    "WebView2",
    "Wayland",
    "FFmpeg",
    "TypeScript",
    "JavaScript",
    "WhatsApp",
    "YouTube",
    "GitHub",
    "macOS",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarSuggestion {
    pub kind: &'static str,
    pub text: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarLint {
    pub id: String,
    /// UTF-16 code unit offsets into the original text (exact match for JS strings & ProseMirror).
    pub start: usize,
    pub end: usize,
    pub original: String,
    pub category: &'static str,
    pub message: String,
    pub suggestions: Vec<GrammarSuggestion>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarCheckResult {
    pub lints: Vec<GrammarLint>,
    pub dialect: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarBlockInput {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrammarBlockResult {
    pub id: String,
    pub lints: Vec<GrammarLint>,
}

struct UserDictState {
    loaded: bool,
    path: Option<PathBuf>,
    words: BTreeSet<String>,
    merged: Arc<MergedDictionary>,
}

static USER_DICT: OnceLock<Mutex<UserDictState>> = OnceLock::new();

fn build_merged_dict(words: &BTreeSet<String>) -> Arc<MergedDictionary> {
    let mut merged = MergedDictionary::new();
    merged.add_dictionary(FstDictionary::curated());

    let mut custom = MutableDictionary::new();
    for &w in BUILTIN_DOMAIN_WORDS {
        custom.append_word_str(w, DictWordMetadata::default());
    }
    for w in words {
        if !w.trim().is_empty() {
            custom.append_word_str(w.trim(), DictWordMetadata::default());
        }
    }
    merged.add_dictionary(Arc::new(custom));
    Arc::new(merged)
}

fn dict_state() -> &'static Mutex<UserDictState> {
    USER_DICT.get_or_init(|| {
        let words = BTreeSet::new();
        let merged = build_merged_dict(&words);
        Mutex::new(UserDictState {
            loaded: false,
            path: None,
            words,
            merged,
        })
    })
}

fn ensure_loaded(app: Option<&AppHandle>) -> Arc<MergedDictionary> {
    let mut st = dict_state().lock().unwrap_or_else(|p| p.into_inner());
    if !st.loaded {
        if let Some(app_handle) = app {
            if let Ok(dir) = app_handle.path().app_local_data_dir() {
                let path = dir.join("grammar_dictionary.txt");
                if let Ok(raw) = std::fs::read_to_string(&path) {
                    for line in raw.lines() {
                        let w = line.trim();
                        if !w.is_empty() {
                            st.words.insert(w.to_string());
                        }
                    }
                    st.merged = build_merged_dict(&st.words);
                }
                st.path = Some(path);
                st.loaded = true;
            }
        }
    }
    st.merged.clone()
}

fn persist_user_words(path: &PathBuf, words: &BTreeSet<String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Couldn't create dictionary folder: {e}"))?;
    }
    let content: String = words.iter().map(|w| format!("{w}\n")).collect();
    std::fs::write(path, content).map_err(|e| format!("Couldn't save personal dictionary: {e}"))
}

pub fn parse_dialect(raw: Option<&str>) -> (Dialect, &'static str) {
    match raw.unwrap_or("american").to_ascii_lowercase().as_str() {
        "british" | "uk" | "en-gb" => (Dialect::British, "british"),
        "canadian" | "ca" | "en-ca" => (Dialect::Canadian, "canadian"),
        "australian" | "au" | "en-au" => (Dialect::Australian, "australian"),
        "indian" | "in" | "en-in" => (Dialect::Indian, "indian"),
        _ => (Dialect::American, "american"),
    }
}

fn map_category(kind: LintKind) -> &'static str {
    match kind {
        LintKind::Spelling | LintKind::Typo | LintKind::BoundaryError => "spelling",
        LintKind::Punctuation => "punctuation",
        LintKind::Capitalization => "capitalization",
        LintKind::Style
        | LintKind::Enhancement
        | LintKind::Readability
        | LintKind::Redundancy
        | LintKind::Regionalism
        | LintKind::WordChoice => "style",
        _ => "grammar",
    }
}

/// Fast dictionary lookup against Harper's curated + personal dictionary (used by OCR v2 scoring
/// and split-word repair).
pub fn is_known_word(word: &str) -> bool {
    let trimmed = word.trim_matches(|c: char| !c.is_alphabetic());
    if trimmed.len() < 2 || !trimmed.chars().all(|c| c.is_alphabetic() || c == '\'' || c == '-') {
        return false;
    }
    let dict = ensure_loaded(None);
    dict.contains_word_str(trimmed) || dict.contains_word_str(&trimmed.to_ascii_lowercase())
}

/// Heals OCR-split English words inside a single line of text (e.g. `challe nging` -> `challenging`,
/// `up dating` -> `updating`), strictly leaving URLs, file paths, emails, CLI flags, and pairs of
/// already-valid words untouched.
pub fn repair_ocr_split_words(line: &str) -> String {
    // Never touch lines that look predominantly like shell commands / URLs / paths.
    if line.contains("://") || line.starts_with('/') || line.contains("\\") {
        return line.to_string();
    }
    let dict = ensure_loaded(None);
    let tokens: Vec<&str> = line.split(' ').collect();
    if tokens.len() < 2 {
        return line.to_string();
    }

    let mut out: Vec<String> = Vec::with_capacity(tokens.len());
    let mut i = 0;
    while i < tokens.len() {
        if i + 1 < tokens.len() {
            let a = tokens[i];
            let b = tokens[i + 1];

            // Split trailing punctuation off `b` (e.g. `nging.` -> core `nging`, trail `.`)
            // and leading punctuation off `a` (e.g. `(challe` -> lead `(`, core `challe`).
            let lead_len = a.bytes().take_while(|c| !c.is_ascii_alphabetic()).count();
            let a_lead = &a[..lead_len];
            let a_core = &a[lead_len..];

            let trail_start = b
                .rfind(|c: char| c.is_ascii_alphabetic())
                .map(|idx| idx + 1)
                .unwrap_or(0);
            let b_core = &b[..trail_start];
            let b_trail = &b[trail_start..];

            let both_alpha = !a_core.is_empty()
                && !b_core.is_empty()
                && a_core.chars().all(|c| c.is_ascii_alphabetic())
                && b_core.chars().all(|c| c.is_ascii_alphabetic());

            // Never merge capitalized proper nouns or acronyms; only merge when `b_core` starts lowercase.
            let b_starts_lower = b_core.chars().next().is_some_and(|c| c.is_ascii_lowercase());

            if both_alpha && b_starts_lower && a_core.len() + b_core.len() >= 5 {
                let a_known = a_core.len() >= 2 && dict.contains_word_str(&a_core.to_ascii_lowercase());
                let b_known = b_core.len() >= 2 && dict.contains_word_str(&b_core.to_ascii_lowercase());
                // Only merge when at least one half is NOT a valid standalone word (prevents merging
                // real word pairs like "in to" or "for ever" unless Harper flags them).
                if !a_known || !b_known {
                    let joined = format!("{a_core}{b_core}");
                    let joined_lower = joined.to_ascii_lowercase();
                    if dict.contains_word_str(&joined_lower) {
                        out.push(format!("{a_lead}{joined}{b_trail}"));
                        i += 2;
                        continue;
                    }
                }
            }
        }
        out.push(tokens[i].to_string());
        i += 1;
    }
    out.join(" ")
}

/// Builds a table mapping Unicode scalar `char` index `0..=chars.len()` to UTF-16 code unit offset.
fn char_to_utf16_table(text: &str) -> Vec<usize> {
    let mut table = Vec::with_capacity(text.chars().count() + 1);
    let mut u16_pos = 0usize;
    for ch in text.chars() {
        table.push(u16_pos);
        u16_pos += ch.len_utf16();
    }
    table.push(u16_pos);
    table
}

fn lint_with_dictionary(
    text: &str,
    dialect: Dialect,
    dict: Arc<MergedDictionary>,
    extra_ignore: Option<&[String]>,
) -> Vec<GrammarLint> {
    if text.trim().is_empty() {
        return Vec::new();
    }

    let effective_dict: Arc<MergedDictionary> = match extra_ignore {
        Some(words) if !words.is_empty() => {
            let mut m = MergedDictionary::new();
            m.add_dictionary(dict);
            let mut extra = MutableDictionary::new();
            for w in words {
                if !w.trim().is_empty() {
                    extra.append_word_str(w.trim(), DictWordMetadata::default());
                }
            }
            m.add_dictionary(Arc::new(extra));
            Arc::new(m)
        }
        _ => dict,
    };

    let document = Document::new(text, &PlainEnglish, &effective_dict);
    let mut linter = LintGroup::new_curated(effective_dict, dialect);
    let mut raw_lints = linter.lint(&document);

    // Sort deterministically by position, then priority (lower = more important).
    raw_lints.sort_by_key(|l| (l.span.start, l.span.end, l.priority));

    let source = document.get_source();
    let utf16 = char_to_utf16_table(text);

    let mut out = Vec::with_capacity(raw_lints.len());
    for lint in raw_lints {
        if lint.span.start >= lint.span.end || lint.span.end >= utf16.len() {
            continue;
        }
        let start = utf16[lint.span.start];
        let end = utf16[lint.span.end];
        let original = lint.get_str(source);
        let category = map_category(lint.lint_kind);

        let suggestions: Vec<GrammarSuggestion> = lint
            .suggestions
            .into_iter()
            .take(5)
            .map(|s| match s {
                Suggestion::ReplaceWith(chars) => {
                    let t: String = chars.into_iter().collect();
                    GrammarSuggestion {
                        kind: "replace",
                        label: t.clone(),
                        text: t,
                    }
                }
                Suggestion::Remove => GrammarSuggestion {
                    kind: "remove",
                    text: String::new(),
                    label: "Remove".to_string(),
                },
                Suggestion::InsertAfter(chars) => {
                    let t: String = chars.into_iter().collect();
                    let label = format!("Insert \"{}\"", t);
                    GrammarSuggestion {
                        kind: "insertAfter",
                        text: t,
                        label,
                    }
                }
            })
            .collect();

        out.push(GrammarLint {
            id: format!("{}-{}-{}", start, end, category),
            start,
            end,
            original,
            category,
            message: lint.message,
            suggestions,
        });
    }

    out
}

/// Checks a single text snippet (Screen OCR, Image OCR, Board text, Whiteboard text, Captions).
#[tauri::command]
pub async fn grammar_check_text(
    app: AppHandle,
    text: String,
    dialect: Option<String>,
    ignore_words: Option<Vec<String>>,
) -> Result<GrammarCheckResult, String> {
    let (parsed_dialect, dialect_name) = parse_dialect(dialect.as_deref());
    blocking(move || {
        let dict = ensure_loaded(Some(&app));
        let lints = lint_with_dictionary(&text, parsed_dialect, dict, ignore_words.as_deref());
        GrammarCheckResult {
            lints,
            dialect: dialect_name.to_string(),
        }
    })
    .await
}

/// Batch-checks multiple paragraphs in one IPC round-trip (used by Briefcast Docs).
#[tauri::command]
pub async fn grammar_check_blocks(
    app: AppHandle,
    blocks: Vec<GrammarBlockInput>,
    dialect: Option<String>,
) -> Result<Vec<GrammarBlockResult>, String> {
    let (parsed_dialect, _) = parse_dialect(dialect.as_deref());
    blocking(move || {
        let dict = ensure_loaded(Some(&app));
        blocks
            .into_iter()
            .map(|b| {
                let lints = lint_with_dictionary(&b.text, parsed_dialect, dict.clone(), None);
                GrammarBlockResult { id: b.id, lints }
            })
            .collect()
    })
    .await
}

#[tauri::command]
pub async fn grammar_add_dictionary_word(app: AppHandle, word: String) -> Result<Vec<String>, String> {
    let clean = word.trim().to_string();
    if clean.is_empty() || clean.len() > 80 {
        return Err("Invalid dictionary word".into());
    }
    blocking(move || {
        let _ = ensure_loaded(Some(&app));
        let mut st = dict_state().lock().unwrap_or_else(|p| p.into_inner());
        st.words.insert(clean);
        st.merged = build_merged_dict(&st.words);
        if let Some(ref path) = st.path {
            persist_user_words(path, &st.words)?;
        }
        Ok(st.words.iter().cloned().collect())
    })
    .await?
}

#[tauri::command]
pub async fn grammar_remove_dictionary_word(app: AppHandle, word: String) -> Result<Vec<String>, String> {
    let clean = word.trim().to_string();
    blocking(move || {
        let _ = ensure_loaded(Some(&app));
        let mut st = dict_state().lock().unwrap_or_else(|p| p.into_inner());
        st.words.remove(&clean);
        st.merged = build_merged_dict(&st.words);
        if let Some(ref path) = st.path {
            persist_user_words(path, &st.words)?;
        }
        Ok(st.words.iter().cloned().collect())
    })
    .await?
}

#[tauri::command]
pub async fn grammar_list_dictionary(app: AppHandle) -> Result<Vec<String>, String> {
    blocking(move || {
        let _ = ensure_loaded(Some(&app));
        let st = dict_state().lock().unwrap_or_else(|p| p.into_inner());
        st.words.iter().cloned().collect()
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catches_spelling_and_grammar_with_suggestions() {
        let dict = ensure_loaded(None);
        let lints = lint_with_dictionary("This is an test for challengng words.", Dialect::American, dict, None);
        assert!(
            lints.iter().any(|l| l.original == "an" && l.suggestions.iter().any(|s| s.text == "a")),
            "expected 'an' -> 'a' lint, got: {lints:?}"
        );
        assert!(
            lints.iter().any(|l| l.original == "challengng" && l.category == "spelling" && !l.suggestions.is_empty()),
            "expected spelling lint for challengng, got: {lints:?}"
        );
    }

    #[test]
    fn utf16_offsets_align_after_surrogate_pair_emojis() {
        let dict = ensure_loaded(None);
        // 🚀 takes 2 UTF-16 code units (4 UTF-8 bytes, 1 char).
        let text = "🚀 This is an test.";
        let lints = lint_with_dictionary(text, Dialect::American, dict, None);
        let an_lint = lints.iter().find(|l| l.original == "an").expect("expected 'an' lint");
        let utf16: Vec<u16> = text.encode_utf16().collect();
        let sliced = String::from_utf16(&utf16[an_lint.start..an_lint.end]).unwrap();
        assert_eq!(sliced, "an");
    }

    #[test]
    fn repairs_ocr_split_words_without_touching_paths_or_valid_phrases() {
        assert_eq!(
            repair_ocr_split_words("Picking good ones is challe nging."),
            "Picking good ones is challenging."
        );
        assert_eq!(
            repair_ocr_split_words("source /cvmfs/cms.cern.ch/"),
            "source /cvmfs/cms.cern.ch/"
        );
        assert_eq!(
            repair_ocr_split_words("This is a good day."),
            "This is a good day."
        );
    }
}
