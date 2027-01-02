// utils/cutSoundPlayer.ts
//
// Plays the cut sounds (cutSounds.ts) in the editor's preview. A video can have 150+ cuts, so
// rather than an <audio> element per sound (each a media decoder - WebView2 runs only a few) OR
// scheduling all 150 future cues up-front on an independent AudioContext clock (which caused sounds
// to keep playing ahead whenever a clip swap stalled), cues are scheduled incrementally inside a
// tight lookahead horizon (`HORIZON_SEC`) that tracks the real picture clock and automatically
// freezes whenever the playhead/video stalls or buffers.
import { convertFileSrc } from "@tauri-apps/api/core";
import { builtinSfxFile } from "./builtinSfx";
import type { CutCue } from "./cutSounds";

// Only schedule cues within this lookahead horizon of the real playhead so a stalled/buffering
// clip can NEVER cause future cut sounds to fire while the image/playhead is frozen.
const HORIZON_SEC = 0.22;
// Re-anchor if the picture drifts from the audio clock by more than ~2 frames.
const RESYNC_SEC = 0.06;
// A jump this big is a seek: cancel playing sounds too and re-anchor cleanly.
const SEEK_SEC = 0.45;
// If the picture time hasn't advanced for this long while playing, hold future sounds until it moves.
const STALL_HOLD_MS = 90;
// Tiny scheduling slack so a cue right at `now` isn't scheduled in the past.
const START_SLACK_SEC = 0.015;
// Suppress re-triggering the exact same cue key within this window after it already started.
const DEDUPE_MS = 450;

export class CutSoundPlayer {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private buffers = new Map<string, Promise<AudioBuffer | null>>();
  private ready = new Map<string, AudioBuffer>();
  // Every queued sound and when it starts on the audio clock.
  private sources: { src: AudioBufferSourceNode; startsAt: number; key: string }[] = [];
  // Keys queued in the current playback horizon + wall-clock time recently started (prevents dupes).
  private queuedKeys = new Set<string>();
  private recentlyStarted = new Map<string, number>();
  // Where the queue was laid out from: this audio-clock time was this output time.
  private anchor: { ctx: number; out: number; cues: readonly CutCue[] } | null = null;
  private playing = false;
  private generation = 0;
  private volume = 1;
  private offChecks = 0;
  private lastNow = -1;
  private lastMovedAt = 0;
  private stalled = false;

  private context(): { ctx: AudioContext; out: GainNode } {
    if (!this.ctx || !this.out) {
      this.ctx = new AudioContext({ latencyHint: "interactive" });
      this.out = this.ctx.createGain();
      this.out.gain.value = this.volume;
      this.out.connect(this.ctx.destination);
    }
    return { ctx: this.ctx, out: this.out };
  }

  // Decodes a sound once (its file is made on first use - builtinSfxFile).
  private load(id: string): Promise<AudioBuffer | null> {
    let pending = this.buffers.get(id);
    if (!pending) {
      const { ctx } = this.context();
      pending = builtinSfxFile(id)
        .then((path) => fetch(convertFileSrc(path)))
        .then((r) => r.arrayBuffer())
        .then((bytes) => ctx.decodeAudioData(bytes))
        .then((buffer) => {
          this.ready.set(id, buffer);
          return buffer;
        })
        .catch((err) => {
          console.warn("Cut sound couldn't load:", id, err);
          this.buffers.delete(id);
          return null;
        });
      this.buffers.set(id, pending);
    }
    return pending;
  }

  // Gets every unique sound in `cues` ready, so the first play has nothing to wait for.
  preload(cues: readonly CutCue[]): void {
    for (const id of new Set(cues.map((c) => c.soundId))) void this.load(id);
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.out && this.ctx) this.out.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
  }

  // Starts (or re-anchors) windowed horizon scheduling from output time `now`.
  play(cues: readonly CutCue[], now: number, keepSounding = false): void {
    const sounding = keepSounding ? this.stopUnstarted() : (this.stop(), new Set<string>());
    this.playing = true;
    this.stalled = false;
    this.lastNow = now;
    this.lastMovedAt = performance.now();
    this.queuedKeys = new Set(sounding);
    const gen = ++this.generation;
    const { ctx } = this.context();
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    const t0 = ctx.currentTime + START_SLACK_SEC;
    this.anchor = { ctx: t0, out: now, cues };
    this.scheduleHorizon(cues, now, gen);
  }

  private scheduleHorizon(cues: readonly CutCue[], now: number, gen: number): void {
    const anchor = this.anchor;
    if (!anchor || !this.playing || this.generation !== gen) return;
    const horizonEnd = now + HORIZON_SEC;
    const wallNow = performance.now();

    for (const cue of cues) {
      if (cue.start > horizonEnd) continue;
      if (this.queuedKeys.has(cue.key)) continue;
      const lastFired = this.recentlyStarted.get(cue.key);
      if (lastFired !== undefined && wallNow - lastFired < DEDUPE_MS) continue;

      // Skip cues that have already passed well before `now`.
      const buffer = this.ready.get(cue.soundId);
      if (buffer && cue.start + buffer.duration <= now) continue;

      this.queuedKeys.add(cue.key);
      if (!buffer) {
        void this.load(cue.soundId).then((b) => {
          if (b && this.playing && this.generation === gen && this.anchor === anchor && !this.stalled) {
            this.queue(cue, b, anchor);
          } else {
            this.queuedKeys.delete(cue.key);
          }
        });
        continue;
      }
      this.queue(cue, buffer, anchor);
    }
  }

  private queue(cue: CutCue, buffer: AudioBuffer, anchor: { ctx: number; out: number }): void {
    const { ctx, out } = this.context();
    const at = anchor.ctx + (cue.start - anchor.out);
    const offset = Math.max(0, Math.max(ctx.currentTime, anchor.ctx) - at);
    if (offset >= buffer.duration) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(out);
    const startAt = at + offset;
    src.start(startAt, offset);
    this.recentlyStarted.set(cue.key, performance.now());
    const entry = { src, startsAt: startAt, key: cue.key };
    src.onended = () => {
      const i = this.sources.indexOf(entry);
      if (i >= 0) this.sources.splice(i, 1);
    };
    this.sources.push(entry);
  }

  // Cancels queued sounds that haven't started yet; returns the keys still sounding.
  private stopUnstarted(): Set<string> {
    const now = this.ctx?.currentTime ?? 0;
    const sounding = new Set<string>();
    this.sources = this.sources.filter((entry) => {
      if (entry.startsAt <= now + 0.005) {
        sounding.add(entry.key);
        return true;
      }
      entry.src.onended = null;
      try {
        entry.src.stop();
      } catch {
        // never started
      }
      entry.src.disconnect();
      this.queuedKeys.delete(entry.key);
      return false;
    });
    return sounding;
  }

  // Called every ~50 ms while playing:
  //   1. Holds/cancels unstarted cues whenever the picture/playhead is static or switching clips
  //      so cut sounds NEVER run away ahead while images aren't moving.
  //   2. Re-anchors tightly on any drift or seek.
  //   3. Advances the rolling 220 ms scheduling horizon strictly in lockstep with `now`.
  check(cues: readonly CutCue[], now: number, pictureAdvancing = true): void {
    if (!this.playing) return;
    const wallNow = performance.now();

    // Track whether the real playhead/video clock is actually moving.
    if (Math.abs(now - this.lastNow) >= 0.002) {
      this.lastNow = now;
      this.lastMovedAt = wallNow;
      if (this.stalled) {
        // Picture resumed moving after a clip-switch stall -> re-anchor cleanly at the real `now`.
        this.stalled = false;
        this.play(cues, now, true);
        return;
      }
    } else if (!pictureAdvancing || wallNow - this.lastMovedAt >= STALL_HOLD_MS) {
      // Playhead is static / clip is switching: cancel all pending future cues immediately!
      if (!this.stalled) {
        this.stalled = true;
        this.stopUnstarted();
      }
      return;
    }

    if (!this.anchor || !this.ctx) return this.play(cues, now);
    if (cues !== this.anchor.cues) return this.play(cues, now, true);

    const expectedOut = this.anchor.out + (this.ctx.currentTime - this.anchor.ctx);
    const drift = Math.abs(expectedOut - now);
    if (drift > SEEK_SEC) {
      // Deliberate seek -> clear dedupe & re-schedule from the new timestamp.
      this.offChecks = 0;
      this.recentlyStarted.clear();
      this.play(cues, now, false);
      return;
    }
    if (drift > RESYNC_SEC) {
      if (drift > 0.14 || ++this.offChecks >= 2) {
        this.offChecks = 0;
        this.play(cues, now, true);
        return;
      }
    } else {
      this.offChecks = 0;
    }

    // Advance rolling horizon as playback moves forward smoothly.
    this.scheduleHorizon(cues, now, this.generation);
  }

  stop(): void {
    this.playing = false;
    this.stalled = false;
    this.generation++;
    this.anchor = null;
    this.offChecks = 0;
    this.lastNow = -1;
    this.queuedKeys.clear();
    this.recentlyStarted.clear();
    for (const { src } of this.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // never started - nothing to stop
      }
      src.disconnect();
    }
    this.sources = [];
    if (this.ctx && this.ctx.state === "running") {
      void this.ctx.suspend().catch(() => {});
    }
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close();
    this.ctx = null;
    this.out = null;
    this.buffers.clear();
    this.ready.clear();
  }
}
