//! Interleaved experiments in one 2D (`docs/specs/INTERLEAVED_2D.md`): from
//! the parameter files to the script, and with NMRPipe (`SPEX_NMRPIPE=1`) to
//! the peaks in every plane.

use std::f64::consts::PI;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use spex_conv::model::{InterleaveOrder, InterleaveOutput};
use spex_conv::{AxisMode, ConversionSpec, emit_fid_com, spec_from_path};
use spex_core::FdataHeader;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("spex-interleave-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const NX: usize = 256;
const NT: usize = 32;
const SW: (f64, f64) = (8000.0, 2000.0);

/// Offsets from the carrier (Hz) in 1H and 15N, and the intensity in the
/// three experiments.
const PEAKS: [(f64, f64, [f64; 3]); 3] = [
    (1500.0, 437.5, [1.0, 0.8, 0.5]),
    (-1000.0, -625.0, [1.0, 0.5, 0.3]),
    (250.0, 156.25, [0.8, -0.24, 0.08]),
];

/// One FID of experiment `k`: quadrature step `q` of t1 point `j`.
fn fid(k: usize, q: usize, j: usize, echo: bool) -> Vec<u8> {
    let mut row = vec![(0.0, 0.0); NX];
    for (h, n, a) in PEAKS {
        let t1 = j as f64 / SW.1;
        let w = 2.0 * PI * n * t1;
        let (re, im) = match (echo, q) {
            // -i exp(-iw) and -i exp(iw)
            (true, 0) => (-w.sin(), -w.cos()),
            (true, _) => (w.sin(), -w.cos()),
            (false, 0) => (w.cos(), 0.0),
            (false, _) => (w.sin(), 0.0),
        };
        for (i, p) in row.iter_mut().enumerate() {
            let t = i as f64 / SW.0;
            let d = 1.0e5 * a[k] * (-15.0 * t1 - 60.0 * t).exp();
            let (s, c) = (2.0 * PI * h * t).sin_cos();
            p.0 += d * (re * c - im * s);
            p.1 += d * (re * s + im * c);
        }
    }
    row.iter()
        .flat_map(|p| [p.0, p.1])
        .flat_map(|v| (v.round() as i32).to_le_bytes())
        .collect()
}

/// The rows of `count` experiments in `order`, as `(experiment, step, t1)`.
fn rows(order: InterleaveOrder, count: usize) -> Vec<(usize, usize, usize)> {
    let mut v = Vec::new();
    match order {
        InterleaveOrder::Inner => {
            (0..NT).for_each(|j| (0..2).for_each(|q| (0..count).for_each(|k| v.push((k, q, j)))))
        }
        InterleaveOrder::Middle => {
            (0..NT).for_each(|j| (0..count).for_each(|k| (0..2).for_each(|q| v.push((k, q, j)))))
        }
        InterleaveOrder::Outer => {
            (0..count).for_each(|k| (0..NT).for_each(|j| (0..2).for_each(|q| v.push((k, q, j)))))
        }
    }
    v
}

/// The loops of a pulse program that records in `order`.
fn program(order: InterleaveOrder, count: usize, echo: bool) -> String {
    let step = format!("  1m iu0\n  lo to 3 times {count}\n");
    let quadrature = if echo {
        "  1m igrad EA\n  lo to 4 times 2\n"
    } else {
        "  1m ip5\n  lo to 4 times 2\n"
    };
    let t1 = format!("  1m id0\n  lo to 5 times {NT}\n");
    let loops = match order {
        InterleaveOrder::Inner => [&step, quadrature, &t1].concat(),
        InterleaveOrder::Middle => [quadrature, &step, &t1].concat(),
        InterleaveOrder::Outer => [quadrature, &t1, &step].concat(),
    };
    format!("1 ze\n2 d1\n  go=2 ph31\n  d11 wr #0 if #0 zd\n{loops}exit\n")
}

/// A Bruker 2D with these rows.
fn write_data(
    dir: &Path,
    program: &str,
    echo: bool,
    rows: impl IntoIterator<Item = (usize, usize, usize)>,
) {
    std::fs::create_dir_all(dir).unwrap();
    let mut count = 0;
    let ser: Vec<u8> = rows
        .into_iter()
        .flat_map(|(k, q, j)| {
            count += 1;
            fid(k, q, j, echo)
        })
        .collect();
    std::fs::write(dir.join("ser"), ser).unwrap();
    std::fs::write(dir.join("pulseprogram"), program).unwrap();
    let axis = |td: usize, sw: f64, sfo: f64, car: f64, nucleus: &str, rest: &str| {
        format!(
            "##$TD= {td}\n##$SW_h= {sw}\n##$SFO1= {sfo}\n##$O1= {}\n##$BF1= {}\n\
             ##$NUC1= <{nucleus}>\n{rest}##END=\n",
            sfo * car,
            sfo
        )
    };
    let x = "##$BYTORDA= 0\n##$DTYPA= 0\n##$DECIM= 1\n##$DSPFVS= 0\n##$NS= 1000\n##$NC= 0\n\
             ##$TE= 298\n##$NBL= 1\n";
    let mode = if echo { 6 } else { 5 };
    let y = format!("##$FnMODE= {mode}\n");
    std::fs::write(dir.join("acqus"), axis(2 * NX, SW.0, 600.13, 4.7, "1H", x)).unwrap();
    std::fs::write(
        dir.join("acqu2s"),
        axis(count, SW.1, 60.82, 118.0, "15N", &y),
    )
    .unwrap();
}

const ORDERS: [InterleaveOrder; 3] = [
    InterleaveOrder::Inner,
    InterleaveOrder::Middle,
    InterleaveOrder::Outer,
];

fn staged(
    tag: &str,
    order: InterleaveOrder,
    count: usize,
    echo: bool,
) -> (TempDir, ConversionSpec) {
    let t = TempDir::new(tag);
    write_data(&t.0, &program(order, count, echo), echo, rows(order, count));
    let spec = spec_from_path(&t.0).unwrap();
    (t, spec)
}

/// The script as text, cut down to the stages after each converter.
fn stages(script: &str) -> Vec<&str> {
    script
        .lines()
        .filter(|l| l.starts_with(['|', 's', 'i']) || l.starts_with("  -out"))
        .collect()
}

#[test]
fn the_parameter_files_lead_to_the_script() {
    let (_t, spec) = staged("text", InterleaveOrder::Inner, 2, true);
    let found = spec.interleave_found.as_ref().unwrap();
    assert!(found.certain, "{}", found.evidence);
    assert_eq!(spec.interleave.as_ref(), Some(&found.proposal));
    assert_eq!(spec.output, "./fid/test%03d.fid");
    let script = emit_fid_com(&spec).unwrap();
    assert_eq!(script.matches("bruk2pipe -verb -in ./ser").count(), 2);
    assert_eq!(script.matches("-yMODE        Complex").count(), 2);
    assert_eq!(script.matches("-yN               128").count(), 2);
    assert_eq!(
        stages(&script),
        [
            "| nmrPipe -fn COADD -axis Y -cList 1 0 -time \\",
            "| nmrPipe -fn MAC -macro $NMRTXT/bruk_ranceY.M -noRd -noWr \\",
            "  -out ./fid/test001.fid -ov",
            "if ($status) exit 1",
            "| nmrPipe -fn COADD -axis Y -cList 0 1 -time \\",
            "| nmrPipe -fn MAC -macro $NMRTXT/bruk_ranceY.M -noRd -noWr \\",
            "  -out ./fid/test002.fid -ov",
            "if ($status) exit 1",
            "sethdr `nmrPrintf ./fid/test001.fid 1` -ndim 3 -zN 2 -zT 2 -zMODE Real -zSW 2 \
             -zOBS 1 -zCAR 0 -zLAB ID -fileCount 2 -tau 1.0 -title 001-Exp1",
            "if ($status) exit 1",
            "sethdr `nmrPrintf ./fid/test002.fid 1` -ndim 3 -zN 2 -zT 2 -zMODE Real -zSW 2 \
             -zOBS 1 -zCAR 0 -zLAB ID -fileCount 2 -tau 2.0 -title 002-Exp2",
            "if ($status) exit 1",
        ]
    );
}

/// Off: the script of a 2D without anything else in its pulse program.
#[test]
fn switched_off_it_is_the_script_of_a_plain_2d() {
    let (t, mut spec) = staged("off", InterleaveOrder::Inner, 2, true);
    spec.interleave = None;
    spec.output = "./test.fid".into();
    std::fs::write(t.0.join("pulseprogram"), "").unwrap();
    let plain = spec_from_path(&t.0).unwrap();
    assert_eq!(plain.interleave_found, None);
    assert_eq!(emit_fid_com(&spec).unwrap(), emit_fid_com(&plain).unwrap());
}

#[test]
fn planes_are_in_the_order_of_tau() {
    let (_t, mut spec) = staged("tau", InterleaveOrder::Middle, 3, false);
    spec.interleave.as_mut().unwrap().tau = Some(vec![50.0, 10.0, 20.0]);
    let script = emit_fid_com(&spec).unwrap();
    let lists: Vec<&str> = script
        .lines()
        .filter_map(|l| l.split_once("-cList ")?.1.strip_suffix(" -time \\"))
        .collect();
    assert_eq!(lists, ["0 1 0", "0 0 1", "1 0 0"]);
    let ends: Vec<&str> = script
        .lines()
        .filter_map(|l| Some(l.split_once("-zLAB Tau -fileCount 3 ")?.1))
        .collect();
    assert_eq!(
        ends,
        [
            "-tau 10.0 -title 002-Exp2",
            "-tau 20.0 -title 003-Exp3",
            "-tau 50.0 -title 001-Exp1"
        ]
    );
}

fn nmrpipe_enabled() -> bool {
    std::env::var("SPEX_NMRPIPE").as_deref() == Ok("1")
}

/// Runs a script outside spex, as from a terminal.
fn csh(dir: &Path, script: &str) {
    let base = std::env::var("NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    std::fs::create_dir_all(dir.join("fid")).unwrap();
    std::fs::write(dir.join("run.com"), script).unwrap();
    let status = Command::new("/bin/csh")
        .args([
            "-f",
            "-c",
            &format!("source {base}/com/nmrInit.linux239_64.com; csh -f ./run.com"),
        ])
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "the script failed:\n{script}");
}

fn read_pipe(path: &Path) -> (FdataHeader, Vec<f32>) {
    let bytes = std::fs::read(path).unwrap();
    let h = FdataHeader::parse(&bytes).unwrap();
    let order = h.byte_order();
    let data = bytes[2048..].as_chunks::<4>().0;
    (h, data.iter().map(|c| order.read_f32(*c)).collect())
}

/// The FID of one experiment alone, converted as an ordinary 2D.
fn alone(dir: &Path, k: usize, echo: bool) -> Vec<f32> {
    let one = dir.join(format!("alone{k}"));
    let only = rows(InterleaveOrder::Inner, 1)
        .into_iter()
        .map(|(_, q, j)| (k, q, j));
    write_data(&one, "", echo, only);
    csh(&one, &emit_fid_com(&spec_from_path(&one).unwrap()).unwrap());
    read_pipe(&one.join("test.fid")).1
}

#[test]
fn nmrpipe_splits_every_order() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    for (count, echo) in [(2, true), (3, false), (3, true)] {
        let refs = TempDir::new(&format!("refs-{count}-{echo}"));
        let alone: Vec<Vec<f32>> = (0..count).map(|k| alone(&refs.0, k, echo)).collect();
        for order in ORDERS {
            let what = format!("{order:?} {count} echo={echo}");
            let (t, mut spec) = staged(&format!("{order:?}-{count}-{echo}"), order, count, echo);
            assert!(spec.interleave.is_some(), "{what}");
            // Rows are pairs, so a mode that only marks the header may be chosen.
            if !echo {
                spec.dims[1].mode = AxisMode::StatesTppi;
            }
            csh(&t.0, &emit_fid_com(&spec).unwrap());
            for (k, alone) in alone.iter().enumerate() {
                let (h, data) = read_pipe(&t.0.join(format!("fid/test{:03}.fid", k + 1)));
                assert_eq!(h.dim_count(), 3, "{what}");
                assert!(data == *alone, "{what}: plane {} differs", k + 1);
            }

            let i = spec.interleave.as_mut().unwrap();
            let combinations = if count == 2 {
                i.output = InterleaveOutput::SumDifference;
                vec![vec![1.0, 1.0], vec![1.0, -1.0]]
            } else {
                i.output = InterleaveOutput::Custom;
                i.coefficients = vec![vec![1.0, 0.5, -2.0], vec![0.0, 1.0, 1.0]];
                i.coefficients.clone()
            };
            csh(&t.0, &emit_fid_com(&spec).unwrap());
            for (p, c) in combinations.iter().enumerate() {
                let (_, data) = read_pipe(&t.0.join(format!("fid/test{:03}.fid", p + 1)));
                assert_eq!(data.len(), alone[0].len());
                let worst = (0..data.len())
                    .map(|i| {
                        let sum: f64 = (0..count).map(|k| c[k] * f64::from(alone[k][i])).sum();
                        (sum - f64::from(data[i])).abs()
                    })
                    .fold(0.0, f64::max);
                assert!(worst < 1.0, "{what}: combination {p} is off by {worst}");
            }
        }
    }
}

/// Processes `input` as a 2D and returns the signed value at a point.
fn spectrum(dir: &Path, input: &str) -> impl Fn(f64, f64) -> f64 + use<> {
    csh(
        dir,
        &format!(
            "nmrPipe -in {input} \\\n\
             | nmrPipe -fn SP -off 0.5 -end 1.0 -pow 2 -c 0.5 \\\n\
             | nmrPipe -fn ZF -auto \\\n| nmrPipe -fn FT -auto \\\n| nmrPipe -fn PS -di \\\n\
             | nmrPipe -fn TP \\\n\
             | nmrPipe -fn SP -off 0.5 -end 1.0 -pow 2 -c 0.5 \\\n\
             | nmrPipe -fn ZF -zf 2 -auto \\\n| nmrPipe -fn FT -auto \\\n| nmrPipe -fn PS -p0 -90 -p1 0 -di \\\n\
             | nmrPipe -fn TP -out test.ft2 -ov\n"
        ),
    );
    let (h, data) = read_pipe(&dir.join("test.ft2"));
    let nx = h.x_size() as usize;
    let ny = data.len() / nx;
    move |hz: f64, n: f64| {
        let at = |offset: f64, sw: f64, size: usize| {
            ((size as f64) * (0.5 - offset / sw)).round() as usize
        };
        let (x, y) = (at(hz, SW.0, nx), at(n, SW.1, ny));
        // The largest value nearby: a point more or less does not matter.
        let near = |c: usize, size: usize| c.saturating_sub(2)..(c + 3).min(size);
        let mut best = 0.0f64;
        for j in near(y, ny) {
            for i in near(x, nx) {
                let v = f64::from(data[j * nx + i]);
                if v.abs() > best.abs() {
                    best = v;
                }
            }
        }
        best
    }
}

/// Positions and ratios in every plane, and no mirror images in 15N; as a
/// control, the script without splitting has them.
#[test]
fn nmrpipe_gives_the_right_peaks_in_every_plane() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    for order in ORDERS {
        let (t, mut spec) = staged(&format!("peaks-{order:?}"), order, 2, true);
        csh(&t.0, &emit_fid_com(&spec).unwrap());
        let planes = [1, 2].map(|k| spectrum(&t.0, &format!("fid/test{k:03}.fid")));
        let strongest = planes[0](PEAKS[0].0, PEAKS[0].1);
        for (h, n, a) in PEAKS {
            for (k, plane) in planes.iter().enumerate() {
                let peak = plane(h, n) / strongest;
                assert!(
                    (peak - a[k]).abs() < 0.06,
                    "{order:?}: plane {} at {h}, {n} Hz has {peak:.3}, not {}",
                    k + 1,
                    a[k]
                );
                let mirror = plane(h, -n) / strongest;
                assert!(mirror.abs() < 0.05, "{order:?}: mirror image {mirror:.3}");
            }
        }

        spec.interleave = None;
        spec.output = "./test.fid".into();
        csh(&t.0, &emit_fid_com(&spec).unwrap());
        let plain = spectrum(&t.0, "test.fid");
        let (h, n, _) = PEAKS[0];
        let at = |n: f64| plain(h, n) / strongest;
        match order {
            // Two FIDs of one step for a pair: each peak and its mirror
            // image, at half the offset.
            InterleaveOrder::Inner => {
                assert!(at(n).abs() < 0.1 && at(n / 2.0) > 0.5 && at(-n / 2.0) > 0.5);
            }
            // Every t1 point twice: at half the offset, and once more.
            InterleaveOrder::Middle => {
                assert!(at(n).abs() < 0.1 && at(n / 2.0) > 0.5);
                assert!(at(n / 2.0 - SW.1 / 2.0) > 0.3);
            }
            // At the right place, with the intensity of neither.
            InterleaveOrder::Outer => assert!(at(n) > 1.3),
        }
    }
}
