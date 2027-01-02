// public/audio-worklets/track-fx-processor.js
//
// Pro Fairlight / DAW mixer channel DSP on the Web Audio rendering thread — sample-matched
// with FFmpeg (`src-tauri/src/services/audio_fx.rs`):
//   1. Clip / Channel Gain Trim (`gainDb`: -24..+24 dB)
//   2. Parametric EQ (6-band arbitrary highpass/lowshelf/peaking/highshelf/lowpass/notch,
//      OR legacy 3-band lowshelf/peaking/highshelf) — RBJ double-precision direct form I
//   3. Broadcast De-Esser (sidechain bandpass sibilance ducking)
//   4. Compressor (af_sidechaincompress.c RMS detector + Hermite knee + live GR reporting)
//   5. Studio Algorithmic Stereo Reverb (Room / Studio / Plate / Hall)
//   6. Stereo Width (exact Mid-Side width matrix: 0=Mono .. 1=Stereo .. 2=Wide)
//   7. Balance / Pan (pan=stereo|c0=gL*c0|c1=gR*c1)

const LOW_SHELF_HZ = 100;
const HIGH_SHELF_HZ = 8000;

const COMP_LIMITS = {
  threshold: [0.000976563, 1],
  ratio: [1, 20],
  attack: [0.01, 2000],
  release: [0.01, 9000],
  makeup: [1, 64],
  knee: [1, 8],
};

const clampTo = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
const dbToLinear = (db) => Math.pow(10, db / 20);

function trackFxResolve(fx) {
  const gainDb = fx && Number.isFinite(fx.gainDb) ? Math.max(-24, Math.min(24, fx.gainDb)) : 0;
  const eq = fx && fx.eq;
  const deesser = fx && fx.deesser && fx.deesser.enabled && fx.deesser.amount > 1e-4 ? fx.deesser : null;
  const comp = fx && fx.compressor;
  const reverb = fx && fx.reverb && fx.reverb.enabled && fx.reverb.mix > 1e-4 ? fx.reverb : null;
  const width = fx && Number.isFinite(fx.width) ? Math.max(0, Math.min(2, fx.width)) : 1;
  const pan = fx && Number.isFinite(fx.pan) ? Math.max(-1, Math.min(1, fx.pan)) : 0;
  const bandGain = (g) => (Number.isFinite(g) ? Math.max(-24, Math.min(24, g)) : 0);

  let resolvedEq = null;
  if (eq) {
    if (Array.isArray(eq.bands) && eq.bands.length > 0) {
      const bands = eq.bands
        .filter((b) => b && b.enabled)
        .map((b) => ({
          type: b.type || "peaking",
          freq: Number.isFinite(b.freq) ? Math.max(20, Math.min(20000, b.freq)) : 1000,
          gain: bandGain(b.gain),
          q: Number.isFinite(b.q) ? Math.max(0.1, Math.min(10, b.q)) : 1,
        }))
        .filter((b) => b.type === "highpass" || b.type === "lowpass" || b.type === "notch" || Math.abs(b.gain) > 1e-4);
      if (bands.length > 0) resolvedEq = { bands };
    } else {
      resolvedEq = {
        low: bandGain(eq.low),
        mid: bandGain(eq.mid),
        midFreq: Number.isFinite(eq.midFreq) ? Math.max(20, Math.min(20000, eq.midFreq)) : 1000,
        midQ: Number.isFinite(eq.midQ) ? Math.max(0.1, Math.min(10, eq.midQ)) : 1,
        high: bandGain(eq.high),
      };
    }
  }

  return {
    inputGain: Math.abs(gainDb) > 1e-4 ? dbToLinear(gainDb) : 1,
    eq: resolvedEq,
    deesser: deesser
      ? {
          freqHz: Number.isFinite(deesser.freqHz) ? Math.max(3500, Math.min(12000, deesser.freqHz)) : 6500,
          amount: Math.max(0, Math.min(1, deesser.amount)),
        }
      : null,
    compressor: comp
      ? {
          threshold: clampTo(dbToLinear(comp.threshold), COMP_LIMITS.threshold),
          ratio: clampTo(comp.ratio, COMP_LIMITS.ratio),
          attack: clampTo(comp.attack, COMP_LIMITS.attack),
          release: clampTo(comp.release, COMP_LIMITS.release),
          makeup: clampTo(dbToLinear(comp.makeup), COMP_LIMITS.makeup),
          knee: clampTo(dbToLinear(comp.knee), COMP_LIMITS.knee),
        }
      : null,
    reverb: reverb
      ? {
          preset: reverb.preset || "studio",
          mix: Math.max(0, Math.min(1, reverb.mix)),
          decay: Math.max(0.2, Math.min(4.0, Number.isFinite(reverb.decay) ? reverb.decay : 0.95)),
          damping: Math.max(0, Math.min(1, Number.isFinite(reverb.damping) ? reverb.damping : 0.45)),
        }
      : null,
    width,
    gainL: pan > 0 ? 1 - pan : 1,
    gainR: pan < 0 ? 1 + pan : 1,
  };
}

// RBJ cookbook coefficients, normalized by a0 — matches FFmpeg af_biquads.c (r=f64).
function biquadCoeffs(type, freq, gainDb, width, sampleRate) {
  const f = Math.max(20, Math.min(sampleRate * 0.45, freq));
  const q = Math.max(0.1, Math.min(10, width));
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  let b0, b1, b2, a0, a1, a2;

  if (type === "highpass") {
    const alpha = sin / (2 * q);
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "lowpass") {
    const alpha = sin / (2 * q);
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "notch") {
    const alpha = sin / (2 * q);
    b0 = 1;
    b1 = -2 * cos;
    b2 = 1;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "bandpass") {
    const alpha = sin / (2 * q);
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === "peaking") {
    const alpha = sin / (2 * q);
    b0 = 1 + alpha * A;
    b1 = -2 * cos;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cos;
    a2 = 1 - alpha / A;
  } else {
    const alpha = (sin / 2) * Math.sqrt(Math.max(1e-9, (A + 1 / A) * (1 / q - 1) + 2));
    const beta = 2 * Math.sqrt(A);
    if (type === "lowshelf") {
      b0 = A * (A + 1 - (A - 1) * cos + beta * alpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cos);
      b2 = A * (A + 1 - (A - 1) * cos - beta * alpha);
      a0 = A + 1 + (A - 1) * cos + beta * alpha;
      a1 = -2 * (A - 1 + (A + 1) * cos);
      a2 = A + 1 + (A - 1) * cos - beta * alpha;
    } else {
      b0 = A * (A + 1 + (A - 1) * cos + beta * alpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - beta * alpha);
      a0 = A + 1 - (A - 1) * cos + beta * alpha;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - beta * alpha;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

class Biquad {
  constructor(c) {
    this.c = c;
    this.s = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
  }
  setCoeffs(c) {
    this.c = c;
  }
  run(buf, ch, n) {
    const { b0, b1, b2, a1, a2 } = this.c;
    const s = this.s[ch];
    let [x1, x2, y1, y2] = s;
    for (let i = 0; i < n; i++) {
      const x = buf[i];
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      buf[i] = y;
    }
    s[0] = x1;
    s[1] = x2;
    s[2] = y1;
    s[3] = y2;
  }
}

// Smooth vocal De-Esser: bandpass sidechain envelope ducks only high-band sibilant energy.
class DeEsser {
  constructor(p, sampleRate) {
    this.sr = sampleRate;
    this.env = 0;
    this.att = 1 - Math.exp(-1 / (0.002 * sampleRate));
    this.rel = 1 - Math.exp(-1 / (0.045 * sampleRate));
    this.bpL = new Biquad(biquadCoeffs("bandpass", p.freqHz, 0, 1.6, sampleRate));
    this.bpR = new Biquad(biquadCoeffs("bandpass", p.freqHz, 0, 1.6, sampleRate));
    this.tmpL = new Float64Array(128);
    this.tmpR = new Float64Array(128);
    this.amount = p.amount;
  }
  configure(p, sampleRate) {
    this.amount = p.amount;
    const c = biquadCoeffs("bandpass", p.freqHz, 0, 1.6, sampleRate);
    this.bpL.setCoeffs(c);
    this.bpR.setCoeffs(c);
  }
  run(L, R, n) {
    if (this.tmpL.length < n) {
      this.tmpL = new Float64Array(n);
      this.tmpR = new Float64Array(n);
    }
    for (let i = 0; i < n; i++) {
      this.tmpL[i] = L[i];
      this.tmpR[i] = R[i];
    }
    this.bpL.run(this.tmpL, 0, n);
    this.bpR.run(this.tmpR, 1, n);
    const thresh = 0.035;
    const maxDuck = this.amount * 0.85;
    for (let i = 0; i < n; i++) {
      const sib = 0.5 * (Math.abs(this.tmpL[i]) + Math.abs(this.tmpR[i]));
      this.env += (sib - this.env) * (sib > this.env ? this.att : this.rel);
      if (this.env > thresh) {
        const excess = Math.min(1, (this.env - thresh) / 0.14);
        const duck = excess * maxDuck;
        L[i] -= this.tmpL[i] * duck;
        R[i] -= this.tmpR[i] * duck;
      }
    }
  }
}

// Lightweight stereo Schroeder-Freeverb style algorithmic reverb (zero allocation during process).
class StereoReverb {
  constructor(sampleRate) {
    const scale = sampleRate / 48000;
    const combLensL = [1557, 1617, 1491, 1422].map((d) => Math.max(32, Math.round(d * scale)));
    const combLensR = [1580, 1640, 1514, 1445].map((d) => Math.max(32, Math.round(d * scale)));
    const apLensL = [225, 556].map((d) => Math.max(16, Math.round(d * scale)));
    const apLensR = [248, 579].map((d) => Math.max(16, Math.round(d * scale)));
    this.combsL = combLensL.map((len) => ({ buf: new Float64Array(len), idx: 0, lp: 0 }));
    this.combsR = combLensR.map((len) => ({ buf: new Float64Array(len), idx: 0, lp: 0 }));
    this.apsL = apLensL.map((len) => ({ buf: new Float64Array(len), idx: 0 }));
    this.apsR = apLensR.map((len) => ({ buf: new Float64Array(len), idx: 0 }));
    this.feedback = 0.72;
    this.damp = 0.45;
    this.mix = 0.18;
  }
  configure(p) {
    const presetScale = p.preset === "hall" ? 1.06 : p.preset === "plate" ? 0.98 : p.preset === "room" ? 0.82 : 0.92;
    const normDecay = Math.max(0.2, Math.min(4.0, p.decay));
    this.feedback = Math.min(0.92, Math.max(0.35, (0.48 + 0.11 * normDecay) * presetScale));
    this.damp = Math.max(0.05, Math.min(0.9, p.damping));
    this.mix = Math.max(0, Math.min(1, p.mix));
  }
  runChannel(samples, combs, aps, n) {
    const fb = this.feedback;
    const d1 = this.damp;
    const d2 = 1 - d1;
    const wet = this.mix;
    const dry = 1 - wet * 0.45;
    for (let i = 0; i < n; i++) {
      const inp = samples[i] * 0.25;
      let acc = 0;
      for (let c = 0; c < combs.length; c++) {
        const comb = combs[c];
        const out = comb.buf[comb.idx];
        comb.lp = out * d2 + comb.lp * d1;
        comb.buf[comb.idx] = inp + comb.lp * fb;
        if (++comb.idx >= comb.buf.length) comb.idx = 0;
        acc += out;
      }
      let y = acc;
      for (let a = 0; a < aps.length; a++) {
        const ap = aps[a];
        const bufOut = ap.buf[ap.idx];
        ap.buf[ap.idx] = y + bufOut * 0.5;
        y = bufOut - y * 0.5;
        if (++ap.idx >= ap.buf.length) ap.idx = 0;
      }
      samples[i] = samples[i] * dry + y * wet;
    }
  }
  run(L, R, n) {
    this.runChannel(L, this.combsL, this.apsL, n);
    this.runChannel(R, this.combsR, this.apsR, n);
  }
}

function hermite(x, x0, x1, p0, p1, m0, m1) {
  const width = x1 - x0;
  const t = (x - x0) / width;
  m0 *= width;
  m1 *= width;
  const t2 = t * t;
  const t3 = t2 * t;
  const ct2 = -3 * p0 - 2 * m0 + 3 * p1 - m1;
  const ct3 = 2 * p0 + m0 - 2 * p1 + m1;
  return ct3 * t3 + ct2 * t2 + m0 * t + p0;
}

class Compressor {
  constructor(p, sampleRate) {
    this.slope = 0;
    this.lastMinGain = 1;
    this.configure(p, sampleRate);
  }
  configure(p, sampleRate) {
    this.p = p;
    this.thres = Math.log(p.threshold);
    const linKneeStart = p.threshold / Math.sqrt(p.knee);
    const linKneeStop = p.threshold * Math.sqrt(p.knee);
    this.adjKneeStart = linKneeStart * linKneeStart;
    this.kneeStart = Math.log(linKneeStart);
    this.kneeStop = Math.log(linKneeStop);
    this.compressedKneeStop = (this.kneeStop - this.thres) / p.ratio + this.thres;
    this.attackCoeff = Math.min(1, 1 / ((p.attack * sampleRate) / 4000));
    this.releaseCoeff = Math.min(1, 1 / ((p.release * sampleRate) / 4000));
  }
  gain(linSlope) {
    const { ratio, knee } = this.p;
    const slope = Math.log(linSlope) * 0.5;
    let gain = (slope - this.thres) / ratio + this.thres;
    if (knee > 1 && slope < this.kneeStop) {
      gain = hermite(slope, this.kneeStart, this.kneeStop, this.kneeStart, this.compressedKneeStop, 1, 1 / ratio);
    }
    return Math.exp(gain - slope);
  }
  run(L, R, n) {
    const makeup = this.p.makeup;
    let minG = 1;
    for (let i = 0; i < n; i++) {
      let abs = (Math.abs(L[i]) + Math.abs(R[i])) / 2;
      abs *= abs;
      this.slope += (abs - this.slope) * (abs > this.slope ? this.attackCoeff : this.releaseCoeff);
      const g = this.slope > 0 && this.slope > this.adjKneeStart ? this.gain(this.slope) : 1;
      if (g < minG) minG = g;
      L[i] *= g * makeup;
      R[i] *= g * makeup;
    }
    this.lastMinGain = minG;
  }
}

class TrackFxCore {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.inputGain = 1;
    this.eq = null;
    this.deesser = null;
    this.comp = null;
    this.reverb = null;
    this.width = 1;
    this.gainL = 1;
    this.gainR = 1;
    this.lastGr = 1;
  }
  setFx(fx) {
    const r = trackFxResolve(fx);
    const sr = this.sampleRate;
    this.inputGain = r.inputGain;
    if (r.eq) {
      const coeffs = r.eq.bands
        ? r.eq.bands.map((b) => biquadCoeffs(b.type, b.freq, b.gain, b.q, sr))
        : [
            biquadCoeffs("lowshelf", LOW_SHELF_HZ, r.eq.low, 1, sr),
            biquadCoeffs("peaking", r.eq.midFreq, r.eq.mid, r.eq.midQ, sr),
            biquadCoeffs("highshelf", HIGH_SHELF_HZ, r.eq.high, 1, sr),
          ];
      if (this.eq && this.eq.length === coeffs.length) {
        this.eq.forEach((f, i) => f.setCoeffs(coeffs[i]));
      } else {
        this.eq = coeffs.map((c) => new Biquad(c));
      }
    } else {
      this.eq = null;
    }
    if (r.deesser) {
      if (this.deesser) this.deesser.configure(r.deesser, sr);
      else this.deesser = new DeEsser(r.deesser, sr);
    } else {
      this.deesser = null;
    }
    if (r.compressor) {
      if (this.comp) this.comp.configure(r.compressor, sr);
      else this.comp = new Compressor(r.compressor, sr);
    } else {
      this.comp = null;
      this.lastGr = 1;
    }
    if (r.reverb) {
      if (!this.reverb) this.reverb = new StereoReverb(sr);
      this.reverb.configure(r.reverb);
    } else {
      this.reverb = null;
    }
    this.width = r.width;
    this.gainL = r.gainL;
    this.gainR = r.gainR;
  }
  process(L, R, n) {
    if (this.inputGain !== 1) {
      const g = this.inputGain;
      for (let i = 0; i < n; i++) {
        L[i] *= g;
        R[i] *= g;
      }
    }
    if (this.eq) {
      for (const f of this.eq) {
        f.run(L, 0, n);
        f.run(R, 1, n);
      }
    }
    if (this.deesser) this.deesser.run(L, R, n);
    if (this.comp) {
      this.comp.run(L, R, n);
      this.lastGr = this.comp.lastMinGain;
    } else {
      this.lastGr = 1;
    }
    if (this.reverb) this.reverb.run(L, R, n);
    if (Math.abs(this.width - 1) > 1e-4) {
      const a = 0.5 * (1 + this.width);
      const b = 0.5 * (1 - this.width);
      for (let i = 0; i < n; i++) {
        const l = L[i];
        const r = R[i];
        L[i] = a * l + b * r;
        R[i] = b * l + a * r;
      }
    }
    if (this.gainL !== 1) for (let i = 0; i < n; i++) L[i] *= this.gainL;
    if (this.gainR !== 1) for (let i = 0; i < n; i++) R[i] *= this.gainR;
  }
}

if (typeof registerProcessor === "function") {
  class TrackFxProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.core = new TrackFxCore(sampleRate);
      this.L = new Float64Array(128);
      this.R = new Float64Array(128);
      this.peakL = 0;
      this.peakR = 0;
      this.minGr = 1;
      this.blocks = 0;
      this.port.onmessage = (e) => {
        if (e.data && e.data.type === "fx") this.core.setFx(e.data.fx);
      };
    }
    process(inputs, outputs) {
      const input = inputs[0];
      const output = outputs[0];
      if (!output || !output[0]) return true;
      const n = output[0].length;
      if (this.L.length < n) {
        this.L = new Float64Array(n);
        this.R = new Float64Array(n);
      }
      const inL = input && input[0];
      const inR = (input && input[1]) || inL;
      for (let i = 0; i < n; i++) {
        this.L[i] = inL ? inL[i] : 0;
        this.R[i] = inR ? inR[i] : 0;
      }
      this.core.process(this.L, this.R, n);
      if (this.core.lastGr < this.minGr) this.minGr = this.core.lastGr;
      const outL = output[0];
      const outR = output[1] || output[0];
      for (let i = 0; i < n; i++) {
        outL[i] = this.L[i];
        outR[i] = this.R[i];
        const aL = Math.abs(this.L[i]);
        const aR = Math.abs(this.R[i]);
        if (aL > this.peakL) this.peakL = aL;
        if (aR > this.peakR) this.peakR = aR;
      }
      if (++this.blocks >= 12) {
        this.port.postMessage({ type: "level", l: this.peakL, r: this.peakR, gr: this.minGr });
        this.peakL = 0;
        this.peakR = 0;
        this.minGr = 1;
        this.blocks = 0;
      }
      return true;
    }
  }
  registerProcessor("track-fx-processor", TrackFxProcessor);
}

if (typeof module !== "undefined") {
  module.exports = { TrackFxCore, trackFxResolve, biquadCoeffs, LOW_SHELF_HZ, HIGH_SHELF_HZ };
}
