//! Native expansion of Bruker non-uniformly sampled (NUS) data.
//!
//! NMRPipe's `conv.tcl` expands a sampled `ser` with `nusExpand.tcl`. This
//! module writes the same `ser_full`: the uniform data set with zeros at
//! increments that were not sampled, so `bruk2pipe` can convert it with the
//! full sizes. Byte-for-byte parity with `nusExpand.tcl -mode bruker` is
//! checked in `tests/conv_reference.rs` against a real 3D data set.
//!
//! Layout (`aqORD 0`, the Bruker default):
//! - **Sampled `ser`:** one block per `nuslist` row, in file order. A block
//!   holds one FID per quadrature combination, Y quadrature fastest, then Z,
//!   then A.
//! - **`ser_full`:** FIDs ordered Y quadrature, Y increment, Z quadrature,
//!   Z increment, A quadrature, A increment (fastest first).
//!
//! An increment listed more than once is averaged, as `nusExpand.tcl -avg`
//! does (or summed, [`Combine`]). That path is not covered by real data
//! yet: integer samples are combined in `f64` and truncated toward zero.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use crate::ConvError;
use crate::model::{ConversionSpec, VendorOptions};

use super::schedule::Schedule;

/// Name of the expanded file, next to `ser`.
pub const SER_FULL: &str = "ser_full";

/// How increments listed more than once are combined (`nusExpand.tcl`
/// `-avg`, `-sum`/`-noavg`, `-sqrt`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Combine {
    /// Averaged (the default).
    #[default]
    Avg,
    /// Summed.
    Sum,
    /// Summed and scaled by `1/sqrt(count)`.
    Sqrt,
}

/// Shape and sample format of a Bruker `ser` to expand.
#[derive(Debug, Clone, PartialEq)]
pub struct BrukerLayout {
    /// Bytes per direct-dimension record (padded `TD` times the word size).
    pub record: usize,
    /// 64-bit float samples (`DTYPA = 2`); else 32-bit integers.
    pub float64: bool,
    pub big_endian: bool,
    /// Quadrature components of each indirect dimension (Y, Z, A): 1 or 2.
    pub quad: Vec<usize>,
    /// Increments of each indirect dimension in the output.
    pub incs: Vec<usize>,
}

impl BrukerLayout {
    fn word(&self) -> usize {
        if self.float64 { 8 } else { 4 }
    }
}

/// Expands `dir/ser` into `dir/ser_full` for a Bruker NUS `spec` (as built by
/// [`crate::spec_from_path`]). The file is written to a staging name and
/// renamed, so an existing `ser_full` is never overwritten in place.
/// Returns the path written.
pub fn expand_bruker(dir: &Path, spec: &ConversionSpec) -> Result<PathBuf, ConvError> {
    let VendorOptions::Bruker(opts) = &spec.options else {
        return Err(bad("only Bruker data can be expanded".into()));
    };
    let nus = spec
        .nus
        .as_ref()
        .ok_or_else(|| bad("the spec has no NUS schedule".into()))?;
    if spec.input.trim_start_matches("./") != SER_FULL {
        return Err(bad(format!(
            "the script reads {}, not ./{SER_FULL}",
            spec.input
        )));
    }
    let ndim = spec.dims.len();
    if ndim < 2 || nus.dim_count() != ndim - 1 {
        return Err(bad(format!(
            "nuslist has {} columns for {} indirect dimension(s)",
            nus.dim_count(),
            ndim.saturating_sub(1)
        )));
    }
    let word = if opts.float64 { 8 } else { 4 };
    // Quadrature components and increments of each indirect dimension.
    let quad: Vec<usize> = spec.dims[1..]
        .iter()
        .map(|d| if d.mode.is_complex() { 2 } else { 1 })
        .collect();
    let incs: Vec<usize> = spec.dims[1..]
        .iter()
        .zip(&quad)
        .map(|(d, q)| d.n / q)
        .collect();
    let layout = BrukerLayout {
        record: spec.dims[0].n * word,
        float64: opts.float64,
        big_endian: opts.big_endian,
        quad,
        incs,
    };
    let schedule = Schedule::from_rows(&nus.rows)?;

    let src_path = dir.join("ser");
    let mut src = File::open(&src_path).map_err(|e| ConvError::io(&src_path, e))?;
    let src_bytes = src
        .metadata()
        .map_err(|e| ConvError::io(&src_path, e))?
        .len();
    let block: usize = layout.quad.iter().product();
    let expected = (layout.record * block * schedule.samples.len()) as u64;
    if src_bytes != expected {
        return Err(bad(format!(
            "ser is {src_bytes} bytes, expected {expected} for {} samples",
            schedule.samples.len()
        )));
    }

    let out_path = dir.join(SER_FULL);
    write_staged(&out_path, |out| {
        expand_records(&mut src, out, &layout, &schedule, Combine::Avg)
    })?;
    Ok(out_path)
}

/// Writes `path` through a sibling staging file that is synced and renamed
/// over it (invariant 4).
pub(crate) fn write_staged(
    path: &Path,
    body: impl FnOnce(&mut dyn Write) -> Result<(), ConvError>,
) -> Result<(), ConvError> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let staging = path.with_file_name(format!(".{name}.spex-staging-{}", std::process::id()));
    let result = (|| -> Result<(), ConvError> {
        let file = File::create(&staging).map_err(|e| ConvError::io(&staging, e))?;
        let mut out = BufWriter::new(file);
        body(&mut out)?;
        out.flush().map_err(|e| ConvError::io(&staging, e))?;
        out.into_inner()
            .map_err(|e| ConvError::io(&staging, e.into_error()))?
            .sync_all()
            .map_err(|e| ConvError::io(&staging, e))
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&staging);
        return Err(e);
    }
    std::fs::rename(&staging, path).map_err(|e| {
        let _ = std::fs::remove_file(&staging);
        ConvError::io(path, e)
    })
}

fn bad(reason: String) -> ConvError {
    ConvError::Format {
        format: "NUS expansion",
        reason,
    }
}

/// Writes the uniform (expanded) data for a sampled Bruker `src`: one block
/// of `prod(quad)` records per schedule sample, in sample order (`aqORD 0`).
/// Output records go out in order (Y quadrature fastest, then Y increment,
/// Z quadrature, Z increment, ...), so `out` may be a pipe. Samples outside
/// `layout.incs` or with a negative increment are ignored, as
/// `nusExpand.tcl` never reaches them; samples of weight 0 write zeros.
pub fn expand_records<R: Read + Seek + ?Sized>(
    src: &mut R,
    out: &mut dyn Write,
    layout: &BrukerLayout,
    schedule: &Schedule,
    combine: Combine,
) -> Result<(), ConvError> {
    let nd = layout.incs.len();
    if schedule.nus_dims() != nd || layout.quad.len() != nd {
        return Err(bad(format!(
            "the schedule has {} indirect dimension(s), the data {nd}",
            schedule.nus_dims()
        )));
    }
    let io = |e: std::io::Error| ConvError::Io {
        path: PathBuf::from("<NUS data>"),
        source: e,
    };
    let record = layout.record;
    let block: usize = layout.quad.iter().product();
    let mut locs: HashMap<Vec<usize>, Vec<usize>> = HashMap::new();
    for (loc, s) in schedule.samples.iter().enumerate() {
        let inc = &s.inc[..nd];
        if inc
            .iter()
            .zip(&layout.incs)
            .all(|(&i, &n)| i >= 0 && (i as usize) < n)
        {
            locs.entry(inc.iter().map(|&i| i as usize).collect())
                .or_default()
                .push(loc);
        }
    }
    let zeros = vec![0u8; record];
    let mut buf = vec![0u8; record];
    let total: usize = layout
        .incs
        .iter()
        .zip(&layout.quad)
        .map(|(n, q)| n * q)
        .product();
    let mut inc = vec![0usize; nd];
    for index in 0..total {
        // Mixed radix over (yq, y, zq, z, aq, a), fastest first.
        let mut rest = index;
        let mut q = 0;
        let mut q_stride = 1;
        for k in 0..nd {
            let qk = rest % layout.quad[k];
            rest /= layout.quad[k];
            inc[k] = rest % layout.incs[k];
            rest /= layout.incs[k];
            q += qk * q_stride;
            q_stride *= layout.quad[k];
        }
        let used: Vec<usize> = locs
            .get(&inc)
            .map(|l| {
                l.iter()
                    .copied()
                    .filter(|&loc| schedule.samples[loc].weight != 0.0)
                    .collect()
            })
            .unwrap_or_default();
        let data: &[u8] = match used.as_slice() {
            [] => &zeros,
            [loc] => {
                src.seek(SeekFrom::Start(((loc * block + q) * record) as u64))
                    .map_err(io)?;
                src.read_exact(&mut buf).map_err(io)?;
                &buf
            }
            many => {
                combine_records(src, many, block, q, layout, combine, &mut buf).map_err(io)?;
                &buf
            }
        };
        out.write_all(data).map_err(io)?;
    }
    Ok(())
}

/// Combines component `q` of the blocks at `locs` into `buf`. Integer
/// samples are combined in `f64` and truncated toward zero; this path is
/// not covered by real data yet.
fn combine_records<R: Read + Seek + ?Sized>(
    src: &mut R,
    locs: &[usize],
    block: usize,
    q: usize,
    layout: &BrukerLayout,
    combine: Combine,
    buf: &mut [u8],
) -> std::io::Result<()> {
    let word = layout.word();
    let record = layout.record;
    let mut sum = vec![0f64; record / word];
    let mut tmp = vec![0u8; record];
    for &loc in locs {
        src.seek(SeekFrom::Start(((loc * block + q) * record) as u64))?;
        src.read_exact(&mut tmp)?;
        for (s, w) in sum.iter_mut().zip(tmp.chunks_exact(word)) {
            *s += match (layout.float64, layout.big_endian) {
                (true, true) => f64::from_be_bytes(w.try_into().unwrap()),
                (true, false) => f64::from_le_bytes(w.try_into().unwrap()),
                (false, true) => i32::from_be_bytes(w.try_into().unwrap()) as f64,
                (false, false) => i32::from_le_bytes(w.try_into().unwrap()) as f64,
            };
        }
    }
    let n = locs.len() as f64;
    for (s, w) in sum.iter().zip(buf.chunks_exact_mut(word)) {
        let v = match combine {
            Combine::Avg => s / n,
            Combine::Sum => *s,
            Combine::Sqrt => s / n.sqrt(),
        };
        match (layout.float64, layout.big_endian) {
            (true, true) => w.copy_from_slice(&v.to_be_bytes()),
            (true, false) => w.copy_from_slice(&v.to_le_bytes()),
            (false, true) => w.copy_from_slice(&(v as i32).to_be_bytes()),
            (false, false) => w.copy_from_slice(&(v as i32).to_le_bytes()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// 2 Y increments x 3 Z increments, both complex, 1-word records.
    #[test]
    fn output_order_is_yq_y_zq_z_and_duplicates_combine() {
        let layout = BrukerLayout {
            record: 4,
            float64: false,
            big_endian: false,
            quad: vec![2, 2],
            incs: vec![2, 3],
        };
        // Samples (1,2) and (0,0), then (1,2) again; block = 4 records.
        let schedule = Schedule::from_rows(&[vec![1, 2], vec![0, 0], vec![1, 2]]).unwrap();
        let src: Vec<u8> = (0..12i32).flat_map(|v| (v * 10).to_le_bytes()).collect();
        let run = |combine| {
            let mut out = Vec::new();
            expand_records(
                &mut Cursor::new(&src),
                &mut out,
                &layout,
                &schedule,
                combine,
            )
            .unwrap();
            out.chunks(4)
                .map(|c| i32::from_le_bytes(c.try_into().unwrap()))
                .collect::<Vec<_>>()
        };
        let avg = run(Combine::Avg);
        assert_eq!(avg.len(), 24);
        // (0,0): records 4..8 of src, at yq/zq offsets 0, 1, 4*1... :
        // output index = yq + 2*y + 4*zq + 8*z.
        assert_eq!([avg[0], avg[1], avg[4], avg[5]], [40, 50, 60, 70]);
        // (1,2): average of blocks 0 and 2.
        let at = |yq: usize, zq: usize| yq + 2 + 4 * zq + 16;
        assert_eq!(avg[at(0, 0)], 40);
        assert_eq!(avg[at(1, 1)], 70);
        assert_eq!(run(Combine::Sum)[at(1, 1)], 30 + 110);
        assert_eq!(avg.iter().filter(|&&v| v == 0).count(), 24 - 8);
    }
}
