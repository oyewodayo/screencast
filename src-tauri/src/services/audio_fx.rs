// One mixer channel's effects — Clip Gain, 6-Band Parametric EQ (or legacy 3-band), Broadcast
// De-Esser, Compressor, Studio Reverb, Mid-Side Stereo Width, and Balance/Pan — as an FFmpeg
// filter chain matching `public/audio-worklets/track-fx-processor.js` sample-for-sample.

use serde::Deserialize;

pub const LOW_SHELF_HZ: f64 = 100.0;
pub const HIGH_SHELF_HZ: f64 = 8000.0;

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioFxSpec {
    #[serde(default)]
    pub gain_db: Option<f64>,
    #[serde(default)]
    pub eq: Option<EqSpec>,
    #[serde(default)]
    pub deesser: Option<DeEsserSpec>,
    #[serde(default)]
    pub compressor: Option<CompressorSpec>,
    #[serde(default)]
    pub reverb: Option<ReverbSpec>,
    #[serde(default)]
    pub width: Option<f64>,
    // -1 (left) .. 1 (right); None/0 = centred.
    #[serde(default)]
    pub pan: Option<f64>,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ParametricBandSpec {
    #[serde(default)]
    pub r#type: String,
    #[serde(default = "default_mid_freq")]
    pub freq: f64,
    #[serde(default)]
    pub gain: f64,
    #[serde(default = "default_q")]
    pub q: f64,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_mid_freq() -> f64 { 1000.0 }
fn default_q() -> f64 { 1.0 }
fn default_true() -> bool { true }

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EqSpec {
    #[serde(default)]
    pub low: f64,
    #[serde(default)]
    pub mid: f64,
    #[serde(default)]
    pub mid_freq: Option<f64>,
    #[serde(default)]
    pub mid_q: Option<f64>,
    #[serde(default)]
    pub high: f64,
    #[serde(default)]
    pub bands: Option<Vec<ParametricBandSpec>>,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DeEsserSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_deess_freq")]
    pub freq_hz: f64,
    #[serde(default = "default_deess_amt")]
    pub amount: f64,
}

fn default_deess_freq() -> f64 { 6500.0 }
fn default_deess_amt() -> f64 { 0.45 }

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReverbSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_reverb_preset")]
    pub preset: String,
    #[serde(default = "default_reverb_mix")]
    pub mix: f64,
    #[serde(default = "default_reverb_decay")]
    pub decay: f64,
    #[serde(default = "default_reverb_damp")]
    pub damping: f64,
}

fn default_reverb_preset() -> String { "studio".to_string() }
fn default_reverb_mix() -> f64 { 0.18 }
fn default_reverb_decay() -> f64 { 0.95 }
fn default_reverb_damp() -> f64 { 0.45 }

// threshold (dBFS), ratio (n:1), attack/release (ms), makeup and knee (dB).
#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CompressorSpec {
    pub threshold: f64,
    pub ratio: f64,
    pub attack: f64,
    pub release: f64,
    #[serde(default)]
    pub makeup: f64,
    #[serde(default = "default_knee_db")]
    pub knee: f64,
}

fn default_knee_db() -> f64 {
    9.0309
}

fn finite_or(v: f64, fallback: f64) -> f64 {
    if v.is_finite() { v } else { fallback }
}

fn db_to_linear(db: f64) -> f64 {
    10f64.powf(db / 20.0)
}

fn band(g: f64) -> f64 {
    finite_or(g, 0.0).clamp(-24.0, 24.0)
}

// The filters for `fx`, in exact processing order - empty when every stage is off or neutral.
pub fn audio_fx_filters(fx: &AudioFxSpec) -> Vec<String> {
    let mut filters = Vec::new();

    // 1. Clip / Channel Gain Trim (dB)
    let gain_db = finite_or(fx.gain_db.unwrap_or(0.0), 0.0).clamp(-24.0, 24.0);
    if gain_db.abs() > 1e-4 {
        filters.push(format!("volume={gain_db:.3}dB"));
    }

    // 2. Parametric EQ (6-band arbitrary) OR legacy 3-band EQ
    if let Some(eq) = &fx.eq {
        if let Some(bands) = &eq.bands {
            for b in bands {
                if !b.enabled {
                    continue;
                }
                let freq = finite_or(b.freq, 1000.0).clamp(20.0, 20000.0);
                let q = finite_or(b.q, 1.0).clamp(0.1, 10.0);
                let g = band(b.gain);
                match b.r#type.as_str() {
                    "highpass" => filters.push(format!("highpass=f={freq}:p=2:t=q:w={q}:r=f64")),
                    "lowpass" => filters.push(format!("lowpass=f={freq}:p=2:t=q:w={q}:r=f64")),
                    "notch" => filters.push(format!("bandreject=f={freq}:t=q:w={q}:r=f64")),
                    "lowshelf" if g != 0.0 => filters.push(format!("lowshelf=f={freq}:g={g}:t=s:w={q}:r=f64")),
                    "highshelf" if g != 0.0 => filters.push(format!("highshelf=f={freq}:g={g}:t=s:w={q}:r=f64")),
                    "peaking" if g != 0.0 => filters.push(format!("equalizer=f={freq}:t=q:w={q}:g={g}:r=f64")),
                    _ => {}
                }
            }
        } else {
            let (low, mid, high) = (band(eq.low), band(eq.mid), band(eq.high));
            let freq = finite_or(eq.mid_freq.unwrap_or(1000.0), 1000.0).clamp(20.0, 20000.0);
            let q = finite_or(eq.mid_q.unwrap_or(1.0), 1.0).clamp(0.1, 10.0);
            if low != 0.0 {
                filters.push(format!("lowshelf=f={LOW_SHELF_HZ}:g={low}:t=s:w=1:r=f64"));
            }
            if mid != 0.0 {
                filters.push(format!("equalizer=f={freq}:t=q:w={q}:g={mid}:r=f64"));
            }
            if high != 0.0 {
                filters.push(format!("highshelf=f={HIGH_SHELF_HZ}:g={high}:t=s:w=1:r=f64"));
            }
        }
    }

    // 3. Broadcast De-Esser
    if let Some(de) = &fx.deesser {
        if de.enabled {
            let amt = finite_or(de.amount, 0.45).clamp(0.0, 1.0);
            if amt > 1e-4 {
                let hz = finite_or(de.freq_hz, 6500.0).clamp(3500.0, 12000.0);
                // FFmpeg deesser `f` parameter is normalized frequency 0..1 (0.5 ~= 6-7 kHz)
                let f_norm = ((hz - 3000.0) / 9000.0).clamp(0.05, 0.95);
                filters.push(format!("deesser=i={amt:.3}:m=0.5:f={f_norm:.3}:s=o"));
            }
        }
    }

    // 4. Compressor
    if let Some(c) = &fx.compressor {
        let threshold = db_to_linear(finite_or(c.threshold, 0.0)).clamp(0.000976563, 1.0);
        let ratio = finite_or(c.ratio, 1.0).clamp(1.0, 20.0);
        let attack = finite_or(c.attack, 20.0).clamp(0.01, 2000.0);
        let release = finite_or(c.release, 250.0).clamp(0.01, 9000.0);
        let makeup = db_to_linear(finite_or(c.makeup, 0.0)).clamp(1.0, 64.0);
        let knee = db_to_linear(finite_or(c.knee, default_knee_db())).clamp(1.0, 8.0);
        filters.push(format!("acompressor=threshold={threshold}:ratio={ratio}:attack={attack}:release={release}:makeup={makeup}:knee={knee}"));
    }

    // 5. Studio Reverb (multi-tap calibrated aecho matching Room / Studio / Plate / Hall decay & mix)
    if let Some(rv) = &fx.reverb {
        if rv.enabled {
            let mix = finite_or(rv.mix, 0.18).clamp(0.0, 1.0);
            if mix > 1e-4 {
                let decay = finite_or(rv.decay, 0.95).clamp(0.2, 4.0);
                let damp = finite_or(rv.damping, 0.45).clamp(0.0, 1.0);
                let (d1, d2, d3, d4) = match rv.preset.as_str() {
                    "room" => (18.0, 31.0, 47.0, 68.0),
                    "plate" => (24.0, 43.0, 71.0, 109.0),
                    "hall" => (38.0, 67.0, 113.0, 179.0),
                    _ => (22.0, 39.0, 61.0, 92.0), // studio
                };
                let scale = (0.55 + 0.35 * decay).clamp(0.5, 1.8);
                let g1 = (mix * (0.58 - damp * 0.14)).clamp(0.02, 0.75);
                let g2 = (g1 * 0.76).clamp(0.02, 0.65);
                let g3 = (g2 * 0.72).clamp(0.01, 0.55);
                let g4 = (g3 * 0.65).clamp(0.01, 0.45);
                let in_gain = (1.0 - mix * 0.30).clamp(0.5, 1.0);
                filters.push(format!(
                    "aecho={in_gain:.3}:0.88:{:.1}|{:.1}|{:.1}|{:.1}:{g1:.3}|{g2:.3}|{g3:.3}|{g4:.3}",
                    d1 * scale,
                    d2 * scale,
                    d3 * scale,
                    d4 * scale
                ));
            }
        }
    }

    // 6. Mid-Side Stereo Width (0 = Mono, 1 = Natural Stereo, 2 = Wide)
    let width = finite_or(fx.width.unwrap_or(1.0), 1.0).clamp(0.0, 2.0);
    if (width - 1.0).abs() > 1e-4 {
        let a = 0.5 * (1.0 + width);
        let b = 0.5 * (1.0 - width);
        filters.push(format!("pan=stereo|c0={a:.6}*c0+{b:.6}*c1|c1={b:.6}*c0+{a:.6}*c1"));
    }

    // 7. Balance / Pan
    let pan = finite_or(fx.pan.unwrap_or(0.0), 0.0).clamp(-1.0, 1.0);
    if pan.abs() > 1e-4 {
        let (gl, gr) = if pan > 0.0 { (1.0 - pan, 1.0) } else { (1.0, 1.0 + pan) };
        filters.push(format!("pan=stereo|c0={gl}*c0|c1={gr}*c1"));
    }

    filters
}

pub fn mono_to_stereo_filter(channels: Option<u32>) -> Option<&'static str> {
    (channels == Some(1)).then_some("pan=stereo|c0=c0|c1=c0")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neutral_settings_add_nothing() {
        let fx = AudioFxSpec {
            eq: Some(EqSpec { low: 0.0, mid: 0.0, mid_freq: None, mid_q: None, high: 0.0, bands: None }),
            compressor: None,
            pan: Some(0.0),
            width: Some(1.0),
            gain_db: Some(0.0),
            ..Default::default()
        };
        assert!(audio_fx_filters(&fx).is_empty());
        assert!(audio_fx_filters(&AudioFxSpec::default()).is_empty());
    }

    #[test]
    fn builds_the_preview_chain_in_order() {
        let fx = AudioFxSpec {
            eq: Some(EqSpec { low: -3.0, mid: 3.0, mid_freq: Some(900.0), mid_q: Some(0.8), high: -6.0, bands: None }),
            compressor: Some(CompressorSpec { threshold: -30.0, ratio: 3.0, attack: 20.0, release: 250.0, makeup: 9.0, knee: 9.0 }),
            pan: Some(0.4),
            ..Default::default()
        };
        let f = audio_fx_filters(&fx);
        assert_eq!(f[0], "lowshelf=f=100:g=-3:t=s:w=1:r=f64");
        assert_eq!(f[1], "equalizer=f=900:t=q:w=0.8:g=3:r=f64");
        assert_eq!(f[2], "highshelf=f=8000:g=-6:t=s:w=1:r=f64");
        assert!(f[3].starts_with("acompressor=threshold=0.0316227766"), "{}", f[3]);
        assert!(f[3].contains(":ratio=3:attack=20:release=250:makeup=2.818382931"), "{}", f[3]);
        assert_eq!(f[4], "pan=stereo|c0=0.6*c0|c1=1*c1");
    }

    #[test]
    fn builds_parametric_bands_deesser_reverb_and_width() {
        let fx = AudioFxSpec {
            gain_db: Some(3.5),
            eq: Some(EqSpec {
                low: 0.0,
                mid: 0.0,
                mid_freq: None,
                mid_q: None,
                high: 0.0,
                bands: Some(vec![
                    ParametricBandSpec { r#type: "highpass".into(), freq: 80.0, gain: 0.0, q: 0.71, enabled: true },
                    ParametricBandSpec { r#type: "peaking".into(), freq: 3000.0, gain: 4.0, q: 1.2, enabled: true },
                    ParametricBandSpec { r#type: "notch".into(), freq: 60.0, gain: 0.0, q: 6.0, enabled: true },
                ]),
            }),
            deesser: Some(DeEsserSpec { enabled: true, freq_hz: 6500.0, amount: 0.5 }),
            reverb: Some(ReverbSpec { enabled: true, preset: "studio".into(), mix: 0.2, decay: 1.0, damping: 0.4 }),
            width: Some(1.4),
            ..Default::default()
        };
        let f = audio_fx_filters(&fx);
        assert_eq!(f[0], "volume=3.500dB");
        assert_eq!(f[1], "highpass=f=80:p=2:t=q:w=0.71:r=f64");
        assert_eq!(f[2], "equalizer=f=3000:t=q:w=1.2:g=4:r=f64");
        assert_eq!(f[3], "bandreject=f=60:t=q:w=6:r=f64");
        assert!(f[4].starts_with("deesser=i=0.500"));
        assert!(f[5].starts_with("aecho="));
        assert!(f[6].starts_with("pan=stereo|c0=1.200000*c0+-0.200000*c1"));
    }

    #[test]
    fn clamps_to_the_filters_ranges() {
        let fx = AudioFxSpec {
            eq: None,
            compressor: Some(CompressorSpec { threshold: -90.0, ratio: 50.0, attack: 0.0, release: f64::NAN, makeup: 60.0, knee: 40.0 }),
            pan: Some(-3.0),
            ..Default::default()
        };
        let f = audio_fx_filters(&fx);
        assert_eq!(f[0], "acompressor=threshold=0.000976563:ratio=20:attack=0.01:release=250:makeup=64:knee=8");
        assert_eq!(f[1], "pan=stereo|c0=1*c0|c1=0*c1");
    }

    #[test]
    fn up_mixes_mono_only() {
        assert_eq!(mono_to_stereo_filter(Some(1)), Some("pan=stereo|c0=c0|c1=c0"));
        assert_eq!(mono_to_stereo_filter(Some(2)), None);
        assert_eq!(mono_to_stereo_filter(None), None);
    }
}
