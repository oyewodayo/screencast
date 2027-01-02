//! Pure-Rust 32-bit float Color Science & Color Space Transform (CST) engine.
//!
//! Implements industry-standard camera Log & HDR transfer functions (Rec.709, sRGB,
//! S-Log3, C-Log, V-Log, Apple Log, ACEScct, ST.2084 PQ, HLG), 3x3 chromaticity gamut
//! matrices (Rec.709, Display P3, Rec.2020, Linear Wide-Gamut / ACES AP1), primary
//! Lift/Gamma/Gain/Offset wheels, and 3D `.cube` LUT baking — zero C++ dependencies.

use crate::schema::ColorSpace;
use serde::{Deserialize, Serialize};

/// 32-bit linear/log RGB triplet.
pub type Rgb32 = [f32; 3];

/// Primary color wheels & basic grade parameters (DaVinci Resolve Primary Wheels model).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimaryGrade {
    /// Lift RGB offsets (-1..1, affects shadows).
    #[serde(default)]
    pub lift: [f32; 3],
    /// Gamma RGB offsets (-1..1, affects midtones).
    #[serde(default)]
    pub gamma: [f32; 3],
    /// Gain RGB multipliers (default 1.0, affects highlights).
    #[serde(default = "default_ones")]
    pub gain: [f32; 3],
    /// Global Offset RGB (-1..1).
    #[serde(default)]
    pub offset: [f32; 3],
    /// Exposure in stops (-4..4) evaluated in linear working space.
    #[serde(default)]
    pub exposure: f32,
    /// Contrast multiplier (default 1.0) around `pivot`.
    #[serde(default = "default_one")]
    pub contrast: f32,
    /// Contrast pivot (default 0.435 in log / 0.18 in linear).
    #[serde(default = "default_pivot")]
    pub pivot: f32,
    /// Saturation multiplier (default 1.0).
    #[serde(default = "default_one")]
    pub saturation: f32,
    /// White balance temperature (-1..1, + warmer).
    #[serde(default)]
    pub temperature: f32,
    /// White balance tint (-1..1, + magenta).
    #[serde(default)]
    pub tint: f32,
}

fn default_one() -> f32 {
    1.0
}

fn default_ones() -> [f32; 3] {
    [1.0, 1.0, 1.0]
}

fn default_pivot() -> f32 {
    0.435
}

impl Default for PrimaryGrade {
    fn default() -> Self {
        Self {
            lift: [0.0, 0.0, 0.0],
            gamma: [0.0, 0.0, 0.0],
            gain: [1.0, 1.0, 1.0],
            offset: [0.0, 0.0, 0.0],
            exposure: 0.0,
            contrast: 1.0,
            pivot: 0.435,
            saturation: 1.0,
            temperature: 0.0,
            tint: 0.0,
        }
    }
}

/// Decodes an encoded signal value in `space` to scene-referred linear light (`1.0` = diffuse white).
#[inline]
pub fn decode_transfer(space: ColorSpace, x: f32) -> f32 {
    match space {
        ColorSpace::LinearWideGamut => x,
        ColorSpace::Rec709 | ColorSpace::DisplayP3 => {
            // BT.1886 / Rec.709 EOTF approximation with linear toe
            if x <= 0.0 {
                0.0
            } else if x < 0.081 {
                x / 4.5
            } else {
                ((x + 0.099) / 1.099).powf(1.0 / 0.45)
            }
        }
        ColorSpace::SLog3 => {
            // Sony S-Log3 official inverse transfer function (18% grey @ 420/1023)
            if x >= 171.2102946929 / 1023.0 {
                10.0_f32.powf((x * 1023.0 - 420.0) / 261.5) * (0.18 + 0.01) - 0.01
            } else {
                (x * 1023.0 - 95.0) * 0.01125 / (171.2102946929 - 95.0)
            }
        }
        ColorSpace::CLog => {
            // Canon Log 1 inverse
            if x < 0.0730597 {
                -(10.0_f32.powf((0.0730597 - x) / 0.529136) - 1.0) / 10.1596
            } else {
                (10.0_f32.powf((x - 0.0730597) / 0.529136) - 1.0) / 10.1596
            }
        }
        ColorSpace::VLog => {
            // Panasonic V-Log inverse
            const CUT2: f32 = 0.181;
            const B: f32 = 0.00873;
            const C: f32 = 0.241514;
            const D: f32 = 0.598206;
            if x < CUT2 {
                (x - 0.125) / 5.6
            } else {
                10.0_f32.powf((x - D) / C) - B
            }
        }
        ColorSpace::AppleLog => {
            // Apple Log official inverse transfer (2023 spec)
            const R_0: f32 = -0.05641088;
            const R_T: f32 = 0.01;
            const C: f32 = 47.28711236;
            const BETA: f32 = 0.00964052;
            const GAMMA: f32 = 0.08550479;
            const DELTA: f32 = 0.69336945;
            const P_T: f32 = C * (R_T - R_0) * (R_T - R_0);
            if x >= P_T {
                2.0_f32.powf((x - DELTA) / GAMMA) - BETA
            } else if x >= 0.0 {
                (x / C).sqrt() + R_0
            } else {
                R_0
            }
        }
        ColorSpace::AcesCct => {
            // ACEScct inverse
            if x <= 0.155251141552511 {
                (x - 0.0729055341958355) / 10.5402377416545
            } else {
                2.0_f32.powf(x * 17.52 - 9.72)
            }
        }
        ColorSpace::Rec2020Pq => {
            // SMPTE ST.2084 PQ EOTF normalized to 100 nits = 1.0 (10,000 nits = 100.0)
            const M1: f32 = 2610.0 / 16384.0;
            const M2: f32 = 2523.0 / 32.0;
            const C1: f32 = 3424.0 / 4096.0;
            const C2: f32 = 2413.0 / 128.0;
            const C3: f32 = 2392.0 / 128.0;
            let p = x.clamp(0.0, 1.0).powf(1.0 / M2);
            let num = (p - C1).max(0.0);
            let den = (C2 - C3 * p).max(1e-6);
            (num / den).powf(1.0 / M1) * 100.0
        }
        ColorSpace::Rec2020Hlg => {
            // ITU-R BT.2100 HLG inverse OETF
            const A: f32 = 0.17883277;
            const B: f32 = 0.28466892;
            const C: f32 = 0.55991073;
            let v = x.max(0.0);
            if v <= 0.5 {
                (v * v) / 3.0
            } else {
                (((v - C) / A).exp() + B) / 12.0
            }
        }
    }
}

/// Encodes scene-referred linear light into `space`.
#[inline]
pub fn encode_transfer(space: ColorSpace, l: f32) -> f32 {
    match space {
        ColorSpace::LinearWideGamut => l,
        ColorSpace::Rec709 | ColorSpace::DisplayP3 => {
            let v = l.max(0.0);
            if v < 0.018 {
                4.5 * v
            } else {
                1.099 * v.powf(0.45) - 0.099
            }
        }
        ColorSpace::SLog3 => {
            if l >= 0.01125 {
                (420.0 + ((l + 0.01) / (0.18 + 0.01)).log10() * 261.5) / 1023.0
            } else {
                (l * (171.2102946929 - 95.0) / 0.01125 + 95.0) / 1023.0
            }
        }
        ColorSpace::CLog => {
            if l < 0.0 {
                -0.529136 * (-10.1596 * l + 1.0).log10() + 0.0730597
            } else {
                0.529136 * (10.1596 * l + 1.0).log10() + 0.0730597
            }
        }
        ColorSpace::VLog => {
            const CUT1: f32 = 0.01;
            const B: f32 = 0.00873;
            const C: f32 = 0.241514;
            const D: f32 = 0.598206;
            if l < CUT1 {
                5.6 * l + 0.125
            } else {
                C * (l + B).log10() + D
            }
        }
        ColorSpace::AppleLog => {
            const R_0: f32 = -0.05641088;
            const R_T: f32 = 0.01;
            const C: f32 = 47.28711236;
            const BETA: f32 = 0.00964052;
            const GAMMA: f32 = 0.08550479;
            const DELTA: f32 = 0.69336945;
            if l >= R_T {
                GAMMA * (l + BETA).log2() + DELTA
            } else if l >= R_0 {
                C * (l - R_0) * (l - R_0)
            } else {
                0.0
            }
        }
        ColorSpace::AcesCct => {
            if l <= 0.0078125 {
                10.5402377416545 * l + 0.0729055341958355
            } else {
                (l.log2() + 9.72) / 17.52
            }
        }
        ColorSpace::Rec2020Pq => {
            const M1: f32 = 2610.0 / 16384.0;
            const M2: f32 = 2523.0 / 32.0;
            const C1: f32 = 3424.0 / 4096.0;
            const C2: f32 = 2413.0 / 128.0;
            const C3: f32 = 2392.0 / 128.0;
            let y = (l.max(0.0) / 100.0).clamp(0.0, 1.0).powf(M1);
            ((C1 + C2 * y) / (1.0 + C3 * y)).powf(M2)
        }
        ColorSpace::Rec2020Hlg => {
            const A: f32 = 0.17883277;
            const B: f32 = 0.28466892;
            const C: f32 = 0.55991073;
            let v = l.max(0.0);
            if v <= 1.0 / 12.0 {
                (3.0 * v).sqrt()
            } else {
                A * (12.0 * v - B).ln() + C
            }
        }
    }
}

/// 3x3 row-major matrix multiply on RGB.
#[inline]
pub fn mul3x3(m: &[[f32; 3]; 3], c: Rgb32) -> Rgb32 {
    [
        m[0][0] * c[0] + m[0][1] * c[1] + m[0][2] * c[2],
        m[1][0] * c[0] + m[1][1] * c[1] + m[1][2] * c[2],
        m[2][0] * c[0] + m[2][1] * c[1] + m[2][2] * c[2],
    ]
}

// Chromaticity conversion matrices into Linear AP1 / Wide-Gamut working space (D65-adapted).
const REC709_TO_WORKING: [[f32; 3]; 3] = [
    [0.613097, 0.339523, 0.047379],
    [0.070194, 0.916354, 0.013452],
    [0.020616, 0.109570, 0.869815],
];

const WORKING_TO_REC709: [[f32; 3]; 3] = [
    [1.705051, -0.621792, -0.083259],
    [-0.130256, 1.140805, -0.010548],
    [-0.024003, -0.128969, 1.152972],
];

const P3_TO_WORKING: [[f32; 3]; 3] = [
    [0.753833, 0.198597, 0.047570],
    [0.045744, 0.941777, 0.012479],
    [-0.001210, 0.017602, 0.983609],
];

const WORKING_TO_P3: [[f32; 3]; 3] = [
    [1.343578, -0.282180, -0.061399],
    [-0.065297, 1.075788, -0.010490],
    [0.002822, -0.019598, 1.016777],
];

const REC2020_TO_WORKING: [[f32; 3]; 3] = [
    [0.974895, 0.019599, 0.005506],
    [0.002180, 0.995535, 0.002285],
    [0.004797, 0.024532, 0.970671],
];

const WORKING_TO_REC2020: [[f32; 3]; 3] = [
    [1.025825, -0.020053, -0.005772],
    [-0.002234, 1.004587, -0.002352],
    [-0.005013, -0.025290, 1.030303],
];

const IDENTITY: [[f32; 3]; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

pub fn to_working_matrix(space: ColorSpace) -> &'static [[f32; 3]; 3] {
    match space {
        ColorSpace::Rec709 | ColorSpace::CLog => &REC709_TO_WORKING,
        ColorSpace::DisplayP3 => &P3_TO_WORKING,
        ColorSpace::Rec2020Pq | ColorSpace::Rec2020Hlg | ColorSpace::AppleLog | ColorSpace::VLog => {
            &REC2020_TO_WORKING
        }
        ColorSpace::SLog3 | ColorSpace::AcesCct | ColorSpace::LinearWideGamut => &IDENTITY,
    }
}

pub fn from_working_matrix(space: ColorSpace) -> &'static [[f32; 3]; 3] {
    match space {
        ColorSpace::Rec709 | ColorSpace::CLog => &WORKING_TO_REC709,
        ColorSpace::DisplayP3 => &WORKING_TO_P3,
        ColorSpace::Rec2020Pq | ColorSpace::Rec2020Hlg | ColorSpace::AppleLog | ColorSpace::VLog => {
            &WORKING_TO_REC2020
        }
        ColorSpace::SLog3 | ColorSpace::AcesCct | ColorSpace::LinearWideGamut => &IDENTITY,
    }
}

/// Soft ACES-like filmic shoulder rolloff when mapping wide-dynamic-range scene linear to SDR.
#[inline]
fn sdr_tonemap_channel(x: f32) -> f32 {
    if x <= 0.0 {
        0.0
    } else {
        // Narkowicz ACES fitted curve (smooth highlight compression into 0..1)
        let num = x * (2.51 * x + 0.03);
        let den = x * (2.43 * x + 0.59) + 0.14;
        (num / den).clamp(0.0, 1.0)
    }
}

/// Converts a single RGB pixel from `input` color space through optional `PrimaryGrade`
/// in 32-bit float wide-gamut linear light and outputs in `output` color space.
pub fn transform_pixel(
    rgb: Rgb32,
    input: ColorSpace,
    output: ColorSpace,
    grade: Option<&PrimaryGrade>,
    tonemap_hdr_to_sdr: bool,
) -> Rgb32 {
    // 1. Input Device Transform (IDT): signal -> linear -> working wide gamut.
    let lin_in = [
        decode_transfer(input, rgb[0]),
        decode_transfer(input, rgb[1]),
        decode_transfer(input, rgb[2]),
    ];
    let mut w = mul3x3(to_working_matrix(input), lin_in);

    // 2. Grading in working space (exposure & white balance in linear, wheels/contrast in ACEScct log).
    if let Some(g) = grade {
        let exp = 2.0_f32.powf(g.exposure.clamp(-4.0, 4.0));
        w[0] *= exp * (1.0 + 0.18 * g.temperature) * (1.0 + 0.06 * g.tint);
        w[1] *= exp * (1.0 - 0.12 * g.tint);
        w[2] *= exp * (1.0 - 0.18 * g.temperature) * (1.0 + 0.06 * g.tint);

        // Move to ACEScct log for perceptual Lift / Gamma / Gain / Offset / Contrast.
        let mut log_c = [
            encode_transfer(ColorSpace::AcesCct, w[0]),
            encode_transfer(ColorSpace::AcesCct, w[1]),
            encode_transfer(ColorSpace::AcesCct, w[2]),
        ];
        for ch in 0..3 {
            let mut v = log_c[ch];
            // Lift/Gain/Offset
            v = v * g.gain[ch] + g.lift[ch] * (1.0 - v) + g.offset[ch];
            // Gamma power around 0..1
            let gamma_exp = 2.0_f32.powf(-g.gamma[ch].clamp(-1.0, 1.0));
            if v > 0.0 {
                v = v.powf(gamma_exp);
            }
            // Contrast around pivot
            v = (v - g.pivot) * g.contrast + g.pivot;
            log_c[ch] = v;
        }
        // Saturation in log luma space
        let luma = 0.2722287 * log_c[0] + 0.6740818 * log_c[1] + 0.0536895 * log_c[2];
        for ch in 0..3 {
            log_c[ch] = luma + (log_c[ch] - luma) * g.saturation;
        }
        w = [
            decode_transfer(ColorSpace::AcesCct, log_c[0]),
            decode_transfer(ColorSpace::AcesCct, log_c[1]),
            decode_transfer(ColorSpace::AcesCct, log_c[2]),
        ];
    }

    // 3. Output Display Transform (ODT): working gamut -> output gamut -> optional tonemap -> OETF.
    let mut lin_out = mul3x3(from_working_matrix(output), w);
    let is_sdr = matches!(output, ColorSpace::Rec709 | ColorSpace::DisplayP3);
    if tonemap_hdr_to_sdr && is_sdr {
        lin_out = [
            sdr_tonemap_channel(lin_out[0]),
            sdr_tonemap_channel(lin_out[1]),
            sdr_tonemap_channel(lin_out[2]),
        ];
    }
    [
        encode_transfer(output, lin_out[0]).clamp(0.0, 1.0),
        encode_transfer(output, lin_out[1]).clamp(0.0, 1.0),
        encode_transfer(output, lin_out[2]).clamp(0.0, 1.0),
    ]
}

/// Bakes a CST + optional `PrimaryGrade` into an industry-standard `.cube` 3D LUT string
/// (compatible with Resolve, WebGL2 `GradeCanvas`, and FFmpeg `lut3d`).
pub fn bake_cst_cube_lut(
    input: ColorSpace,
    output: ColorSpace,
    grade: Option<&PrimaryGrade>,
    tonemap_hdr_to_sdr: bool,
    size: usize,
) -> String {
    let n = size.clamp(2, 65);
    let denom = (n - 1) as f32;
    let mut out = String::with_capacity(n * n * n * 28 + 128);
    out.push_str(&format!(
        "TITLE \"Briefcast CST {:?} -> {:?}\"\nLUT_3D_SIZE {}\nDOMAIN_MIN 0.0 0.0 0.0\nDOMAIN_MAX 1.0 1.0 1.0\n",
        input, output, n
    ));
    for bi in 0..n {
        let b = bi as f32 / denom;
        for gi in 0..n {
            let g = gi as f32 / denom;
            for ri in 0..n {
                let r = ri as f32 / denom;
                let [or, og, ob] = transform_pixel([r, g, b], input, output, grade, tonemap_hdr_to_sdr);
                out.push_str(&format!("{:.6} {:.6} {:.6}\n", or, og, ob));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_functions_round_trip_accurately() {
        let spaces = [
            ColorSpace::Rec709,
            ColorSpace::DisplayP3,
            ColorSpace::SLog3,
            ColorSpace::CLog,
            ColorSpace::VLog,
            ColorSpace::AppleLog,
            ColorSpace::AcesCct,
            ColorSpace::Rec2020Pq,
            ColorSpace::Rec2020Hlg,
        ];
        for space in spaces {
            for &linear in &[0.02_f32, 0.18, 0.5, 0.9] {
                let encoded = encode_transfer(space, linear);
                let decoded = decode_transfer(space, encoded);
                assert!(
                    (decoded - linear).abs() < 1e-3,
                    "round-trip failed for {:?} at {}: got {}",
                    space,
                    linear,
                    decoded
                );
            }
        }
    }

    #[test]
    fn rec709_identity_cst_preserves_mid_grey() {
        let px = transform_pixel([0.5, 0.5, 0.5], ColorSpace::Rec709, ColorSpace::Rec709, None, false);
        assert!((px[0] - 0.5).abs() < 1e-3);
        assert!((px[1] - 0.5).abs() < 1e-3);
        assert!((px[2] - 0.5).abs() < 1e-3);
    }

    #[test]
    fn slog3_to_rec709_maps_middle_grey_sensibly_and_bakes_cube() {
        // S-Log3 18% grey sits at ~420/1023 (~0.4105).
        let grey = 420.0 / 1023.0;
        let out = transform_pixel([grey, grey, grey], ColorSpace::SLog3, ColorSpace::Rec709, None, true);
        // Should land near SDR mid-grey (~0.35..0.55), not clipped black or blown out white.
        assert!(out[0] > 0.30 && out[0] < 0.60, "unexpected mid-grey: {:?}", out);

        let cube = bake_cst_cube_lut(ColorSpace::SLog3, ColorSpace::Rec709, None, true, 5);
        assert!(cube.contains("LUT_3D_SIZE 5"));
        // Header (4 lines) + 5^3 = 125 RGB lines = 129 lines.
        assert_eq!(cube.lines().count(), 129);
    }
}
