//! P3-04 gate test: confirms 64-bit `pcaNMR` spatial scores and frame loadings
//! match `spex-core::roi::compute_stack_pca` with |r| > 0.999 on the committed
//! 6-frame rank-2 image stack fixture.

use std::path::PathBuf;

use spex_core::reader::read_plane;
use spex_core::roi::compute_stack_pca;
use spex_core::storage::Spectrum;
use spex_core::{PlaneRequest, QuadComponent};
use spex_runner::{ComRunner, Toolchain};
use spex_service::roi::run_pcanmr;

fn golden_stack_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/imagestack")
}

fn abs_pearson(a: &[f32], b: &[f32]) -> f64 {
    assert_eq!(a.len(), b.len());
    let n = a.len() as f64;
    let ma = a.iter().map(|&v| f64::from(v)).sum::<f64>() / n;
    let mb = b.iter().map(|&v| f64::from(v)).sum::<f64>() / n;
    let mut num = 0.0;
    let mut da = 0.0;
    let mut db = 0.0;
    for (&x, &y) in a.iter().zip(b) {
        let xa = f64::from(x) - ma;
        let yb = f64::from(y) - mb;
        num += xa * yb;
        da += xa * xa;
        db += yb * yb;
    }
    (num / (da.sqrt() * db.sqrt()).max(1e-30)).abs()
}

#[tokio::test]
async fn live_pcanmr_matches_native_pca_with_r_above_0_999() {
    if std::env::var("SPEX_NMRPIPE").as_deref() != Ok("1") {
        return;
    }
    let nmrbase = std::env::var("SPEX_NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    let bintype = std::env::var("SPEX_NMRBINTYPE").unwrap_or_else(|_| "linux239_64".into());
    let tc = Toolchain::discover(std::path::Path::new(&nmrbase), &bintype)
        .expect("discover 64-bit NMRPipe toolchain");
    let runner = ComRunner::new(tc);

    let dir = golden_stack_dir();
    let tmp = std::env::temp_dir().join(format!("spex_p3_pca_gate_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();

    // Load the 6 frames from the committed 3D stack and write 2D copies for pcaNMR.
    let spec = Spectrum::open(dir.join("frame%03d.ft3")).expect("open stack");
    let mut stack = Vec::new();
    let mut in_files = Vec::new();
    let mut nx = 0usize;
    let mut ny = 0usize;
    for k in 0..6 {
        let plane = read_plane(
            &spec,
            &PlaneRequest {
                x_axis: 0,
                y_axis: 1,
                fixed_indices: [0, 0, k, 0],
                component: QuadComponent::Real,
                region: None,
            },
        )
        .unwrap();
        nx = plane.width;
        ny = plane.height;
        stack.extend_from_slice(&plane.data);

        // Copy frame as a standalone 2D file for pcaNMR.
        let src = dir.join(format!("frame{:03}.ft3", k + 1));
        let mut raw = std::fs::read(&src).unwrap();
        // Set FDDIMCOUNT (float index 9 -> byte 36..40) to 2.0 so pcaNMR treats it as 2D.
        raw[36..40].copy_from_slice(&2.0_f32.to_le_bytes());
        let name = format!("f{:03}.ft2", k + 1);
        std::fs::write(tmp.join(&name), raw).unwrap();
        in_files.push(name);
    }

    let native = compute_stack_pca(&stack, 6, nx, ny, 2, false, false).unwrap();
    let live = run_pcanmr(&runner, &tmp, &in_files, 2, false, false)
        .await
        .expect("pcaNMR run");

    assert_eq!(live.pca.n_components, 2);
    assert_eq!(live.pca.n_frames, 6);
    let m = nx * ny;
    for c in 0..2 {
        let r_load = abs_pearson(
            &native.loadings[c * 6..(c + 1) * 6],
            &live.pca.loadings[c * 6..(c + 1) * 6],
        );
        let r_score = abs_pearson(
            &native.scores[c * m..(c + 1) * m],
            &live.pca.scores[c * m..(c + 1) * m],
        );
        assert!(r_load > 0.999, "PC{} loading |r|={r_load}", c + 1);
        assert!(r_score > 0.999, "PC{} score |r|={r_score}", c + 1);
    }

    let _ = std::fs::remove_dir_all(&tmp);
}
