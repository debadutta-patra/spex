//! Performance & parity benchmark for XZ/YZ planes and batched strips (`P2-03`).
//!
//! Generates a synthetic 256×128×128 `%03d.ft3` cube in a temporary directory
//! and measures XZ and YZ plane extraction plus a 40-strip batch, verifying
//! bit-exact parity with `read_plane`.

use std::time::Instant;

use spex_core::fdata::{
    FD2DPHASE, FDF3SIZE, FDFILECOUNT, FDQUADFLAG, FDSIZE, FDSPECNUM, FdataHeader,
};
use spex_core::reader::{PlaneRequest, QuadComponent, Region2D, SpectrumReader, StripRequest};
use spex_core::storage::Spectrum;

#[test]
fn xz_yz_planes_and_40_strip_batch_match_and_measure_timing() {
    let dir = std::env::temp_dir().join(format!("spex-bench-cube-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let (nx, ny, nz) = (256usize, 128usize, 128usize);
    let mut h = FdataHeader::new(3).unwrap();
    h.set(FDSIZE, nx as f32);
    h.set(FDSPECNUM, ny as f32);
    h.set(FDF3SIZE, nz as f32);
    h.set(FDFILECOUNT, nz as f32);
    h.set(FDQUADFLAG, 1.0);
    h.set(FD2DPHASE, 2.0);
    let hdr_bytes = h.to_bytes();

    // Write 128 plane files of 256x128 floats (~16 MB total).
    let mut row_bytes = vec![0u8; hdr_bytes.len() + nx * ny * 4];
    row_bytes[..hdr_bytes.len()].copy_from_slice(&hdr_bytes);
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                let v = (x as f32) * 0.01 + (y as f32) * 0.1 + (z as f32);
                let off = hdr_bytes.len() + (y * nx + x) * 4;
                row_bytes[off..off + 4].copy_from_slice(&v.to_le_bytes());
            }
        }
        std::fs::write(dir.join(format!("test{:03}.ft3", z + 1)), &row_bytes).unwrap();
    }

    let spec = Spectrum::open(dir.join("test%03d.ft3")).unwrap();

    // Warm up and measure XZ and YZ plane extraction.
    let xz_req = PlaneRequest {
        x_axis: 0,
        y_axis: 2,
        fixed_indices: [0, 64, 0, 0],
        component: QuadComponent::Real,
        region: None,
    };
    let yz_req = PlaneRequest {
        x_axis: 1,
        y_axis: 2,
        fixed_indices: [128, 0, 0, 0],
        component: QuadComponent::Real,
        region: None,
    };
    let _ = spec.read_plane_le(&xz_req).unwrap();
    let _ = spec.read_plane_le(&yz_req).unwrap();

    let iters = 5;
    let t_xz = Instant::now();
    for _ in 0..iters {
        let p = spec.read_plane_le(&xz_req).unwrap();
        assert_eq!((p.width, p.height), (nx, nz));
    }
    let xz_ms = t_xz.elapsed().as_secs_f64() * 1000.0 / iters as f64;

    let t_yz = Instant::now();
    for _ in 0..iters {
        let p = spec.read_plane_le(&yz_req).unwrap();
        assert_eq!((p.width, p.height), (ny, nz));
    }
    let yz_ms = t_yz.elapsed().as_secs_f64() * 1000.0 / iters as f64;

    // 40-strip XZ batch: single-pass read_strips_batch must be bit-exact to read_plane crops.
    let reqs: Vec<StripRequest> = (0..40)
        .map(|i| {
            let cx = 8 + (i * 5) % (nx - 16);
            let cy = (i * 3) % ny;
            StripRequest {
                id: format!("s{i}"),
                x_axis: 0,
                y_axis: 2,
                fixed_indices: [0, cy, 0, 0],
                x_range: [cx - 4, cx + 4],
                y_range: [0, nz],
            }
        })
        .collect();
    let t_batch = Instant::now();
    let batch = spec.read_strips_batch(&reqs).unwrap();
    let batch_ms = t_batch.elapsed().as_secs_f64() * 1000.0;

    // Bit-exact verification against read_plane crops.
    for (i, r) in reqs.iter().enumerate() {
        let crop = spec
            .read_plane_le(&PlaneRequest {
                x_axis: r.x_axis,
                y_axis: r.y_axis,
                fixed_indices: r.fixed_indices,
                component: QuadComponent::Real,
                region: Some(Region2D {
                    x: r.x_range,
                    y: r.y_range,
                }),
            })
            .unwrap();
        let info = &batch.strips[i];
        let slice = &batch.data[info.offset..info.offset + info.width * info.height];
        assert_eq!(slice, crop.data.as_slice());
    }

    eprintln!(
        "[P2-03 bench 256x128x128] XZ={xz_ms:.2} ms/plane, YZ={yz_ms:.2} ms/plane, 40-strip batch={batch_ms:.2} ms"
    );
    std::fs::remove_dir_all(&dir).unwrap();
}
