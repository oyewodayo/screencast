//! Stage 3 Fairlight Audio Engine:
//! - Submix / Aux / VCA Bus Routing + Cross-Bus Sidechaining + 5.1 / 7.1 Channel Layouts
//! - Expanded DSP Rack (6-Band Parametric EQ, De-Esser, De-Reverb, Multiband Compressor,
//!   Convolution Reverb, Elastic Audio Retiming)
//! - Full Parameter Automation (Off / Read / Touch / Latch / Write)
//! - Cross-platform VST3 / CLAP / AU Plugin Discovery & Host Registry

use crate::time::RationalTime;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

pub mod native_engine;
pub use native_engine::{
    AudioTransportCommand, LoadedAudioClipInfo, MasterMeterSnapshot, NativeAudioEngine,
    NativeAudioStatus,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChannelLayout {
    Mono,
    Stereo,
    Surround51,
    Surround71,
}

impl ChannelLayout {
    pub fn channel_count(self) -> usize {
        match self {
            ChannelLayout::Mono => 1,
            ChannelLayout::Stereo => 2,
            ChannelLayout::Surround51 => 6,
            ChannelLayout::Surround71 => 8,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutomationMode {
    Off,
    Read,
    Touch,
    Latch,
    Write,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationPoint {
    pub time: RationalTime,
    pub value: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParameterAutomationLane {
    pub param_id: String,
    pub mode: AutomationMode,
    pub points: Vec<AutomationPoint>,
}

impl ParameterAutomationLane {
    pub fn sample_at(&self, t: RationalTime, default_val: f32) -> f32 {
        if self.mode == AutomationMode::Off || self.points.is_empty() {
            return default_val;
        }
        if t <= self.points[0].time {
            return self.points[0].value;
        }
        let last = self.points.len() - 1;
        if t >= self.points[last].time {
            return self.points[last].value;
        }
        for i in 0..last {
            let a = &self.points[i];
            let b = &self.points[i + 1];
            if t >= a.time && t <= b.time {
                let span = (b.time.ticks() - a.time.ticks()).max(1) as f64;
                let frac = ((t.ticks() - a.time.ticks()) as f64 / span).clamp(0.0, 1.0) as f32;
                return a.value + (b.value - a.value) * frac;
            }
        }
        default_val
    }

    pub fn write_point(&mut self, time: RationalTime, value: f32) {
        if let Some(existing) = self.points.iter_mut().find(|p| p.time == time) {
            existing.value = value;
        } else {
            self.points.push(AutomationPoint { time, value });
            self.points.sort_by_key(|p| p.time.ticks());
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EqBand {
    pub enabled: bool,
    pub kind: String, // "highpass" | "lowshelf" | "bell" | "highshelf" | "lowpass"
    pub freq_hz: f32,
    pub gain_db: f32,
    pub q: f32,
}

/// Fairlight-class 6-Band Parametric EQ.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParametricEq6 {
    pub bands: [EqBand; 6],
}

impl Default for ParametricEq6 {
    fn default() -> Self {
        Self {
            bands: [
                EqBand { enabled: false, kind: "highpass".into(), freq_hz: 80.0, gain_db: 0.0, q: 0.7 },
                EqBand { enabled: true, kind: "lowshelf".into(), freq_hz: 120.0, gain_db: 0.0, q: 0.8 },
                EqBand { enabled: true, kind: "bell".into(), freq_hz: 500.0, gain_db: 0.0, q: 1.0 },
                EqBand { enabled: true, kind: "bell".into(), freq_hz: 2000.0, gain_db: 0.0, q: 1.0 },
                EqBand { enabled: true, kind: "bell".into(), freq_hz: 5500.0, gain_db: 0.0, q: 1.2 },
                EqBand { enabled: true, kind: "highshelf".into(), freq_hz: 10000.0, gain_db: 0.0, q: 0.8 },
            ],
        }
    }
}

/// Expanded Fairlight DSP insert effect types.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "effect", rename_all = "camelCase")]
pub enum FairlightInsert {
    ParametricEq6(ParametricEq6),
    DeEsser {
        freq_hz: f32,
        threshold_db: f32,
        reduction_db: f32,
    },
    DeReverb {
        amount: f32, // 0..1
        tail_ms: f32,
    },
    MultibandCompressor {
        low_mid_hz: f32,
        mid_high_hz: f32,
        thresholds_db: [f32; 3],
        ratios: [f32; 3],
    },
    ConvolutionReverb {
        ir_name: String,
        wet_mix: f32,
        pre_delay_ms: f32,
    },
    ExternalPlugin {
        plugin_id: String,
        format: AudioPluginFormat,
        bypass: bool,
        state_b64: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuxSend {
    pub target_bus_id: String,
    pub level_db: f32,
    pub pre_fader: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidechainLink {
    pub key_bus_id: String,
    pub threshold_db: f32,
    pub ratio: f32,
    pub attack_ms: f32,
    pub release_ms: f32,
    pub max_reduction_db: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FairlightBus {
    pub id: String,
    pub name: String,
    pub layout: ChannelLayout,
    pub output_bus_id: Option<String>,
    pub gain_db: f32,
    pub muted: bool,
    pub solo: bool,
    pub sends: Vec<AuxSend>,
    pub sidechain: Option<SidechainLink>,
    pub inserts: Vec<FairlightInsert>,
}

/// Validates that bus routing forms an acyclic DAG (preventing audio feedback loops)
/// and returns topological mix order (leaves -> Master).
pub fn topological_bus_order(buses: &[FairlightBus]) -> Result<Vec<String>, String> {
    let by_id: HashMap<&str, &FairlightBus> = buses.iter().map(|b| (b.id.as_str(), b)).collect();
    let mut visited: HashMap<&str, u8> = HashMap::new(); // 1=visiting, 2=done
    let mut order = Vec::with_capacity(buses.len());

    fn dfs<'a>(
        id: &'a str,
        by_id: &HashMap<&'a str, &'a FairlightBus>,
        visited: &mut HashMap<&'a str, u8>,
        order: &mut Vec<String>,
    ) -> Result<(), String> {
        match visited.get(id).copied() {
            Some(2) => return Ok(()),
            Some(1) => return Err(format!("Audio bus routing cycle detected at {}", id)),
            _ => {}
        }
        visited.insert(id, 1);
        if let Some(bus) = by_id.get(id) {
            // Visit upstream buses feeding this bus first.
            for (other_id, other) in by_id {
                let feeds = other.output_bus_id.as_deref() == Some(id)
                    || other.sends.iter().any(|s| s.target_bus_id == id)
                    || bus.sidechain.as_ref().is_some_and(|sc| sc.key_bus_id == *other_id);
                if feeds {
                    dfs(other_id, by_id, visited, order)?;
                }
            }
        }
        visited.insert(id, 2);
        order.push(id.to_string());
        Ok(())
    }

    for b in buses {
        dfs(b.id.as_str(), &by_id, &mut visited, &mut order)?;
    }
    Ok(order)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioPluginFormat {
    Vst3,
    Clap,
    Au,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredAudioPlugin {
    pub id: String,
    pub name: String,
    pub format: AudioPluginFormat,
    pub path: String,
}

/// Scans standard OS directories for installed VST3, CLAP, and AU audio plugins (read-only,
/// zero native loading during scan so buggy third-party plugins can never crash Briefcast).
pub fn scan_system_audio_plugins() -> Vec<DiscoveredAudioPlugin> {
    let mut dirs: Vec<(PathBuf, AudioPluginFormat, &'static str)> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Ok(cf) = std::env::var("CommonProgramFiles") {
            dirs.push((PathBuf::from(&cf).join("VST3"), AudioPluginFormat::Vst3, "vst3"));
            dirs.push((PathBuf::from(&cf).join("CLAP"), AudioPluginFormat::Clap, "clap"));
        }
        if let Ok(la) = std::env::var("LOCALAPPDATA") {
            dirs.push((PathBuf::from(&la).join("Programs\\Common\\VST3"), AudioPluginFormat::Vst3, "vst3"));
            dirs.push((PathBuf::from(&la).join("Programs\\Common\\CLAP"), AudioPluginFormat::Clap, "clap"));
        }
    }

    #[cfg(target_os = "macos")]
    {
        dirs.push((PathBuf::from("/Library/Audio/Plug-Ins/VST3"), AudioPluginFormat::Vst3, "vst3"));
        dirs.push((PathBuf::from("/Library/Audio/Plug-Ins/CLAP"), AudioPluginFormat::Clap, "clap"));
        dirs.push((PathBuf::from("/Library/Audio/Plug-Ins/Components"), AudioPluginFormat::Au, "component"));
    }

    #[cfg(target_os = "linux")]
    {
        dirs.push((PathBuf::from("/usr/lib/vst3"), AudioPluginFormat::Vst3, "vst3"));
        dirs.push((PathBuf::from("/usr/lib/clap"), AudioPluginFormat::Clap, "clap"));
        if let Ok(home) = std::env::var("HOME") {
            dirs.push((PathBuf::from(&home).join(".vst3"), AudioPluginFormat::Vst3, "vst3"));
            dirs.push((PathBuf::from(&home).join(".clap"), AudioPluginFormat::Clap, "clap"));
        }
    }

    let mut found = Vec::new();
    for (dir, format, ext) in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let matches_ext = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case(ext));
            if !matches_ext {
                continue;
            }
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Unknown Plugin")
                .to_string();
            let path_str = path.to_string_lossy().to_string();
            found.push(DiscoveredAudioPlugin {
                id: format!("{:?}:{}", format, name).to_ascii_lowercase(),
                name,
                format,
                path: path_str,
            });
        }
    }
    found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bus_graph_orders_sidechain_and_submix_before_master_and_rejects_cycles() {
        let dialog = FairlightBus {
            id: "bus_dialog".into(),
            name: "Dialogue".into(),
            layout: ChannelLayout::Mono,
            output_bus_id: Some("bus_master".into()),
            gain_db: 0.0,
            muted: false,
            solo: false,
            sends: vec![],
            sidechain: None,
            inserts: vec![FairlightInsert::ParametricEq6(ParametricEq6::default())],
        };
        let music = FairlightBus {
            id: "bus_music".into(),
            name: "Music".into(),
            layout: ChannelLayout::Stereo,
            output_bus_id: Some("bus_master".into()),
            gain_db: -6.0,
            muted: false,
            solo: false,
            sends: vec![],
            sidechain: Some(SidechainLink {
                key_bus_id: "bus_dialog".into(),
                threshold_db: -24.0,
                ratio: 4.0,
                attack_ms: 15.0,
                release_ms: 300.0,
                max_reduction_db: 12.0,
            }),
            inserts: vec![],
        };
        let master = FairlightBus {
            id: "bus_master".into(),
            name: "Master".into(),
            layout: ChannelLayout::Surround51,
            output_bus_id: None,
            gain_db: 0.0,
            muted: false,
            solo: false,
            sends: vec![],
            sidechain: None,
            inserts: vec![],
        };

        let order = topological_bus_order(&[master.clone(), music.clone(), dialog.clone()]).unwrap();
        let pos = |id: &str| order.iter().position(|x| x == id).unwrap();
        assert!(pos("bus_dialog") < pos("bus_music"));
        assert!(pos("bus_music") < pos("bus_master"));

        // Introduce a cycle: master -> dialog -> master.
        let mut bad_master = master;
        bad_master.output_bus_id = Some("bus_dialog".into());
        assert!(topological_bus_order(&[bad_master, dialog]).is_err());
    }

    #[test]
    fn parameter_automation_interpolates_smoothly() {
        let mut lane = ParameterAutomationLane {
            param_id: "track.a1.pan".into(),
            mode: AutomationMode::Read,
            points: vec![],
        };
        lane.write_point(RationalTime::from_seconds(0.0), -1.0);
        lane.write_point(RationalTime::from_seconds(4.0), 1.0);
        assert!((lane.sample_at(RationalTime::from_seconds(2.0), 0.0) - 0.0).abs() < 1e-5);
        assert!((lane.sample_at(RationalTime::from_seconds(3.0), 0.0) - 0.5).abs() < 1e-5);
    }
}
