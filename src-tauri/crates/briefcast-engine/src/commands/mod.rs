//! Deterministic command system, pro NLE trim operations (Ripple, Roll, Slip, Slide,
//! 3-point Insert/Overwrite/Replace, Compound timelines), reversible Undo/Redo with
//! drag-coalescing, and crash-safe write-ahead log (WAL).

use crate::schema::legacy_v1::{migrate_v1_to_v2, LegacyVideoEditState};
use crate::schema::{
    new_id, now_timestamp, AudioBus, ItemPayload, ProjectSnapshot, ProjectV2, SpeedCurve,
    Timeline, TimelineMarker, Track, TrackItem, TrackKind, TrackRole, Transform2D,
    TransitionSpec,
};
use crate::time::{FrameRate, RationalTime, TimeRange};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_UNDO_ENTRIES: usize = 200;
const MERGE_WINDOW_MS: u64 = 700;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrimEdge {
    Start,
    End,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThreePointMode {
    Insert,
    Overwrite,
    Replace,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineCommand {
    // --- Tracks ---
    TrackAdd {
        kind: TrackKind,
        #[serde(default)]
        role: TrackRole,
        name: Option<String>,
    },
    TrackRemove {
        track_id: String,
    },
    TrackUpdate {
        track_id: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        muted: Option<bool>,
        #[serde(default)]
        solo: Option<bool>,
        #[serde(default)]
        locked: Option<bool>,
        #[serde(default)]
        hidden: Option<bool>,
        #[serde(default)]
        sync_lock: Option<bool>,
        #[serde(default)]
        auto_select: Option<bool>,
        #[serde(default)]
        volume_db: Option<f32>,
        #[serde(default)]
        pan: Option<f32>,
    },

    // --- Items & Basic Edits ---
    ItemAdd {
        track_id: String,
        item: TrackItem,
    },
    ItemDelete {
        item_ids: Vec<String>,
        #[serde(default)]
        ripple: bool,
    },
    ItemSplit {
        output_ticks: i64,
        #[serde(default)]
        item_ids: Option<Vec<String>>,
    },
    ItemMove {
        item_id: String,
        target_track_id: String,
        new_start_ticks: i64,
    },
    ItemSetTransitionIn {
        item_id: String,
        transition: Option<TransitionSpec>,
    },

    // --- Pro NLE Trim Modes (DaVinci Resolve Edit Page) ---
    /// Adjusts one edge of an item and shifts all downstream items on the track (and sync-locked tracks).
    TrimRipple {
        item_id: String,
        edge: TrimEdge,
        delta_ticks: i64,
    },
    /// Moves the edit point between two adjacent items without changing total timeline duration.
    TrimRoll {
        left_item_id: String,
        right_item_id: String,
        delta_ticks: i64,
    },
    /// Shifts `source_in` inside a clip while keeping its timeline start and duration fixed.
    TrimSlip {
        item_id: String,
        delta_ticks: i64,
    },
    /// Slides a clip left/right between adjacent neighbors, adjusting their out/in points to preserve total duration.
    TrimSlide {
        item_id: String,
        delta_ticks: i64,
    },
    /// 3-point editorial placement (Insert ripples downstream; Overwrite carves/replaces span; Replace swaps target).
    ThreePointEdit {
        mode: ThreePointMode,
        track_id: String,
        source_path: String,
        source_in_ticks: i64,
        duration_ticks: i64,
        timeline_in_ticks: i64,
    },

    // --- Multi-Timeline & Nested Compound Clips ---
    TimelineCreate {
        name: String,
        frame_rate: FrameRate,
        resolution: (u32, u32),
    },
    TimelineSetActive {
        timeline_id: String,
    },
    CompoundCreate {
        item_ids: Vec<String>,
        name: String,
    },

    // --- Markers & Snapshots ---
    MarkerAdd {
        time_ticks: i64,
        label: String,
        color: String,
    },
    MarkerDelete {
        id: String,
    },
    SnapshotSave {
        name: String,
    },
    SnapshotRestore {
        id: String,
    },

    // --- Audio Bus ---
    BusAdd {
        bus: AudioBus,
    },

    // --- Authoritative v1 Creative State Sync (persists full studio edits into WAL & Undo) ---
    ReplaceFromV1 {
        state: Box<LegacyVideoEditState>,
    },

    // --- History ---
    Undo,
    Redo,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchResult {
    pub revision: u64,
    pub can_undo: bool,
    pub can_redo: bool,
    pub active_timeline_id: String,
    pub duration_ticks: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone)]
struct UndoEntry {
    label: String,
    merge_key: Option<String>,
    timestamp_ms: u64,
    before: ProjectV2,
    after: ProjectV2,
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Append-only Write-Ahead Log record for crash recovery.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WalRecord {
    revision: u64,
    timestamp_ms: u64,
    command: EngineCommand,
}

/// Live in-memory editing session owning `ProjectV2`, undo/redo history, and optional WAL persistence.
pub struct EngineSession {
    pub session_id: String,
    pub project: ProjectV2,
    pub revision: u64,
    undo_stack: Vec<UndoEntry>,
    redo_stack: Vec<UndoEntry>,
    project_file: Option<PathBuf>,
    wal_file: Option<PathBuf>,
}

impl EngineSession {
    pub fn new(session_id: impl Into<String>, project: ProjectV2, project_file: Option<PathBuf>) -> Self {
        let wal_file = project_file.as_ref().map(|p| wal_path_for(p));
        Self {
            session_id: session_id.into(),
            project,
            revision: 0,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            project_file,
            wal_file,
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo_label(&self) -> Option<&str> {
        self.undo_stack.last().map(|e| e.label.as_str())
    }

    pub fn redo_label(&self) -> Option<&str> {
        self.redo_stack.last().map(|e| e.label.as_str())
    }

    pub fn project_file(&self) -> Option<&Path> {
        self.project_file.as_deref()
    }

    pub fn wal_file(&self) -> Option<&Path> {
        self.wal_file.as_deref()
    }

    /// Removes any pending WAL file on disk without altering the in-memory project.
    pub fn discard_wal(&self) -> Result<(), String> {
        if let Some(wal) = &self.wal_file {
            if wal.exists() {
                fs::remove_file(wal).map_err(|e| format!("Failed to discard WAL: {}", e))?;
            }
        }
        Ok(())
    }

    /// Replay any uncommitted WAL records on top of a loaded project (crash recovery).
    pub fn replay_wal_if_present(&mut self) -> Result<usize, String> {
        let Some(wal) = self.wal_file.clone() else {
            return Ok(0);
        };
        if !wal.exists() {
            return Ok(0);
        }
        let text = fs::read_to_string(&wal).map_err(|e| format!("Failed to read WAL: {}", e))?;
        let mut replayed = 0;
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(rec) = serde_json::from_str::<WalRecord>(trimmed) else {
                // Truncated tail line from a hard power loss — stop cleanly.
                break;
            };
            let _ = self.apply_without_wal(rec.command, None)?;
            replayed += 1;
        }
        Ok(replayed)
    }

    /// Atomically compact the current `ProjectV2` to disk and clear the WAL.
    pub fn compact_to_disk(&self) -> Result<(), String> {
        let Some(dest) = &self.project_file else {
            return Ok(());
        };
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create project directory: {}", e))?;
        }
        let tmp = dest.with_extension("v2.json.tmp");
        let bytes = serde_json::to_vec_pretty(&self.project)
            .map_err(|e| format!("Failed to serialize ProjectV2: {}", e))?;
        fs::write(&tmp, bytes).map_err(|e| format!("Failed to write temp project file: {}", e))?;
        // Windows rename fails if destination exists; remove destination right before rename if needed.
        if dest.exists() {
            let _ = fs::remove_file(dest);
        }
        fs::rename(&tmp, dest).map_err(|e| format!("Failed to commit project file: {}", e))?;
        if let Some(wal) = &self.wal_file {
            if wal.exists() {
                let _ = fs::remove_file(wal);
            }
        }
        Ok(())
    }

    pub fn dispatch(&mut self, command: EngineCommand, merge_key: Option<String>) -> Result<DispatchResult, String> {
        let cmd_for_wal = command.clone();
        let res = self.apply_without_wal(command, merge_key)?;
        self.append_wal(&cmd_for_wal)?;
        Ok(res)
    }

    fn append_wal(&self, command: &EngineCommand) -> Result<(), String> {
        let Some(wal) = &self.wal_file else {
            return Ok(());
        };
        if let Some(parent) = wal.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create WAL dir: {}", e))?;
        }
        let rec = WalRecord {
            revision: self.revision,
            timestamp_ms: unix_ms(),
            command: command.clone(),
        };
        let mut line = serde_json::to_string(&rec).map_err(|e| e.to_string())?;
        line.push('\n');
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(wal)
            .map_err(|e| format!("Failed to open WAL: {}", e))?;
        file.write_all(line.as_bytes())
            .map_err(|e| format!("Failed to write WAL: {}", e))?;
        Ok(())
    }

    fn apply_without_wal(
        &mut self,
        command: EngineCommand,
        merge_key: Option<String>,
    ) -> Result<DispatchResult, String> {
        match command {
            EngineCommand::Undo => {
                let entry = self.undo_stack.pop().ok_or_else(|| "Nothing to undo".to_string())?;
                self.project = entry.before.clone();
                self.redo_stack.push(entry);
                self.revision += 1;
                return Ok(self.result(None));
            }
            EngineCommand::Redo => {
                let entry = self.redo_stack.pop().ok_or_else(|| "Nothing to redo".to_string())?;
                self.project = entry.after.clone();
                self.undo_stack.push(entry);
                self.revision += 1;
                return Ok(self.result(None));
            }
            _ => {}
        }

        let before = self.project.clone();
        let label = command_label(&command).to_string();
        let data = execute_mutation(&mut self.project, command)?;
        self.project.updated_at = now_timestamp();
        self.revision += 1;

        let now = unix_ms();
        let merged = if let (Some(key), Some(last)) = (merge_key.as_ref(), self.undo_stack.last_mut()) {
            if last.merge_key.as_deref() == Some(key.as_str())
                && now.saturating_sub(last.timestamp_ms) <= MERGE_WINDOW_MS
            {
                last.after = self.project.clone();
                last.timestamp_ms = now;
                true
            } else {
                false
            }
        } else {
            false
        };

        if !merged {
            self.undo_stack.push(UndoEntry {
                label,
                merge_key,
                timestamp_ms: now,
                before,
                after: self.project.clone(),
            });
            if self.undo_stack.len() > MAX_UNDO_ENTRIES {
                let excess = self.undo_stack.len() - MAX_UNDO_ENTRIES;
                self.undo_stack.drain(0..excess);
            }
        }
        self.redo_stack.clear();

        Ok(self.result(data))
    }

    fn result(&self, data: Option<Value>) -> DispatchResult {
        let duration_ticks = self
            .project
            .active_timeline()
            .map(|tl| tl.duration().ticks())
            .unwrap_or(0);
        DispatchResult {
            revision: self.revision,
            can_undo: self.can_undo(),
            can_redo: self.can_redo(),
            active_timeline_id: self.project.active_timeline_id.clone(),
            duration_ticks,
            data,
        }
    }
}

fn command_label(cmd: &EngineCommand) -> &'static str {
    match cmd {
        EngineCommand::TrackAdd { .. } => "Add Track",
        EngineCommand::TrackRemove { .. } => "Remove Track",
        EngineCommand::TrackUpdate { .. } => "Update Track",
        EngineCommand::ItemAdd { .. } => "Add Item",
        EngineCommand::ItemDelete { ripple: true, .. } => "Ripple Delete",
        EngineCommand::ItemDelete { ripple: false, .. } => "Delete",
        EngineCommand::ItemSplit { .. } => "Split",
        EngineCommand::ItemMove { .. } => "Move Clip",
        EngineCommand::ItemSetTransitionIn { .. } => "Set Transition",
        EngineCommand::TrimRipple { .. } => "Ripple Trim",
        EngineCommand::TrimRoll { .. } => "Roll Trim",
        EngineCommand::TrimSlip { .. } => "Slip Trim",
        EngineCommand::TrimSlide { .. } => "Slide Trim",
        EngineCommand::ThreePointEdit { .. } => "3-Point Edit",
        EngineCommand::TimelineCreate { .. } => "Create Timeline",
        EngineCommand::TimelineSetActive { .. } => "Switch Timeline",
        EngineCommand::CompoundCreate { .. } => "Create Compound Clip",
        EngineCommand::MarkerAdd { .. } => "Add Marker",
        EngineCommand::MarkerDelete { .. } => "Delete Marker",
        EngineCommand::SnapshotSave { .. } => "Save Snapshot",
        EngineCommand::SnapshotRestore { .. } => "Restore Snapshot",
        EngineCommand::BusAdd { .. } => "Add Audio Bus",
        EngineCommand::ReplaceFromV1 { .. } => "Sync Studio Edit",
        EngineCommand::Undo => "Undo",
        EngineCommand::Redo => "Redo",
    }
}

pub fn wal_path_for(project_file: &Path) -> PathBuf {
    let mut name = project_file.as_os_str().to_os_string();
    name.push(".wal");
    PathBuf::from(name)
}

fn execute_mutation(project: &mut ProjectV2, cmd: EngineCommand) -> Result<Option<Value>, String> {
    match cmd {
        EngineCommand::TrackAdd { kind, role, name } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let list = match kind {
                TrackKind::Video => &mut tl.video_tracks,
                TrackKind::Audio => &mut tl.audio_tracks,
            };
            let idx = list.len() + 1;
            let prefix = if kind == TrackKind::Video { "v" } else { "a" };
            let id = new_id(prefix);
            let label = name.unwrap_or_else(|| format!("{}{}", prefix.to_ascii_uppercase(), idx));
            list.push(Track::new(id.clone(), label, kind, role));
            Ok(Some(serde_json::json!({ "trackId": id })))
        }

        EngineCommand::TrackRemove { track_id } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let before = tl.video_tracks.len() + tl.audio_tracks.len();
            tl.video_tracks.retain(|t| t.id != track_id);
            tl.audio_tracks.retain(|t| t.id != track_id);
            if tl.video_tracks.len() + tl.audio_tracks.len() == before {
                return Err(format!("Track not found: {}", track_id));
            }
            Ok(None)
        }

        EngineCommand::TrackUpdate {
            track_id,
            name,
            muted,
            solo,
            locked,
            hidden,
            sync_lock,
            auto_select,
            volume_db,
            pan,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let tr = tl
                .track_mut(&track_id)
                .ok_or_else(|| format!("Track not found: {}", track_id))?;
            if let Some(v) = name {
                tr.name = v;
            }
            if let Some(v) = muted {
                tr.muted = v;
            }
            if let Some(v) = solo {
                tr.solo = v;
            }
            if let Some(v) = locked {
                tr.locked = v;
            }
            if let Some(v) = hidden {
                tr.hidden = v;
            }
            if let Some(v) = sync_lock {
                tr.sync_lock = v;
            }
            if let Some(v) = auto_select {
                tr.auto_select = v;
            }
            if let Some(v) = volume_db {
                tr.volume_db = v;
            }
            if let Some(v) = pan {
                tr.pan = v.clamp(-1.0, 1.0);
            }
            Ok(None)
        }

        EngineCommand::ItemAdd { track_id, item } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let tr = tl
                .track_mut(&track_id)
                .ok_or_else(|| format!("Track not found: {}", track_id))?;
            if tr.locked {
                return Err(format!("Track {} is locked", track_id));
            }
            let id = item.id.clone();
            tr.items.push(item);
            tr.sort_items();
            Ok(Some(serde_json::json!({ "itemId": id })))
        }

        EngineCommand::ItemDelete { item_ids, ripple } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let mut removed_spans: Vec<(String, TimeRange)> = Vec::new();
            for tr in tl.all_tracks_mut() {
                if tr.locked {
                    continue;
                }
                for item in &tr.items {
                    if item_ids.contains(&item.id) {
                        removed_spans.push((tr.id.clone(), item.timeline_range));
                    }
                }
                tr.items.retain(|i| !item_ids.contains(&i.id));
            }
            if removed_spans.is_empty() {
                return Err("No matching items found to delete".to_string());
            }
            if ripple {
                // Sort latest-first so shifting earlier spans doesn't invalidate later cut points.
                removed_spans.sort_by(|a, b| b.1.start.cmp(&a.1.start));
                for (track_id, span) in removed_spans {
                    let delta = -span.duration.ticks();
                    shift_downstream(tl, &track_id, span.end(), delta);
                }
            }
            Ok(Some(serde_json::json!({ "deleted": item_ids.len() })))
        }

        EngineCommand::ItemSplit {
            output_ticks,
            item_ids,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let cut = RationalTime::from_ticks(output_ticks).quantize_to_frame(tl.frame_rate);
            let min_piece = RationalTime::from_frames(1, tl.frame_rate);
            let mut created_ids = Vec::new();

            for tr in tl.all_tracks_mut() {
                if tr.locked {
                    continue;
                }
                let mut additions = Vec::new();
                for item in &mut tr.items {
                    if let Some(filter) = &item_ids {
                        if !filter.contains(&item.id) {
                            continue;
                        }
                    }
                    if cut <= item.timeline_range.start + min_piece
                        || cut >= item.timeline_range.end() - min_piece
                    {
                        continue;
                    }
                    let left_dur = cut - item.timeline_range.start;
                    let right_dur = item.timeline_range.end() - cut;
                    let rate = item.speed.constant.clamp(0.05, 64.0);
                    let source_advance = RationalTime::from_ticks((left_dur.ticks() as f64 * rate).round() as i64);

                    let mut right = item.clone();
                    right.id = new_id("item");
                    right.timeline_range = TimeRange::new(cut, right_dur);
                    right.source_in = item.source_in + source_advance;
                    right.transition_in = None;

                    item.timeline_range.duration = left_dur;
                    item.transition_out = None;

                    created_ids.push(right.id.clone());
                    additions.push(right);
                }
                if !additions.is_empty() {
                    tr.items.extend(additions);
                    tr.sort_items();
                }
            }
            if created_ids.is_empty() {
                return Err("Playhead is not inside any splittable item".to_string());
            }
            Ok(Some(serde_json::json!({ "createdIds": created_ids })))
        }

        EngineCommand::ItemMove {
            item_id,
            target_track_id,
            new_start_ticks,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let new_start = RationalTime::from_ticks(new_start_ticks.max(0)).quantize_to_frame(tl.frame_rate);
            let mut extracted: Option<TrackItem> = None;
            for tr in tl.all_tracks_mut() {
                if let Some(pos) = tr.items.iter().position(|i| i.id == item_id) {
                    if tr.locked {
                        return Err(format!("Source track {} is locked", tr.id));
                    }
                    extracted = Some(tr.items.remove(pos));
                    break;
                }
            }
            let mut item = extracted.ok_or_else(|| format!("Item not found: {}", item_id))?;
            let target = tl
                .track_mut(&target_track_id)
                .ok_or_else(|| format!("Target track not found: {}", target_track_id))?;
            if target.locked {
                return Err(format!("Target track {} is locked", target_track_id));
            }
            item.timeline_range.start = new_start;
            target.items.push(item);
            target.sort_items();
            Ok(None)
        }

        EngineCommand::ItemSetTransitionIn {
            item_id,
            transition,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let item = find_item_mut(tl, &item_id)?;
            item.transition_in = transition;
            Ok(None)
        }

        EngineCommand::TrimRipple {
            item_id,
            edge,
            delta_ticks,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let fps = tl.frame_rate;
            let min_dur = RationalTime::from_frames(1, fps);
            let q_delta = RationalTime::from_ticks(delta_ticks).quantize_to_frame(fps);

            let (track_id, item_idx) = locate_item(tl, &item_id)?;
            let tr = tl.track_mut(&track_id).unwrap();
            if tr.locked {
                return Err(format!("Track {} is locked", track_id));
            }
            let item = &mut tr.items[item_idx];
            let old_end = item.timeline_range.end();
            let rate = item.speed.constant.clamp(0.05, 64.0);

            let ripple_shift = match edge {
                TrimEdge::End => {
                    let new_dur = (item.timeline_range.duration + q_delta).max(min_dur);
                    let actual_delta = new_dur - item.timeline_range.duration;
                    item.timeline_range.duration = new_dur;
                    actual_delta.ticks()
                }
                TrimEdge::Start => {
                    // Moving the in-point right shortens the clip and pulls downstream clips left.
                    let max_trim_in = item.timeline_range.duration - min_dur;
                    let max_extend_left = RationalTime::from_ticks(-(item.source_in.ticks() as f64 / rate).round() as i64);
                    let clamped = q_delta.max(max_extend_left).min(max_trim_in);
                    let src_shift = RationalTime::from_ticks((clamped.ticks() as f64 * rate).round() as i64);
                    item.source_in = (item.source_in + src_shift).clamp_non_negative();
                    item.timeline_range.duration -= clamped;
                    -clamped.ticks()
                }
            };

            if ripple_shift != 0 {
                shift_downstream(tl, &track_id, old_end, ripple_shift);
            }
            Ok(Some(serde_json::json!({ "rippleShiftTicks": ripple_shift })))
        }

        EngineCommand::TrimRoll {
            left_item_id,
            right_item_id,
            delta_ticks,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let fps = tl.frame_rate;
            let min_dur = RationalTime::from_frames(1, fps);
            let q_delta = RationalTime::from_ticks(delta_ticks).quantize_to_frame(fps);

            let (left_tid, left_idx) = locate_item(tl, &left_item_id)?;
            let (right_tid, right_idx) = locate_item(tl, &right_item_id)?;
            if left_tid != right_tid {
                return Err("Roll trim requires both items on the same track".to_string());
            }
            let tr = tl.track_mut(&left_tid).unwrap();
            if tr.locked {
                return Err(format!("Track {} is locked", left_tid));
            }
            let left_dur = tr.items[left_idx].timeline_range.duration;
            let right_dur = tr.items[right_idx].timeline_range.duration;
            let right_src_in = tr.items[right_idx].source_in;
            let right_rate = tr.items[right_idx].speed.constant.clamp(0.05, 64.0);

            let min_delta = (min_dur - left_dur).max(RationalTime::from_ticks(
                -(right_src_in.ticks() as f64 / right_rate).round() as i64,
            ));
            let max_delta = right_dur - min_dur;
            let clamped = q_delta.max(min_delta).min(max_delta);

            tr.items[left_idx].timeline_range.duration += clamped;
            tr.items[right_idx].timeline_range.start += clamped;
            tr.items[right_idx].timeline_range.duration -= clamped;
            let right_src_shift = RationalTime::from_ticks((clamped.ticks() as f64 * right_rate).round() as i64);
            tr.items[right_idx].source_in = (tr.items[right_idx].source_in + right_src_shift).clamp_non_negative();

            Ok(Some(serde_json::json!({ "appliedDeltaTicks": clamped.ticks() })))
        }

        EngineCommand::TrimSlip {
            item_id,
            delta_ticks,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let fps = tl.frame_rate;
            let q_delta = RationalTime::from_ticks(delta_ticks).quantize_to_frame(fps);
            let (tid, idx) = locate_item(tl, &item_id)?;
            let tr = tl.track_mut(&tid).unwrap();
            if tr.locked {
                return Err(format!("Track {} is locked", tid));
            }
            let item = &mut tr.items[idx];
            let next_in = (item.source_in + q_delta).clamp_non_negative();
            // Clamp against known source_duration if present.
            let max_in = match &item.payload {
                ItemPayload::MediaVideo { source_duration: Some(sd), .. }
                | ItemPayload::MediaAudio { source_duration: Some(sd), .. } => {
                    (*sd - item.source_span()).clamp_non_negative()
                }
                _ => next_in,
            };
            item.source_in = next_in.min(max_in);
            Ok(Some(serde_json::json!({ "sourceInTicks": item.source_in.ticks() })))
        }

        EngineCommand::TrimSlide {
            item_id,
            delta_ticks,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let fps = tl.frame_rate;
            let min_dur = RationalTime::from_frames(1, fps);
            let q_delta = RationalTime::from_ticks(delta_ticks).quantize_to_frame(fps);

            let (tid, idx) = locate_item(tl, &item_id)?;
            let tr = tl.track_mut(&tid).unwrap();
            if tr.locked {
                return Err(format!("Track {} is locked", tid));
            }
            let mut min_delta = -tr.items[idx].timeline_range.start;
            let mut max_delta = RationalTime::from_ticks(i64::MAX / 4);

            let has_prev = idx > 0
                && tr.items[idx - 1].timeline_range.end() == tr.items[idx].timeline_range.start;
            let has_next = idx + 1 < tr.items.len()
                && tr.items[idx].timeline_range.end() == tr.items[idx + 1].timeline_range.start;

            if has_prev {
                min_delta = min_delta.max(min_dur - tr.items[idx - 1].timeline_range.duration);
            }
            if has_next {
                let next_rate = tr.items[idx + 1].speed.constant.clamp(0.05, 64.0);
                let next_extend_left = RationalTime::from_ticks(
                    -(tr.items[idx + 1].source_in.ticks() as f64 / next_rate).round() as i64,
                );
                min_delta = min_delta.max(next_extend_left);
                max_delta = max_delta.min(tr.items[idx + 1].timeline_range.duration - min_dur);
            }

            let clamped = q_delta.max(min_delta).min(max_delta);
            if has_prev {
                tr.items[idx - 1].timeline_range.duration += clamped;
            }
            tr.items[idx].timeline_range.start += clamped;
            if has_next {
                let next_rate = tr.items[idx + 1].speed.constant.clamp(0.05, 64.0);
                let src_shift = RationalTime::from_ticks((clamped.ticks() as f64 * next_rate).round() as i64);
                tr.items[idx + 1].timeline_range.start += clamped;
                tr.items[idx + 1].timeline_range.duration -= clamped;
                tr.items[idx + 1].source_in = (tr.items[idx + 1].source_in + src_shift).clamp_non_negative();
            }

            Ok(Some(serde_json::json!({ "appliedDeltaTicks": clamped.ticks() })))
        }

        EngineCommand::ThreePointEdit {
            mode,
            track_id,
            source_path,
            source_in_ticks,
            duration_ticks,
            timeline_in_ticks,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let fps = tl.frame_rate;
            let start = RationalTime::from_ticks(timeline_in_ticks.max(0)).quantize_to_frame(fps);
            let dur = RationalTime::from_ticks(duration_ticks)
                .quantize_to_frame(fps)
                .max(RationalTime::from_frames(1, fps));
            let src_in = RationalTime::from_ticks(source_in_ticks.max(0));

            let tr_kind = tl
                .track(&track_id)
                .ok_or_else(|| format!("Track not found: {}", track_id))?
                .kind;

            let new_item_id = new_id("item");
            let payload = match tr_kind {
                TrackKind::Video => ItemPayload::MediaVideo {
                    source_path,
                    asset_id: None,
                    source_duration: None,
                    muted: false,
                    volume: 1.0,
                    flip_horizontal: false,
                    properties: None,
                },
                TrackKind::Audio => ItemPayload::MediaAudio {
                    source_path,
                    asset_id: None,
                    source_duration: None,
                    volume: 1.0,
                    muted: false,
                    fade_in: None,
                    fade_out: None,
                    label: None,
                    properties: None,
                },
            };

            let new_item = TrackItem {
                id: new_item_id.clone(),
                timeline_range: TimeRange::new(start, dur),
                source_in: src_in,
                speed: SpeedCurve::default(),
                transform: Transform2D::default(),
                link_group_id: None,
                group_id: None,
                group_name: None,
                transition_in: None,
                transition_out: None,
                keyframes_json: None,
                payload,
            };

            match mode {
                ThreePointMode::Insert => {
                    // Split any item straddling `start`, then ripple downstream by `dur`.
                    split_track_at(tl, &track_id, start)?;
                    shift_downstream(tl, &track_id, start, dur.ticks());
                    let tr = tl.track_mut(&track_id).unwrap();
                    tr.items.push(new_item);
                    tr.sort_items();
                }
                ThreePointMode::Overwrite => {
                    let span = TimeRange::new(start, dur);
                    carve_track_span(tl, &track_id, span)?;
                    let tr = tl.track_mut(&track_id).unwrap();
                    tr.items.push(new_item);
                    tr.sort_items();
                }
                ThreePointMode::Replace => {
                    let tr = tl
                        .track_mut(&track_id)
                        .ok_or_else(|| format!("Track not found: {}", track_id))?;
                    if tr.locked {
                        return Err(format!("Track {} is locked", track_id));
                    }
                    let target = tr
                        .items
                        .iter_mut()
                        .find(|i| i.timeline_range.contains(start))
                        .ok_or_else(|| "No clip under playhead to replace".to_string())?;
                    target.source_in = src_in;
                    target.payload = new_item.payload;
                    return Ok(Some(serde_json::json!({ "itemId": target.id })));
                }
            }
            Ok(Some(serde_json::json!({ "itemId": new_item_id })))
        }

        EngineCommand::TimelineCreate {
            name,
            frame_rate,
            resolution,
        } => {
            let tl = Timeline::new(name, frame_rate, resolution);
            let id = tl.id.clone();
            project.timelines.insert(id.clone(), tl);
            Ok(Some(serde_json::json!({ "timelineId": id })))
        }

        EngineCommand::TimelineSetActive { timeline_id } => {
            if !project.timelines.contains_key(&timeline_id) {
                return Err(format!("Timeline not found: {}", timeline_id));
            }
            project.active_timeline_id = timeline_id;
            Ok(None)
        }

        EngineCommand::CompoundCreate { item_ids, name } => {
            if item_ids.is_empty() {
                return Err("Select at least one item to create a compound clip".to_string());
            }
            let active_id = project.active_timeline_id.clone();
            let (fps, res) = {
                let tl = project
                    .timelines
                    .get(&active_id)
                    .ok_or_else(|| "No active timeline".to_string())?;
                (tl.frame_rate, tl.resolution)
            };

            let mut extracted: Vec<(TrackKind, TrackRole, TrackItem)> = Vec::new();
            let mut min_start = RationalTime::from_ticks(i64::MAX);
            let mut max_end = RationalTime::ZERO;
            let mut first_video_track_id: Option<String> = None;

            if let Some(tl) = project.timelines.get_mut(&active_id) {
                for tr in tl.all_tracks_mut() {
                    if tr.locked {
                        continue;
                    }
                    let mut i = 0;
                    while i < tr.items.len() {
                        if item_ids.contains(&tr.items[i].id) {
                            let item = tr.items.remove(i);
                            min_start = min_start.min(item.timeline_range.start);
                            max_end = max_end.max(item.timeline_range.end());
                            if tr.kind == TrackKind::Video && first_video_track_id.is_none() {
                                first_video_track_id = Some(tr.id.clone());
                            }
                            extracted.push((tr.kind, tr.role, item));
                        } else {
                            i += 1;
                        }
                    }
                }
            }

            if extracted.is_empty() {
                return Err("No matching unlocked items found for compound clip".to_string());
            }

            let mut nested = Timeline::new(name.clone(), fps, res);
            let nested_id = nested.id.clone();
            for (kind, _role, mut item) in extracted {
                item.timeline_range.start -= min_start;
                let target_list = match kind {
                    TrackKind::Video => &mut nested.video_tracks,
                    TrackKind::Audio => &mut nested.audio_tracks,
                };
                target_list[0].items.push(item);
            }
            for tr in nested.all_tracks_mut() {
                tr.sort_items();
            }

            let compound_item_id = new_id("cmp");
            let compound_item = TrackItem {
                id: compound_item_id.clone(),
                timeline_range: TimeRange::from_start_end(min_start, max_end),
                source_in: RationalTime::ZERO,
                speed: SpeedCurve::default(),
                transform: Transform2D::default(),
                link_group_id: None,
                group_id: None,
                group_name: Some(name.clone()),
                transition_in: None,
                transition_out: None,
                keyframes_json: None,
                payload: ItemPayload::CompoundTimeline {
                    timeline_id: nested_id.clone(),
                    name,
                },
            };

            project.timelines.insert(nested_id.clone(), nested);
            if let Some(tl) = project.timelines.get_mut(&active_id) {
                let target_id = first_video_track_id.unwrap_or_else(|| tl.video_tracks[0].id.clone());
                if let Some(tr) = tl.track_mut(&target_id) {
                    tr.items.push(compound_item);
                    tr.sort_items();
                }
            }

            Ok(Some(serde_json::json!({
                "compoundItemId": compound_item_id,
                "nestedTimelineId": nested_id,
            })))
        }

        EngineCommand::MarkerAdd {
            time_ticks,
            label,
            color,
        } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let id = new_id("mrk");
            tl.markers.push(TimelineMarker {
                id: id.clone(),
                time: RationalTime::from_ticks(time_ticks.max(0)),
                label,
                color,
            });
            tl.markers.sort_by_key(|m| m.time.ticks());
            Ok(Some(serde_json::json!({ "markerId": id })))
        }

        EngineCommand::MarkerDelete { id } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let before = tl.markers.len();
            tl.markers.retain(|m| m.id != id);
            if tl.markers.len() == before {
                return Err(format!("Marker not found: {}", id));
            }
            Ok(None)
        }

        EngineCommand::SnapshotSave { name } => {
            let tl = project
                .active_timeline()
                .ok_or_else(|| "No active timeline".to_string())?
                .clone();
            let id = new_id("snap");
            project.snapshots.insert(
                0,
                ProjectSnapshot {
                    id: id.clone(),
                    name,
                    created_at: now_timestamp(),
                    timeline: tl,
                },
            );
            project.snapshots.truncate(25);
            Ok(Some(serde_json::json!({ "snapshotId": id })))
        }

        EngineCommand::SnapshotRestore { id } => {
            let snap = project
                .snapshots
                .iter()
                .find(|s| s.id == id)
                .ok_or_else(|| format!("Snapshot not found: {}", id))?
                .timeline
                .clone();
            let active_id = project.active_timeline_id.clone();
            project.timelines.insert(active_id, snap);
            Ok(None)
        }

        EngineCommand::BusAdd { bus } => {
            let tl = project
                .active_timeline_mut()
                .ok_or_else(|| "No active timeline".to_string())?;
            let id = bus.id.clone();
            tl.audio_buses.push(bus);
            Ok(Some(serde_json::json!({ "busId": id })))
        }

        EngineCommand::ReplaceFromV1 { state } => {
            let (fps, res) = project
                .active_timeline()
                .map(|tl| (tl.frame_rate, tl.resolution))
                .unwrap_or((FrameRate::FPS_30, (1920, 1080)));
            let mut migrated = migrate_v1_to_v2(&state, project.name.clone(), fps, res);
            migrated.id = project.id.clone();
            migrated.created_at = project.created_at.clone();
            migrated.color_management = project.color_management.clone();
            if migrated.snapshots.is_empty() && !project.snapshots.is_empty() {
                migrated.snapshots = project.snapshots.clone();
            }
            *project = migrated;
            Ok(None)
        }

        EngineCommand::Undo | EngineCommand::Redo => unreachable!(),
    }
}

fn locate_item(tl: &Timeline, item_id: &str) -> Result<(String, usize), String> {
    for tr in tl.all_tracks() {
        if let Some(idx) = tr.items.iter().position(|i| i.id == item_id) {
            return Ok((tr.id.clone(), idx));
        }
    }
    Err(format!("Item not found: {}", item_id))
}

fn find_item_mut<'a>(tl: &'a mut Timeline, item_id: &str) -> Result<&'a mut TrackItem, String> {
    for tr in tl.all_tracks_mut() {
        if let Some(item) = tr.items.iter_mut().find(|i| i.id == item_id) {
            return Ok(item);
        }
    }
    Err(format!("Item not found: {}", item_id))
}

/// Shift all items starting at or after `from_time` on `source_track_id` (plus any other unlocked
/// sync-locked tracks) by `delta_ticks`.
fn shift_downstream(tl: &mut Timeline, source_track_id: &str, from_time: RationalTime, delta_ticks: i64) {
    let delta = RationalTime::from_ticks(delta_ticks);
    let source_sync_locked = tl.track(source_track_id).is_some_and(|t| t.sync_lock);
    for tr in tl.all_tracks_mut() {
        if tr.locked {
            continue;
        }
        let applies = tr.id == source_track_id || (source_sync_locked && tr.sync_lock);
        if !applies {
            continue;
        }
        for item in &mut tr.items {
            if item.timeline_range.start >= from_time {
                item.timeline_range.start = (item.timeline_range.start + delta).clamp_non_negative();
            }
        }
        tr.sort_items();
    }
}

fn split_track_at(tl: &mut Timeline, track_id: &str, at: RationalTime) -> Result<(), String> {
    let min_piece = RationalTime::from_frames(1, tl.frame_rate);
    let tr = tl
        .track_mut(track_id)
        .ok_or_else(|| format!("Track not found: {}", track_id))?;
    if tr.locked {
        return Err(format!("Track {} is locked", track_id));
    }
    let mut additions = Vec::new();
    for item in &mut tr.items {
        if at > item.timeline_range.start + min_piece && at < item.timeline_range.end() - min_piece {
            let left_dur = at - item.timeline_range.start;
            let right_dur = item.timeline_range.end() - at;
            let rate = item.speed.constant.clamp(0.05, 64.0);
            let src_adv = RationalTime::from_ticks((left_dur.ticks() as f64 * rate).round() as i64);

            let mut right = item.clone();
            right.id = new_id("item");
            right.timeline_range = TimeRange::new(at, right_dur);
            right.source_in = item.source_in + src_adv;
            right.transition_in = None;

            item.timeline_range.duration = left_dur;
            additions.push(right);
        }
    }
    tr.items.extend(additions);
    tr.sort_items();
    Ok(())
}

/// Remove or trim any portions of items overlapping `span` on `track_id` (used by Overwrite edit).
fn carve_track_span(tl: &mut Timeline, track_id: &str, span: TimeRange) -> Result<(), String> {
    let tr = tl
        .track_mut(track_id)
        .ok_or_else(|| format!("Track not found: {}", track_id))?;
    if tr.locked {
        return Err(format!("Track {} is locked", track_id));
    }
    let mut next_items = Vec::with_capacity(tr.items.len() + 1);
    for item in tr.items.drain(..) {
        if !item.timeline_range.overlaps(span) {
            next_items.push(item);
            continue;
        }
        let rate = item.speed.constant.clamp(0.05, 64.0);
        // Left remainder
        if item.timeline_range.start < span.start {
            let mut left = item.clone();
            left.timeline_range = TimeRange::from_start_end(item.timeline_range.start, span.start);
            next_items.push(left);
        }
        // Right remainder
        if item.timeline_range.end() > span.end() {
            let cut_offset = span.end() - item.timeline_range.start;
            let src_adv = RationalTime::from_ticks((cut_offset.ticks() as f64 * rate).round() as i64);
            let mut right = item.clone();
            right.id = if item.timeline_range.start < span.start {
                new_id("item")
            } else {
                item.id
            };
            right.timeline_range = TimeRange::from_start_end(span.end(), item.timeline_range.end());
            right.source_in = item.source_in + src_adv;
            next_items.push(right);
        }
    }
    tr.items = next_items;
    tr.sort_items();
    Ok(())
}
