//! Native Child GPU Viewport Surface Lifecycle Coordinator.
//!
//! Synchronizes the physical-pixel bounding rect of the center video viewer in React
//! (`NativeViewportHost.tsx`) with `briefcast-engine`'s GPU swapchain surface, and hooks
//! into Briefcast's `services/main_window.rs` tray release/rebuild lifecycle so VRAM
//! swapchains are cleanly suspended when hidden to the tray and recreated on reopen.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale_factor: f64,
}

impl ViewportRect {
    pub fn physical_size(self) -> (u32, u32) {
        let scale = if self.scale_factor.is_finite() && self.scale_factor > 0.0 {
            self.scale_factor
        } else {
            1.0
        };
        let w = (self.width.max(0.0) * scale).round() as u32;
        let h = (self.height.max(0.0) * scale).round() as u32;
        (w.max(1), h.max(1))
    }

    pub fn is_valid(self) -> bool {
        self.width.is_finite() && self.height.is_finite() && self.width >= 2.0 && self.height >= 2.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ViewportLifecycle {
    Detached,
    Attached,
    SuspendedToTray,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportState {
    pub lifecycle: ViewportLifecycle,
    pub rect: ViewportRect,
    pub physical_width: u32,
    pub physical_height: u32,
    pub swapchain_generation: u64,
    pub backend: String,
}

impl Default for ViewportState {
    fn default() -> Self {
        Self {
            lifecycle: ViewportLifecycle::Detached,
            rect: ViewportRect::default(),
            physical_width: 1,
            physical_height: 1,
            swapchain_generation: 0,
            backend: default_platform_backend().to_string(),
        }
    }
}

fn default_platform_backend() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "wgpu-d3d12-directcomp"
    }
    #[cfg(target_os = "macos")]
    {
        "wgpu-metal-calayer"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        "wgpu-vulkan-subsurface"
    }
}

/// Manages viewport bounds, swapchain generation, and tray suspend/resume transitions.
#[derive(Default)]
pub struct ViewportCoordinator {
    state: ViewportState,
}

impl ViewportCoordinator {
    pub fn set_rect(&mut self, rect: ViewportRect) -> ViewportState {
        if !rect.is_valid() {
            self.state.lifecycle = ViewportLifecycle::Detached;
            return self.state.clone();
        }
        let (pw, ph) = rect.physical_size();
        let size_changed = pw != self.state.physical_width || ph != self.state.physical_height;
        let was_detached = self.state.lifecycle != ViewportLifecycle::Attached;
        self.state.rect = rect;
        self.state.physical_width = pw;
        self.state.physical_height = ph;
        self.state.lifecycle = ViewportLifecycle::Attached;
        if size_changed || was_detached {
            self.state.swapchain_generation += 1;
        }
        self.state.clone()
    }

    /// Called by `services/main_window.rs` when the main WebView is destroyed to the tray.
    pub fn suspend_to_tray(&mut self) -> ViewportState {
        if self.state.lifecycle == ViewportLifecycle::Attached {
            self.state.lifecycle = ViewportLifecycle::SuspendedToTray;
        }
        self.state.clone()
    }

    /// Called when the main WebView is rebuilt from the tray.
    pub fn resume_from_tray(&mut self) -> ViewportState {
        if self.state.lifecycle == ViewportLifecycle::SuspendedToTray && self.state.rect.is_valid() {
            self.state.lifecycle = ViewportLifecycle::Attached;
            self.state.swapchain_generation += 1;
        }
        self.state.clone()
    }

    pub fn detach(&mut self) -> ViewportState {
        self.state.lifecycle = ViewportLifecycle::Detached;
        self.state.clone()
    }

    pub fn state(&self) -> ViewportState {
        self.state.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewport_tracks_dpi_resize_and_tray_suspend_resume() {
        let mut vc = ViewportCoordinator::default();
        let s1 = vc.set_rect(ViewportRect {
            x: 300.0,
            y: 64.0,
            width: 960.0,
            height: 540.0,
            scale_factor: 1.5,
        });
        assert_eq!(s1.lifecycle, ViewportLifecycle::Attached);
        assert_eq!(s1.physical_width, 1440);
        assert_eq!(s1.physical_height, 810);
        assert_eq!(s1.swapchain_generation, 1);

        let s2 = vc.suspend_to_tray();
        assert_eq!(s2.lifecycle, ViewportLifecycle::SuspendedToTray);
        assert_eq!(s2.swapchain_generation, 1);

        let s3 = vc.resume_from_tray();
        assert_eq!(s3.lifecycle, ViewportLifecycle::Attached);
        assert_eq!(s3.swapchain_generation, 2);
    }
}
