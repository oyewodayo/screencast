//! Stage 4 Planar 4-Point Homography & 3D Camera Pose Solver.
//!
//! Solves the exact 8-DOF projective homography matrix `H` mapping 4 source corners to
//! 4 tracked destination corners (for screen replacement, sign pinning, perspective match-move)
//! via Direct Linear Transform (DLT) + Gaussian elimination with partial pivoting, and
//! decomposes `H` into a 3D camera rotation/translation pose estimate.

use serde::{Deserialize, Serialize};

/// 3x3 row-major projective homography matrix (`h[2][2] == 1.0`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Homography3x3 {
    pub m: [[f64; 3]; 3],
}

impl Homography3x3 {
    pub fn identity() -> Self {
        Self {
            m: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        }
    }

    /// Projects a 2D point `(x, y)` through the projective homography.
    pub fn project(&self, x: f64, y: f64) -> [f64; 2] {
        let w = self.m[2][0] * x + self.m[2][1] * y + self.m[2][2];
        let denom = if w.abs() < 1e-12 { 1e-12 } else { w };
        [
            (self.m[0][0] * x + self.m[0][1] * y + self.m[0][2]) / denom,
            (self.m[1][0] * x + self.m[1][1] * y + self.m[1][2]) / denom,
        ]
    }
}

/// Solves the 8-DOF projective homography mapping `src[i] -> dst[i]` for `i in 0..4`.
pub fn solve_homography_4pt(src: [[f64; 2]; 4], dst: [[f64; 2]; 4]) -> Result<Homography3x3, String> {
    // 8x8 linear system A * h = b for h = [h00, h01, h02, h10, h11, h12, h20, h21], with h22 = 1.
    let mut a = [[0.0_f64; 9]; 8]; // augmented [A | b]
    for i in 0..4 {
        let (x, y) = (src[i][0], src[i][1]);
        let (u, v) = (dst[i][0], dst[i][1]);
        let r0 = i * 2;
        a[r0] = [x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y, u];
        let r1 = r0 + 1;
        a[r1] = [0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y, v];
    }

    // Gaussian elimination with partial pivoting
    for col in 0..8 {
        let mut pivot_row = col;
        let mut max_abs = a[col][col].abs();
        for row in (col + 1)..8 {
            if a[row][col].abs() > max_abs {
                max_abs = a[row][col].abs();
                pivot_row = row;
            }
        }
        if max_abs < 1e-12 {
            return Err("Degenerate 4-point correspondence (collinear points)".to_string());
        }
        if pivot_row != col {
            a.swap(col, pivot_row);
        }
        let pivot = a[col][col];
        for c in col..9 {
            a[col][c] /= pivot;
        }
        for row in 0..8 {
            if row == col {
                continue;
            }
            let factor = a[row][col];
            if factor.abs() > 1e-15 {
                for c in col..9 {
                    a[row][c] -= factor * a[col][c];
                }
            }
        }
    }

    Ok(Homography3x3 {
        m: [
            [a[0][8], a[1][8], a[2][8]],
            [a[3][8], a[4][8], a[5][8]],
            [a[6][8], a[7][8], 1.0],
        ],
    })
}

/// 3D camera pose estimated from a planar homography (rotation matrix + translation vector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraPose3D {
    pub rotation: [[f64; 3]; 3],
    pub translation: [f64; 3],
    pub focal_length_px: f64,
}

/// Decomposes a planar homography into an approximate 3D camera pose assuming centered
/// principal point `(cx, cy)` and focal length `focal_px`.
pub fn estimate_camera_pose_from_homography(
    h: &Homography3x3,
    focal_px: f64,
    cx: f64,
    cy: f64,
) -> CameraPose3D {
    let f = focal_px.max(1.0);
    // K^-1 * H columns
    let inv_k_col = |col: usize| -> [f64; 3] {
        let x = (h.m[0][col] - cx * h.m[2][col]) / f;
        let y = (h.m[1][col] - cy * h.m[2][col]) / f;
        let z = h.m[2][col];
        [x, y, z]
    };
    let c1 = inv_k_col(0);
    let c2 = inv_k_col(1);
    let c3 = inv_k_col(2);

    let norm1 = (c1[0] * c1[0] + c1[1] * c1[1] + c1[2] * c1[2]).sqrt().max(1e-9);
    let r1 = [c1[0] / norm1, c1[1] / norm1, c1[2] / norm1];
    let norm2 = (c2[0] * c2[0] + c2[1] * c2[1] + c2[2] * c2[2]).sqrt().max(1e-9);
    let r2 = [c2[0] / norm2, c2[1] / norm2, c2[2] / norm2];
    let r3 = [
        r1[1] * r2[2] - r1[2] * r2[1],
        r1[2] * r2[0] - r1[0] * r2[2],
        r1[0] * r2[1] - r1[1] * r2[0],
    ];
    let scale = 0.5 * (norm1 + norm2);
    let translation = [c3[0] / scale, c3[1] / scale, c3[2] / scale];

    CameraPose3D {
        rotation: [
            [r1[0], r2[0], r3[0]],
            [r1[1], r2[1], r3[1]],
            [r1[2], r2[2], r3[2]],
        ],
        translation,
        focal_length_px: f,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solves_perspective_homography_to_subpixel_precision() {
        let src = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
        let dst = [[0.15, 0.10], [0.88, 0.18], [0.92, 0.85], [0.08, 0.91]];
        let h = solve_homography_4pt(src, dst).unwrap();
        for i in 0..4 {
            let p = h.project(src[i][0], src[i][1]);
            assert!((p[0] - dst[i][0]).abs() < 1e-9);
            assert!((p[1] - dst[i][1]).abs() < 1e-9);
        }

        let pose = estimate_camera_pose_from_homography(&h, 1000.0, 0.5, 0.5);
        assert!(pose.focal_length_px > 0.0);
    }
}
