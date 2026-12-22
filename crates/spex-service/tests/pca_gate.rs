//! P3-04 live gates through the job service (`SPEX_NMRPIPE=1`), on the
//! committed 6-frame rank-2 image stack: 64-bit `pcaNMR` scores and loadings
//! match `spex-core::roi::compute_stack_pca` with |r| > 0.999, with and
//! without centring, and `imClassify` agrees with `classify_euclidean`.

mod common;

use std::path::{Path, PathBuf};

use serde_json::json;
use spex_core::PlaneRequest;
use spex_core::reader::read_plane;
use spex_core::roi::{classify_euclidean, compute_stack_pca};
use spex_core::storage::Spectrum;

const FRAMES: usize = 6;

/// Copies the stack into `root/stack` and returns its values and frame size.
fn copy_stack(root: &Path) -> (Vec<f32>, usize, usize) {
    let golden = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/imagestack");
    std::fs::create_dir(root.join("stack")).unwrap();
    let mut stack = Vec::new();
    let (mut nx, mut ny) = (0, 0);
    for k in 1..=FRAMES {
        let name = format!("frame{k:03}.ft3");
        std::fs::copy(golden.join(&name), root.join("stack").join(&name)).unwrap();
        let spectrum = Spectrum::open(golden.join(&name)).unwrap();
        let plane = read_plane(&spectrum, &PlaneRequest::new(0, 1)).unwrap();
        (nx, ny) = (plane.width, plane.height);
        stack.extend_from_slice(&plane.data);
    }
    (stack, nx, ny)
}

fn plane(path: &Path) -> Vec<f32> {
    read_plane(&Spectrum::open(path).unwrap(), &PlaneRequest::new(0, 1))
        .unwrap()
        .data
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
    let Some(service) = common::live_service() else {
        return;
    };
    let root = common::scratch("pca");
    let (stack, nx, ny) = copy_stack(&root);
    let m = nx * ny;
    for center in [false, true] {
        let plan = common::run(
            &service,
            &root,
            json!({ "kind": "pca", "stack": "stack/frame%03d.ft3", "components": 2,
                    "center": center, "scale": false, "outDir": "pca" }),
        )
        .await;
        let summary = std::fs::read_to_string(root.join(&plan.outputs[0])).unwrap();
        assert!(summary.contains(if center {
            "Centered: Yes"
        } else {
            "Centered: No"
        }));
        let native = compute_stack_pca(&stack, FRAMES, nx, ny, 2, center, false).unwrap();
        let loadings = plane(&root.join(&plan.outputs[1]));
        for c in 0..2 {
            let score = root.join(plan.outputs[2].replace("%03d", &format!("{:03}", c + 1)));
            let r_load = abs_pearson(
                &native.loadings[c * FRAMES..(c + 1) * FRAMES],
                &loadings[c * FRAMES..(c + 1) * FRAMES],
            );
            let r_score = abs_pearson(&native.scores[c * m..(c + 1) * m], &plane(&score));
            assert!(r_load > 0.999, "PC{} loading |r|={r_load}", c + 1);
            assert!(r_score > 0.999, "PC{} score |r|={r_score}", c + 1);
        }
    }
    std::fs::remove_dir_all(&root).unwrap();
}

#[tokio::test]
async fn live_imclassify_picks_the_nearest_class() {
    let Some(service) = common::live_service() else {
        return;
    };
    let root = common::scratch("classify");
    let (stack, nx, ny) = copy_stack(&root);
    let m = nx * ny;
    // One-pixel classes: a tiny square around each centre.
    let centres = [(8_usize, 8_usize), (22, 22), (1, 30)];
    let classes: Vec<serde_json::Value> = centres
        .iter()
        .map(|&(x, y)| {
            let (x, y) = (x as f64, y as f64);
            json!([
                { "x": x - 0.4, "y": y - 0.4 },
                { "x": x + 0.4, "y": y - 0.4 },
                { "x": x + 0.4, "y": y + 0.4 },
                { "x": x - 0.4, "y": y + 0.4 },
            ])
        })
        .collect();
    let plan = common::run(
        &service,
        &root,
        json!({ "kind": "classify", "stack": "stack/frame%03d.ft3", "classes": classes,
                "outDir": "classes" }),
    )
    .await;
    let got = plane(&root.join(&plan.outputs[0]));
    let refs: Vec<Vec<f64>> = centres
        .iter()
        .map(|&(x, y)| {
            (0..FRAMES)
                .map(|f| f64::from(stack[f * m + y * nx + x]))
                .collect()
        })
        .collect();
    let want = classify_euclidean(&stack, FRAMES, nx, ny, &refs).unwrap();
    for (c, &(x, y)) in centres.iter().enumerate() {
        assert_eq!(
            got[y * nx + x],
            (c + 1) as f32,
            "class {}'s own pixel",
            c + 1
        );
    }
    // Pixels equally near two classes may round either way.
    let same = got
        .iter()
        .zip(&want)
        .filter(|(g, w)| **g == **w as f32)
        .count();
    assert!(same as f64 > 0.98 * m as f64, "{same} of {m} pixels agree");
    std::fs::remove_dir_all(&root).unwrap();
}
