//! Stage 1 Media Engine: Pluggable decoder trait, memory-bounded LRU frame cache,
//! background Proxy Media registry, and segment-level Smart Render Cache.

use crate::time::{FrameRate, RationalTime};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;

/// Playback preview downscale factor (matches DaVinci Resolve's Timeline Proxy Resolution).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackResolution {
    Full,
    Half,
    Quarter,
}

impl PlaybackResolution {
    pub fn divisor(self) -> u32 {
        match self {
            PlaybackResolution::Full => 1,
            PlaybackResolution::Half => 2,
            PlaybackResolution::Quarter => 4,
        }
    }

    pub fn scale_dims(self, width: u32, height: u32) -> (u32, u32) {
        let d = self.divisor();
        // Keep even dimensions for YUV/hardware video pipelines.
        let w = ((width / d).max(2) / 2) * 2;
        let h = ((height / d).max(2) / 2) * 2;
        (w, h)
    }
}

impl Default for PlaybackResolution {
    fn default() -> Self {
        Self::Full
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProxyQuality {
    Quarter360p,
    Half540p,
    Edit720p,
    ProResProxy1080p,
}

impl Default for ProxyQuality {
    fn default() -> Self {
        Self::Edit720p
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ProxyState {
    None,
    Queued { quality: ProxyQuality },
    Building { quality: ProxyQuality, progress: f32 },
    Ready { quality: ProxyQuality, proxy_path: String },
    Failed { reason: String },
}

/// Metadata describing a decoded video frame (pixel payload or GPU texture handle attaches in Stage 2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedFrameMeta {
    pub asset_key: String,
    pub frame_index: i64,
    pub pts: RationalTime,
    pub width: u32,
    pub height: u32,
    pub resolution: PlaybackResolution,
    pub byte_size: usize,
    pub is_proxy: bool,
}

/// Pluggable hardware/software media decoder contract.
/// Stage 1+ implementations plug in OS-native decoders (MediaFoundation/VideoToolbox) and
/// dynamically-loaded LGPL `libav*` without contaminating Briefcast's MIT binary.
pub trait MediaDecoder: Send {
    fn source_path(&self) -> &str;
    fn frame_rate(&self) -> FrameRate;
    fn seek_to(&mut self, pts: RationalTime) -> Result<(), String>;
    fn decode_next_meta(&mut self) -> Result<Option<DecodedFrameMeta>, String>;
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FrameCacheKey {
    pub asset_key: String,
    pub frame_index: i64,
    pub resolution: PlaybackResolution,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameCacheStats {
    pub entries: usize,
    pub used_bytes: usize,
    pub budget_bytes: usize,
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
}

/// Cached decoded frame entry: metadata + optional encoded/raw frame bytes.
#[derive(Debug, Clone)]
pub struct CachedFrame {
    pub meta: DecodedFrameMeta,
    pub payload: Vec<u8>,
}

/// Memory-bounded LRU frame cache for zero-stall scrubbing and multi-track playback.
pub struct FrameCache {
    budget_bytes: usize,
    used_bytes: usize,
    entries: HashMap<FrameCacheKey, CachedFrame>,
    lru_order: VecDeque<FrameCacheKey>,
    hits: u64,
    misses: u64,
    evictions: u64,
}

impl FrameCache {
    pub fn new(budget_bytes: usize) -> Self {
        Self {
            budget_bytes: budget_bytes.max(1024 * 1024),
            used_bytes: 0,
            entries: HashMap::new(),
            lru_order: VecDeque::new(),
            hits: 0,
            misses: 0,
            evictions: 0,
        }
    }

    pub fn insert(&mut self, meta: DecodedFrameMeta) {
        self.insert_with_payload(meta, Vec::new());
    }

    pub fn insert_with_payload(&mut self, mut meta: DecodedFrameMeta, payload: Vec<u8>) {
        if !payload.is_empty() && meta.byte_size < payload.len() {
            meta.byte_size = payload.len();
        }
        let key = FrameCacheKey {
            asset_key: meta.asset_key.clone(),
            frame_index: meta.frame_index,
            resolution: meta.resolution,
        };
        if let Some(prev) = self.entries.remove(&key) {
            self.used_bytes = self.used_bytes.saturating_sub(prev.meta.byte_size);
            self.lru_order.retain(|k| k != &key);
        }
        while self.used_bytes.saturating_add(meta.byte_size) > self.budget_bytes {
            let Some(oldest) = self.lru_order.pop_front() else {
                break;
            };
            if let Some(evicted) = self.entries.remove(&oldest) {
                self.used_bytes = self.used_bytes.saturating_sub(evicted.meta.byte_size);
                self.evictions += 1;
            }
        }
        self.used_bytes = self.used_bytes.saturating_add(meta.byte_size);
        self.lru_order.push_back(key.clone());
        self.entries.insert(key, CachedFrame { meta, payload });
    }

    pub fn get(&mut self, key: &FrameCacheKey) -> Option<&DecodedFrameMeta> {
        self.get_entry(key).map(|entry| &entry.meta)
    }

    pub fn get_entry(&mut self, key: &FrameCacheKey) -> Option<&CachedFrame> {
        if self.entries.contains_key(key) {
            self.hits += 1;
            self.lru_order.retain(|k| k != key);
            self.lru_order.push_back(key.clone());
            self.entries.get(key)
        } else {
            self.misses += 1;
            None
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.lru_order.clear();
        self.used_bytes = 0;
    }

    pub fn stats(&self) -> FrameCacheStats {
        FrameCacheStats {
            entries: self.entries.len(),
            used_bytes: self.used_bytes,
            budget_bytes: self.budget_bytes,
            hits: self.hits,
            misses: self.misses,
            evictions: self.evictions,
        }
    }
}

/// Tracks proxy media availability across assets and chooses original vs. proxy path cleanly.
#[derive(Debug, Default)]
pub struct ProxyRegistry {
    pub prefer_proxies: bool,
    pub playback_resolution: PlaybackResolution,
    entries: HashMap<String, ProxyState>,
}

impl ProxyRegistry {
    fn normalize(path: &str) -> String {
        path.replace('\\', "/").trim().to_ascii_lowercase()
    }

    pub fn set_state(&mut self, source_path: &str, state: ProxyState) {
        self.entries.insert(Self::normalize(source_path), state);
    }

    pub fn get_state(&self, source_path: &str) -> ProxyState {
        self.entries
            .get(&Self::normalize(source_path))
            .cloned()
            .unwrap_or(ProxyState::None)
    }

    /// Returns the proxy path when `prefer_proxies` is enabled and a ready proxy exists;
    /// otherwise returns the original `source_path`.
    pub fn resolve_playback_path<'a>(&'a self, source_path: &'a str) -> &'a str {
        if self.prefer_proxies {
            if let Some(ProxyState::Ready { proxy_path, .. }) =
                self.entries.get(&Self::normalize(source_path))
            {
                return proxy_path.as_str();
            }
        }
        source_path
    }

    pub fn ready_count(&self) -> usize {
        self.entries
            .values()
            .filter(|s| matches!(s, ProxyState::Ready { .. }))
            .count()
    }
}

/// Segment-level Smart Render Cache entry (cached rendered span for heavy FX/stabilization/AI cutout).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderCacheSegment {
    pub timeline_id: String,
    pub start_ticks: i64,
    pub end_ticks: i64,
    pub graph_hash: String,
    pub cache_file: PathBuf,
    pub ready: bool,
}

#[derive(Debug, Default)]
pub struct SmartRenderCache {
    segments: HashMap<String, RenderCacheSegment>,
}

impl SmartRenderCache {
    pub fn put(&mut self, seg: RenderCacheSegment) {
        self.segments.insert(seg.graph_hash.clone(), seg);
    }

    pub fn lookup(&self, graph_hash: &str) -> Option<&RenderCacheSegment> {
        self.segments.get(graph_hash).filter(|s| s.ready)
    }

    pub fn invalidate_timeline(&mut self, timeline_id: &str) {
        self.segments.retain(|_, s| s.timeline_id != timeline_id);
    }

    pub fn count(&self) -> usize {
        self.segments.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_cache_evicts_lru_under_memory_budget() {
        let mut cache = FrameCache::new(2 * 1024 * 1024); // 2 MB budget
        for idx in 0..4 {
            cache.insert(DecodedFrameMeta {
                asset_key: "clip_a".into(),
                frame_index: idx,
                pts: RationalTime::from_ticks(idx * 1000),
                width: 1920,
                height: 1080,
                resolution: PlaybackResolution::Half,
                byte_size: 800 * 1024, // 800 KB each -> max 2 fit in 2 MB
                is_proxy: true,
            });
        }
        let stats = cache.stats();
        assert_eq!(stats.entries, 2);
        assert_eq!(stats.evictions, 2);
        assert!(stats.used_bytes <= stats.budget_bytes);

        // Frames 2 and 3 remain cached; frame 0 was evicted.
        assert!(cache
            .get(&FrameCacheKey {
                asset_key: "clip_a".into(),
                frame_index: 0,
                resolution: PlaybackResolution::Half,
            })
            .is_none());
        assert!(cache
            .get(&FrameCacheKey {
                asset_key: "clip_a".into(),
                frame_index: 3,
                resolution: PlaybackResolution::Half,
            })
            .is_some());
    }

    #[test]
    fn proxy_registry_switches_cleanly_between_proxy_and_original() {
        let mut reg = ProxyRegistry::default();
        reg.set_state(
            "C:\\Videos\\Clip.mov",
            ProxyState::Ready {
                quality: ProxyQuality::Edit720p,
                proxy_path: "C:\\Cache\\proxies\\clip_720p.mp4".into(),
            },
        );
        assert_eq!(reg.resolve_playback_path("c:/videos/clip.mov"), "c:/videos/clip.mov");
        reg.prefer_proxies = true;
        assert_eq!(
            reg.resolve_playback_path("c:/videos/clip.mov"),
            "C:\\Cache\\proxies\\clip_720p.mp4"
        );
    }
}
