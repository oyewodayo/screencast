//! GPU VRAM Texture Pool & Budget Manager.
//!
//! Prevents per-frame GPU texture allocations and VRAM leaks across multi-hour editing
//! sessions by bucketing allocations by `(width, height, TextureFormat)`, recycling via
//! frame epochs, and enforcing a strict configurable VRAM byte cap with LRU eviction.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextureFormat {
    Rgba8Unorm,
    Rgba16Float,
    Rgba32Float,
    R8Unorm,
    R16Float,
}

impl TextureFormat {
    pub fn bytes_per_pixel(self) -> usize {
        match self {
            TextureFormat::Rgba8Unorm => 4,
            TextureFormat::Rgba16Float => 8,
            TextureFormat::Rgba32Float => 16,
            TextureFormat::R8Unorm => 1,
            TextureFormat::R16Float => 2,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextureKey {
    pub width: u32,
    pub height: u32,
    pub format: TextureFormat,
}

impl TextureKey {
    pub fn byte_size(self) -> usize {
        (self.width as usize)
            .saturating_mul(self.height as usize)
            .saturating_mul(self.format.bytes_per_pixel())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct TextureHandle(pub u64);

#[derive(Debug, Clone)]
struct PooledSlot {
    handle: TextureHandle,
    key: TextureKey,
    in_use: bool,
    last_used_epoch: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VramPoolStats {
    pub budget_bytes: usize,
    pub allocated_bytes: usize,
    pub active_textures: usize,
    pub idle_textures: usize,
    pub reuse_hits: u64,
    pub allocations: u64,
    pub evictions: u64,
    pub current_epoch: u64,
}

/// Bucketed VRAM texture allocator tracking real GPU resource lifetimes.
pub struct VramTexturePool {
    budget_bytes: usize,
    allocated_bytes: usize,
    next_handle: u64,
    epoch: u64,
    slots: HashMap<TextureHandle, PooledSlot>,
    reuse_hits: u64,
    allocations: u64,
    evictions: u64,
}

impl VramTexturePool {
    /// Default VRAM budget: 1 GB (configurable up to 50% of dedicated VRAM).
    pub fn new(budget_bytes: usize) -> Self {
        Self {
            budget_bytes: budget_bytes.max(16 * 1024 * 1024),
            allocated_bytes: 0,
            next_handle: 1,
            epoch: 0,
            slots: HashMap::new(),
            reuse_hits: 0,
            allocations: 0,
            evictions: 0,
        }
    }

    pub fn begin_frame(&mut self) {
        self.epoch += 1;
    }

    /// Acquire a GPU texture matching `key` (reusing an idle pooled slot when available).
    pub fn acquire(&mut self, key: TextureKey) -> Result<TextureHandle, String> {
        if let Some(handle) = self
            .slots
            .values()
            .find(|s| !s.in_use && s.key == key)
            .map(|s| s.handle)
        {
            if let Some(slot) = self.slots.get_mut(&handle) {
                slot.in_use = true;
                slot.last_used_epoch = self.epoch;
                self.reuse_hits += 1;
                return Ok(handle);
            }
        }

        let needed = key.byte_size();
        self.evict_idle_until_fits(needed);

        if self.allocated_bytes.saturating_add(needed) > self.budget_bytes {
            return Err(format!(
                "VRAM budget exceeded (need {} bytes, used {}/{})",
                needed, self.allocated_bytes, self.budget_bytes
            ));
        }

        let handle = TextureHandle(self.next_handle);
        self.next_handle += 1;
        self.allocated_bytes = self.allocated_bytes.saturating_add(needed);
        self.allocations += 1;
        self.slots.insert(
            handle,
            PooledSlot {
                handle,
                key,
                in_use: true,
                last_used_epoch: self.epoch,
            },
        );
        Ok(handle)
    }

    /// Return a texture to the idle pool at the end of a render pass.
    pub fn release(&mut self, handle: TextureHandle) {
        if let Some(slot) = self.slots.get_mut(&handle) {
            slot.in_use = false;
            slot.last_used_epoch = self.epoch;
        }
    }

    /// Drop all idle textures (called when releasing the main window to the tray).
    pub fn purge_idle(&mut self) {
        let idle: Vec<TextureHandle> = self
            .slots
            .values()
            .filter(|s| !s.in_use)
            .map(|s| s.handle)
            .collect();
        for h in idle {
            if let Some(slot) = self.slots.remove(&h) {
                self.allocated_bytes = self.allocated_bytes.saturating_sub(slot.key.byte_size());
                self.evictions += 1;
            }
        }
    }

    fn evict_idle_until_fits(&mut self, needed: usize) {
        while self.allocated_bytes.saturating_add(needed) > self.budget_bytes {
            let oldest_idle = self
                .slots
                .values()
                .filter(|s| !s.in_use)
                .min_by_key(|s| s.last_used_epoch)
                .map(|s| s.handle);
            let Some(h) = oldest_idle else {
                break;
            };
            if let Some(slot) = self.slots.remove(&h) {
                self.allocated_bytes = self.allocated_bytes.saturating_sub(slot.key.byte_size());
                self.evictions += 1;
            }
        }
    }

    pub fn stats(&self) -> VramPoolStats {
        let active = self.slots.values().filter(|s| s.in_use).count();
        VramPoolStats {
            budget_bytes: self.budget_bytes,
            allocated_bytes: self.allocated_bytes,
            active_textures: active,
            idle_textures: self.slots.len().saturating_sub(active),
            reuse_hits: self.reuse_hits,
            allocations: self.allocations,
            evictions: self.evictions,
            current_epoch: self.epoch,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuses_textures_across_frames_and_enforces_vram_budget() {
        let mut pool = VramTexturePool::new(24 * 1024 * 1024); // 24 MiB
        let key_1080 = TextureKey {
            width: 1920,
            height: 1080,
            format: TextureFormat::Rgba16Float, // ~15.8 MiB
        };

        pool.begin_frame();
        let h1 = pool.acquire(key_1080).unwrap();
        pool.release(h1);

        // Next frame reuses the exact same handle with zero new allocation.
        pool.begin_frame();
        let h2 = pool.acquire(key_1080).unwrap();
        assert_eq!(h1, h2);
        assert_eq!(pool.stats().reuse_hits, 1);
        assert_eq!(pool.stats().allocations, 1);

        // Second simultaneous 15.8 MiB texture exceeds 24 MiB budget while h2 is active.
        assert!(pool.acquire(key_1080).is_err());

        pool.release(h2);
        pool.purge_idle();
        assert_eq!(pool.stats().allocated_bytes, 0);
    }
}
