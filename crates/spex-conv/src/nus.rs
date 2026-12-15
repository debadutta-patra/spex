//! Native expansion of Bruker non-uniformly sampled (NUS) data.
//!
//! NMRPipe's `conv.tcl` expands a sampled `ser` with `nusExpand.tcl`, which
//! runs under `nmrWish` and so is out of bounds for spex (invariant 1). This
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
//! does. That path is not covered by real data yet: integer samples are
//! averaged in `f64` and truncated toward zero.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use crate::ConvError;
use crate::model::{ConversionSpec, VendorOptions};

/// Name of the expanded file, next to `ser`.
pub const SER_FULL: &str = "ser_full";

/// Expands `dir/ser` into `dir/ser_full` for a Bruker NUS `spec` (as built by
/// [`crate::spec_from_path`]). The file is written to a staging name and
/// renamed, so an existing `ser_full` is never overwritten in place.
/// Returns the path written.
pub fn expand_bruker(dir: &Path, spec: &ConversionSpec) -> Result<PathBuf, ConvError> {
    let bad = |reason: String| ConvError::Format {
        format: "NUS expansion",
        reason,
    };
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
    let record = spec.dims[0].n * word;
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
    let block: usize = quad.iter().product();

    let src_path = dir.join("ser");
    let mut src = File::open(&src_path).map_err(|e| ConvError::io(&src_path, e))?;
    let src_bytes = src
        .metadata()
        .map_err(|e| ConvError::io(&src_path, e))?
        .len();
    let expected = (record * block * nus.sample_count()) as u64;
    if src_bytes != expected {
        return Err(bad(format!(
            "ser is {src_bytes} bytes, expected {expected} for {} samples",
            nus.sample_count()
        )));
    }

    let mut locs: HashMap<&[u32], Vec<usize>> = HashMap::new();
    for (loc, row) in nus.rows.iter().enumerate() {
        for (k, (&i, &n)) in row.iter().zip(&incs).enumerate() {
            if i as usize >= n {
                return Err(bad(format!(
                    "nuslist row {} has increment {i} in dimension {}, beyond its {n} increments",
                    loc + 1,
                    k + 2
                )));
            }
        }
        locs.entry(row.as_slice()).or_default().push(loc);
    }

    let out_path = dir.join(SER_FULL);
    let staging = dir.join(format!(".{SER_FULL}.spex-staging"));
    let result = (|| -> std::io::Result<()> {
        let mut out = BufWriter::new(File::create(&staging)?);
        let zeros = vec![0u8; record];
        let mut buf = vec![0u8; record];
        let total: usize = incs.iter().product();
        let mut inc = vec![0u32; incs.len()];
        for i in 0..total {
            // Increment indices, first indirect dimension fastest.
            let mut rest = i;
            for (k, &n) in incs.iter().enumerate() {
                inc[k] = (rest % n) as u32;
                rest /= n;
            }
            let sampled = locs.get(inc.as_slice());
            // Quadrature components in output order: Y fastest, then Z, A.
            // Output order interleaves them with increments (yq, y, zq, z,
            // ...), so write the block as a strided set below.
            for q in 0..block {
                let offset = output_record(&inc, q, &quad, &incs);
                let pos = (offset * record) as u64;
                let data: &[u8] = match sampled.map(Vec::as_slice) {
                    None => &zeros,
                    Some([loc]) => {
                        src.seek(SeekFrom::Start(((loc * block + q) * record) as u64))?;
                        src.read_exact(&mut buf)?;
                        &buf
                    }
                    Some(many) => {
                        average(&mut src, many, block, q, record, opts, &mut buf)?;
                        &buf
                    }
                };
                out.seek(SeekFrom::Start(pos))?;
                out.write_all(data)?;
            }
        }
        out.flush()?;
        out.into_inner()
            .map_err(std::io::IntoInnerError::into_error)?
            .sync_all()
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&staging);
        return Err(ConvError::io(&staging, e));
    }
    std::fs::rename(&staging, &out_path).map_err(|e| ConvError::io(&out_path, e))?;
    Ok(out_path)
}

/// Record index in `ser_full` of quadrature component `q` (Y fastest) at
/// increments `inc`: mixed radix over (yq, y, zq, z, aq, a).
fn output_record(inc: &[u32], q: usize, quad: &[usize], incs: &[usize]) -> usize {
    let mut index = 0;
    let mut stride = 1;
    let mut rest = q;
    for k in 0..incs.len() {
        let qk = rest % quad[k];
        rest /= quad[k];
        index += qk * stride;
        stride *= quad[k];
        index += inc[k] as usize * stride;
        stride *= incs[k];
    }
    index
}

/// Averages component `q` of the blocks at `locs` into `buf`.
fn average(
    src: &mut File,
    locs: &[usize],
    block: usize,
    q: usize,
    record: usize,
    opts: &crate::model::BrukerOptions,
    buf: &mut [u8],
) -> std::io::Result<()> {
    let word = if opts.float64 { 8 } else { 4 };
    let mut sum = vec![0f64; record / word];
    let mut tmp = vec![0u8; record];
    for &loc in locs {
        src.seek(SeekFrom::Start(((loc * block + q) * record) as u64))?;
        src.read_exact(&mut tmp)?;
        for (s, w) in sum.iter_mut().zip(tmp.chunks_exact(word)) {
            *s += match (opts.float64, opts.big_endian) {
                (true, true) => f64::from_be_bytes(w.try_into().unwrap()),
                (true, false) => f64::from_le_bytes(w.try_into().unwrap()),
                (false, true) => i32::from_be_bytes(w.try_into().unwrap()) as f64,
                (false, false) => i32::from_le_bytes(w.try_into().unwrap()) as f64,
            };
        }
    }
    let n = locs.len() as f64;
    for (s, w) in sum.iter().zip(buf.chunks_exact_mut(word)) {
        let v = s / n;
        match (opts.float64, opts.big_endian) {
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

    #[test]
    fn output_order_is_yq_y_zq_z() {
        let (quad, incs) = ([2, 2], [3, 4]);
        // yq=1 at y=0,z=0 is record 1; y=1 is record 2; zq=1 skips 2*3.
        assert_eq!(output_record(&[0, 0], 1, &quad, &incs), 1);
        assert_eq!(output_record(&[1, 0], 0, &quad, &incs), 2);
        assert_eq!(output_record(&[0, 0], 2, &quad, &incs), 6);
        assert_eq!(
            output_record(&[2, 3], 3, &quad, &incs),
            1 + 2 * 2 + 6 + 12 * 3
        );
    }
}
