// utils/audioFx.ts
//
// Pro Fairlight / DAW mixer channel effects:
//   - Clip / Channel Gain Trim (`gainDb`: -24..+24 dB)
//   - 3-band legacy EQ OR 6-band full Parametric EQ (`bands`: highpass, lowshelf, peaking,
//     highshelf, lowpass, notch) — RBJ double-precision biquads matched sample-for-sample to FFmpeg
//   - Broadcast De-Esser (`deesser`: 4-10 kHz vocal sibilance control)
//   - Compressor (`compressor`: RMS detection, Hermite soft knee, makeup gain)
//   - Studio Reverb (`reverb`: Room / Studio / Plate / Hall with mix, decay, damping)
//   - Stereo Width (`width`: 0 = Mono .. 1 = Stereo .. 2 = Wide, exact Mid-Side matrix)
//   - Balance / Pan (`pan`: -1 L .. +1 R)
//
// Both the live preview AudioWorklet (`public/audio-worklets/track-fx-processor.js`) and the
// FFmpeg export filter builder (`src-tauri/src/services/audio_fx.rs`) run identical parameters
// and clamping so preview and exported audio match accurately.

import type { AudioOverlay } from "./videoEditTypes";

export type ParametricBandType = "highpass" | "lowshelf" | "peaking" | "highshelf" | "lowpass" | "notch";

export interface ParametricEqBand {
  id: string;
  type: ParametricBandType;
  /** Frequency in Hz (20..20000). */
  freq: number;
  /** Gain in dB (-24..+24; ignored by highpass/lowpass/notch). */
  gain: number;
  /** Quality factor Q (0.1..10). */
  q: number;
  enabled: boolean;
}

export interface AudioEq {
  // Legacy 3-band gains in dB (-12..12 in the UI). Used when `bands` is absent.
  low: number;
  mid: number;
  high: number;
  // The middle band's centre (Hz) and width (Q).
  midFreq: number;
  midQ: number;
  // Pro 6-band Parametric EQ (when present and non-empty, supersedes legacy 3-band fields).
  bands?: ParametricEqBand[];
}

export interface AudioCompressor {
  threshold: number; // dBFS
  ratio: number; // n:1
  attack: number; // ms
  release: number; // ms
  makeup: number; // dB
  knee: number; // dB
}

export interface AudioDeEsser {
  enabled: boolean;
  /** Center sibilance frequency in Hz (4000..10000, default 6500). */
  freqHz: number;
  /** Reduction intensity (0..1, default 0.45). */
  amount: number;
}

export type ReverbPresetId = "room" | "studio" | "plate" | "hall";

export interface AudioReverb {
  enabled: boolean;
  preset: ReverbPresetId;
  /** Wet/dry blend (0..1, default 0.18). */
  mix: number;
  /** Decay time in seconds (0.2..4.0). */
  decay: number;
  /** High-frequency absorption (0..1, default 0.45). */
  damping: number;
}

export interface AudioFx {
  /** Independent channel/clip gain trim in dB (-24..+24). */
  gainDb?: number;
  eq?: AudioEq;
  deesser?: AudioDeEsser;
  compressor?: AudioCompressor;
  reverb?: AudioReverb;
  /** Mid-Side stereo width: 0 = Mono, 1 = Natural Stereo, 2 = Wide. */
  width?: number;
  // -1 (left) .. 1 (right). Undefined = centred.
  pan?: number;
}

export const LOW_SHELF_HZ = 100;
export const HIGH_SHELF_HZ = 8000;

export const FLAT_EQ: AudioEq = { low: 0, mid: 0, high: 0, midFreq: 1000, midQ: 1 };

export const DEFAULT_DEESSER: AudioDeEsser = {
  enabled: false,
  freqHz: 6500,
  amount: 0.45,
};

export const REVERB_PRESETS: Record<ReverbPresetId, { label: string; hint: string; decay: number; damping: number; defaultMix: number }> = {
  room: { label: "Room", hint: "Tight natural vocal room ambience", decay: 0.55, damping: 0.55, defaultMix: 0.14 },
  studio: { label: "Studio", hint: "Warm acoustic studio booth space", decay: 0.95, damping: 0.45, defaultMix: 0.18 },
  plate: { label: "Plate", hint: "Silky bright vocal & snare plate", decay: 1.55, damping: 0.28, defaultMix: 0.22 },
  hall: { label: "Hall", hint: "Expansive cinematic concert hall", decay: 2.6, damping: 0.35, defaultMix: 0.28 },
};

export const DEFAULT_REVERB: AudioReverb = {
  enabled: false,
  preset: "studio",
  mix: 0.18,
  decay: 0.95,
  damping: 0.45,
};

export function createDefaultParametricBands(fromLegacy?: AudioEq): ParametricEqBand[] {
  return [
    { id: "b1", type: "highpass", freq: 80, gain: 0, q: 0.71, enabled: false },
    { id: "b2", type: "lowshelf", freq: 110, gain: fromLegacy?.low ?? 0, q: 1.0, enabled: true },
    { id: "b3", type: "peaking", freq: 380, gain: 0, q: 1.2, enabled: true },
    { id: "b4", type: "peaking", freq: fromLegacy?.midFreq ?? 2800, gain: fromLegacy?.mid ?? 0, q: fromLegacy?.midQ ?? 1.0, enabled: true },
    { id: "b5", type: "highshelf", freq: 8000, gain: fromLegacy?.high ?? 0, q: 1.0, enabled: true },
    { id: "b6", type: "lowpass", freq: 16000, gain: 0, q: 0.71, enabled: false },
  ];
}

export const EQ_PRESETS: { id: string; label: string; hint: string; eq: AudioEq }[] = [
  { id: "flat", label: "Flat", hint: "No change", eq: FLAT_EQ },
  {
    id: "voice",
    label: "Clear voice",
    hint: "Less boom, more presence - speech cuts through",
    eq: { low: -4, mid: 3, midFreq: 3000, midQ: 1, high: 2 },
  },
  {
    id: "warm",
    label: "Warm",
    hint: "Fuller low end, softer top",
    eq: { low: 3, mid: -1, midFreq: 400, midQ: 0.8, high: -2 },
  },
  {
    id: "bright",
    label: "Bright",
    hint: "More air and sparkle",
    eq: { low: 0, mid: 1, midFreq: 5000, midQ: 0.7, high: 4 },
  },
  {
    id: "bass",
    label: "Bass boost",
    hint: "Heavier low end for music",
    eq: { low: 6, mid: 0, midFreq: 1000, midQ: 1, high: 0 },
  },
  {
    id: "music-bed",
    label: "Music under voice",
    hint: "Carves a hole where speech sits so it doesn't fight the voice",
    eq: { low: 0, mid: -5, midFreq: 2500, midQ: 0.7, high: -1 },
  },
  {
    id: "phone",
    label: "Telephone",
    hint: "Thin, band-limited - for a call or flashback",
    eq: { low: -12, mid: 6, midFreq: 1500, midQ: 0.7, high: -12 },
  },
];

export const COMPRESSOR_PRESETS: { id: string; label: string; hint: string; comp: AudioCompressor }[] = [
  { id: "gentle", label: "Gentle", hint: "Evens out a voice without sounding processed", comp: { threshold: -24, ratio: 2, attack: 20, release: 250, makeup: 3, knee: 9 } },
  { id: "podcast", label: "Podcast", hint: "Steady, close, radio-style speech", comp: { threshold: -28, ratio: 4, attack: 10, release: 200, makeup: 8, knee: 6 } },
  { id: "punchy", label: "Punchy", hint: "Lets transients through - drums, music", comp: { threshold: -20, ratio: 3, attack: 40, release: 120, makeup: 4, knee: 6 } },
  { id: "limit", label: "Tame peaks", hint: "Only catches the loudest moments", comp: { threshold: -8, ratio: 12, attack: 1, release: 80, makeup: 0, knee: 3 } },
];

export interface VoiceChainPreset {
  id: string;
  label: string;
  hint: string;
  fx: AudioFx;
}

/** 1-Click Broadcast & Cinema Voice Channel Presets (Parametric EQ + De-Esser + Compressor). */
export const VOICE_CHAIN_PRESETS: VoiceChainPreset[] = [
  {
    id: "broadcast-podcast",
    label: "Broadcast Podcast",
    hint: "80Hz HPF, warm 120Hz chest, de-mud 340Hz, crisp 3.2kHz presence, de-esser & 4:1 vocal comp",
    fx: {
      eq: {
        ...FLAT_EQ,
        bands: [
          { id: "b1", type: "highpass", freq: 80, gain: 0, q: 0.71, enabled: true },
          { id: "b2", type: "lowshelf", freq: 120, gain: 2.5, q: 1.0, enabled: true },
          { id: "b3", type: "peaking", freq: 340, gain: -3.0, q: 1.4, enabled: true },
          { id: "b4", type: "peaking", freq: 3200, gain: 3.0, q: 1.1, enabled: true },
          { id: "b5", type: "highshelf", freq: 9500, gain: 2.0, q: 1.0, enabled: true },
          { id: "b6", type: "lowpass", freq: 16500, gain: 0, q: 0.71, enabled: false },
        ],
      },
      deesser: { enabled: true, freqHz: 6800, amount: 0.45 },
      compressor: { threshold: -26, ratio: 3.5, attack: 10, release: 180, makeup: 6, knee: 6 },
    },
  },
  {
    id: "warm-cinema",
    label: "Cinema Voiceover",
    hint: "Rich movie-trailer chest warmth, silky top air, smooth 3:1 compression & subtle studio room",
    fx: {
      eq: {
        ...FLAT_EQ,
        bands: [
          { id: "b1", type: "highpass", freq: 65, gain: 0, q: 0.71, enabled: true },
          { id: "b2", type: "lowshelf", freq: 115, gain: 4.0, q: 1.0, enabled: true },
          { id: "b3", type: "peaking", freq: 420, gain: -2.0, q: 1.2, enabled: true },
          { id: "b4", type: "peaking", freq: 2600, gain: 2.0, q: 1.0, enabled: true },
          { id: "b5", type: "highshelf", freq: 10000, gain: 2.5, q: 1.0, enabled: true },
          { id: "b6", type: "lowpass", freq: 16000, gain: 0, q: 0.71, enabled: false },
        ],
      },
      deesser: { enabled: true, freqHz: 6400, amount: 0.35 },
      compressor: { threshold: -24, ratio: 3, attack: 15, release: 220, makeup: 5, knee: 8 },
      reverb: { enabled: true, preset: "room", mix: 0.08, decay: 0.55, damping: 0.6 },
    },
  },
  {
    id: "clear-dialogue",
    label: "Clear Dialogue",
    hint: "Cuts rumble & room mud so speech stays crisp and intelligible over music",
    fx: {
      eq: {
        ...FLAT_EQ,
        bands: [
          { id: "b1", type: "highpass", freq: 95, gain: 0, q: 0.71, enabled: true },
          { id: "b2", type: "lowshelf", freq: 130, gain: -2.0, q: 1.0, enabled: true },
          { id: "b3", type: "peaking", freq: 380, gain: -3.5, q: 1.3, enabled: true },
          { id: "b4", type: "peaking", freq: 3500, gain: 3.5, q: 1.1, enabled: true },
          { id: "b5", type: "highshelf", freq: 8500, gain: 1.5, q: 1.0, enabled: true },
          { id: "b6", type: "lowpass", freq: 16000, gain: 0, q: 0.71, enabled: false },
        ],
      },
      deesser: { enabled: true, freqHz: 7000, amount: 0.4 },
      compressor: { threshold: -24, ratio: 2.5, attack: 16, release: 200, makeup: 4, knee: 8 },
    },
  },
  {
    id: "radio-announcer",
    label: "Radio / Host",
    hint: "Tight punchy broadcast host presence with strong level control",
    fx: {
      eq: {
        ...FLAT_EQ,
        bands: [
          { id: "b1", type: "highpass", freq: 90, gain: 0, q: 0.71, enabled: true },
          { id: "b2", type: "lowshelf", freq: 130, gain: 3.0, q: 1.0, enabled: true },
          { id: "b3", type: "peaking", freq: 450, gain: -3.5, q: 1.5, enabled: true },
          { id: "b4", type: "peaking", freq: 4200, gain: 4.0, q: 1.0, enabled: true },
          { id: "b5", type: "highshelf", freq: 9000, gain: 3.0, q: 1.0, enabled: true },
          { id: "b6", type: "lowpass", freq: 15000, gain: 0, q: 0.71, enabled: true },
        ],
      },
      deesser: { enabled: true, freqHz: 6500, amount: 0.55 },
      compressor: { threshold: -28, ratio: 4.5, attack: 8, release: 160, makeup: 8, knee: 5 },
    },
  },
];

export const DEFAULT_COMPRESSOR = COMPRESSOR_PRESETS[0].comp;

const near = (a: number | undefined, b: number) => Math.abs((a ?? b) - b) < 1e-6;

export const isParametricBandActive = (b: ParametricEqBand): boolean => {
  if (!b.enabled) return false;
  if (b.type === "highpass" || b.type === "lowpass" || b.type === "notch") return true;
  return Math.abs(b.gain) > 1e-4;
};

export const isFlatEq = (eq: AudioEq | undefined): boolean => {
  if (!eq) return true;
  if (eq.bands && eq.bands.length > 0) {
    return !eq.bands.some(isParametricBandActive);
  }
  return near(eq.low, 0) && near(eq.mid, 0) && near(eq.high, 0);
};

// True when the effects would change nothing - the preview then skips its worklet, the export its filters.
export const isNeutralFx = (fx: AudioFx | undefined): boolean =>
  !fx ||
  (near(fx.gainDb, 0) &&
    isFlatEq(fx.eq) &&
    !(fx.deesser?.enabled && fx.deesser.amount > 1e-4) &&
    !fx.compressor &&
    !(fx.reverb?.enabled && fx.reverb.mix > 1e-4) &&
    near(fx.width, 1) &&
    near(fx.pan, 0));

// What export_trimmed_video takes (services/audio_fx.rs AudioFxSpec), or null for nothing to do.
export function fxForExport(fx: AudioFx | undefined): AudioFx | null {
  if (!fx || isNeutralFx(fx)) return null;
  return {
    ...(!near(fx.gainDb, 0) ? { gainDb: fx.gainDb } : {}),
    ...(fx.eq && !isFlatEq(fx.eq) ? { eq: fx.eq } : {}),
    ...(fx.deesser?.enabled && fx.deesser.amount > 1e-4 ? { deesser: fx.deesser } : {}),
    ...(fx.compressor ? { compressor: fx.compressor } : {}),
    ...(fx.reverb?.enabled && fx.reverb.mix > 1e-4 ? { reverb: fx.reverb } : {}),
    ...(!near(fx.width, 1) ? { width: fx.width } : {}),
    ...(!near(fx.pan, 0) ? { pan: fx.pan } : {}),
  };
}

// Drops neutral parts so a reset strip stores nothing.
export function tidyFx(fx: AudioFx | undefined): AudioFx | undefined {
  return fxForExport(fx) ?? undefined;
}

export const presetMatching = <T extends { id: string }>(
  presets: (T & { eq?: AudioEq; comp?: AudioCompressor })[],
  value: AudioEq | AudioCompressor | undefined
): string | null => {
  if (!value) return null;
  const same = (a: object, b: object) =>
    Object.entries(a).every(([k, v]) =>
      typeof v === "number" ? near((b as Record<string, number>)[k], v) : true
    );
  return presets.find((p) => same((p.eq ?? p.comp) as object, value))?.id ?? null;
};

// The magnitude response of the EQ (legacy 3-band or full parametric bands) in dB at `freqs` -
// the exact RBJ biquads the worklet and FFmpeg run, for drawing the curve over the live spectrum.
export function eqResponseDb(eq: AudioEq, freqs: number[], sampleRate = 48000): number[] {
  const coeffs =
    eq.bands && eq.bands.length > 0
      ? eq.bands
          .filter(isParametricBandActive)
          .map((b) => biquad(b.type, b.freq, b.gain, b.q, sampleRate))
      : [
          biquad("lowshelf", LOW_SHELF_HZ, eq.low, 1, sampleRate),
          biquad("peaking", eq.midFreq, eq.mid, eq.midQ, sampleRate),
          biquad("highshelf", HIGH_SHELF_HZ, eq.high, 1, sampleRate),
        ];

  return freqs.map((f) => {
    const w = (2 * Math.PI * f) / sampleRate;
    const cos1 = Math.cos(w);
    const cos2 = Math.cos(2 * w);
    let db = 0;
    for (const c of coeffs) {
      const num =
        c.b0 * c.b0 +
        c.b1 * c.b1 +
        c.b2 * c.b2 +
        2 * (c.b0 * c.b1 + c.b1 * c.b2) * cos1 +
        2 * c.b0 * c.b2 * cos2;
      const den =
        1 +
        c.a1 * c.a1 +
        c.a2 * c.a2 +
        2 * (c.a1 + c.a1 * c.a2) * cos1 +
        2 * c.a2 * cos2;
      db += 10 * Math.log10(Math.max(1e-12, num / den));
    }
    return db;
  });
}

function biquad(
  type: ParametricBandType,
  freq: number,
  gainDb: number,
  width: number,
  sampleRate: number
) {
  const f = Math.max(20, Math.min(sampleRate * 0.45, freq));
  const q = Math.max(0.1, Math.min(10, width));
  const A = Math.pow(10, Math.max(-24, Math.min(24, gainDb)) / 40);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;

  if (type === "highpass") {
    const alpha = sin / (2 * q);
    [b0, b1, b2, a0, a1, a2] = [
      (1 + cos) / 2,
      -(1 + cos),
      (1 + cos) / 2,
      1 + alpha,
      -2 * cos,
      1 - alpha,
    ];
  } else if (type === "lowpass") {
    const alpha = sin / (2 * q);
    [b0, b1, b2, a0, a1, a2] = [
      (1 - cos) / 2,
      1 - cos,
      (1 - cos) / 2,
      1 + alpha,
      -2 * cos,
      1 - alpha,
    ];
  } else if (type === "notch") {
    const alpha = sin / (2 * q);
    [b0, b1, b2, a0, a1, a2] = [1, -2 * cos, 1, 1 + alpha, -2 * cos, 1 - alpha];
  } else if (type === "peaking") {
    const alpha = sin / (2 * q);
    [b0, b1, b2, a0, a1, a2] = [
      1 + alpha * A,
      -2 * cos,
      1 - alpha * A,
      1 + alpha / A,
      -2 * cos,
      1 - alpha / A,
    ];
  } else {
    const alpha = (sin / 2) * Math.sqrt((A + 1 / A) * (1 / q - 1) + 2);
    const beta = 2 * Math.sqrt(A);
    if (type === "lowshelf") {
      [b0, b1, b2] = [
        A * (A + 1 - (A - 1) * cos + beta * alpha),
        2 * A * (A - 1 - (A + 1) * cos),
        A * (A + 1 - (A - 1) * cos - beta * alpha),
      ];
      [a0, a1, a2] = [
        A + 1 + (A - 1) * cos + beta * alpha,
        -2 * (A - 1 + (A + 1) * cos),
        A + 1 + (A - 1) * cos - beta * alpha,
      ];
    } else {
      [b0, b1, b2] = [
        A * (A + 1 + (A - 1) * cos + beta * alpha),
        -2 * A * (A - 1 + (A + 1) * cos),
        A * (A + 1 + (A - 1) * cos - beta * alpha),
      ];
      [a0, a1, a2] = [
        A + 1 - (A - 1) * cos + beta * alpha,
        2 * (A - 1 - (A + 1) * cos),
        A + 1 - (A - 1) * cos - beta * alpha,
      ];
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

// The compressor's static curve: output level (dB) for a steady input level (dB) - acompressor's
// gain computer with its knee, for drawing.
export function compressorCurveDb(c: AudioCompressor, inputDb: number): number {
  const thres = (Math.min(0, Math.max(-60.2, c.threshold)) * Math.LN10) / 20;
  const ratio = Math.min(20, Math.max(1, c.ratio));
  const knee = Math.min(8, Math.max(1, Math.pow(10, c.knee / 20)));
  const kneeStart = thres - Math.log(Math.sqrt(knee));
  const kneeStop = thres + Math.log(Math.sqrt(knee));
  const slope = (inputDb * Math.LN10) / 20;
  let out = slope;
  if (slope > kneeStart) {
    out = (slope - thres) / ratio + thres;
    if (knee > 1 && slope < kneeStop) {
      const compressedKneeStop = (kneeStop - thres) / ratio + thres;
      const width = kneeStop - kneeStart;
      const t = (slope - kneeStart) / width;
      const [p0, p1, m0, m1] = [kneeStart, compressedKneeStop, width, width / ratio];
      out =
        (2 * p0 + m0 - 2 * p1 + m1) * t * t * t +
        (-3 * p0 - 2 * m0 + 3 * p1 - m1) * t * t +
        m0 * t +
        p0;
    }
  }
  return (out * 20) / Math.LN10 + Math.min(36, Math.max(0, c.makeup));
}

// ---- Mixer channels --------------------------------------------------------------------------

export const audioChannelKey = (o: Pick<AudioOverlay, "label" | "src" | "library">): string =>
  o.label ? `label:${o.label}` : `src:${o.src}`;

export const fileStem = (path: string): string =>
  (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, "");

export const audioChannelName = (o: Pick<AudioOverlay, "label" | "src" | "library">): string =>
  o.label ?? o.library?.title ?? fileStem(o.src);

export const linearToDb = (v: number): number => (v > 0 ? 20 * Math.log10(v) : -Infinity);
