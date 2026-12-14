# Phase 1 Follow-ups (`P1-09`–`P1-11`)

Wave B (`P1-07b`, `P1-07c`) is merged on `main` and every gate passes. Its sessions found problems outside their tickets. This spec turns them into tickets. Read `AGENTS.md`, `docs/architecture/SYSTEM_ARCHITECTURE.md`, `docs/reference/NMRPIPE_FORMAT_SPEC.md` and `P1_COMPLETION.md` §2 (standing rules and gates) first. Those gates apply to every ticket here.

---

## 1. Findings

### F1. `FDSPECNUM` does not always count stored vectors

Reproduced with NMRPipe 12.6 on `fixtures/golden/2d_hypercomplex.fid` (64 complex × 16 complex points, States):

| File | X | Y | `FDSPECNUM` | Y vectors on disk |
| :--- | :--- | :--- | ---: | ---: |
| the FID | complex | complex | 32 | 32 |
| `FT -auto` | complex | complex | 32 | 32 |
| `FT -auto -di` | **real** | complex | **16** | 32 |
| `EXT -y1 3 -yn 3` of the line above | **real** | complex | **1** | 2 |

When X is real and Y is complex, NMRPipe writes **complex Y points** to `FDSPECNUM`, not stored vectors. `spex-core` treats it as stored vectors in every case (`FdataHeader::stored_size`, then `AxisLayout` halves it). As a result:

- a real-X/complex-Y plane (the normal state after `FT -di` in the direct dimension) is rejected, because the file holds twice the data the header implies;
- a single row cut out with `EXT` has `FDSPECNUM = 1`, which the reader rejects as "an odd vector count".

`NMRPIPE_FORMAT_SPEC.md` (§2, `FDSPECNUM` row and the per-dimension note) states the wrong rule; `P1-00` wrote that note from the complex-X cases only. It is unknown whether `FDF3SIZE`/`FDF4SIZE` follow the same rule when X is real and Z/A is complex.

**Resolved by `P1-09`:** the reader and the format spec follow NMRPipe's rule. `FDF3SIZE`/`FDF4SIZE` always count stored planes.

### F2. `dataRange` reports bruk2pipe's "unset" values

`bruk2pipe` output has `FDSCALEFLAG` set, but `FDMIN = 1e17` and `FDMAX = -1e17`. `FdataHeader::data_range()` trusts the flag, so a freshly converted FID reports `dataRange: {min: 1e17, max: -1e17}`.

**Resolved by `P1-09`:** `dataRange` is `null` for the sentinel values.

### F3. The trial job processes the whole plane

`P1-07b`'s trial `Proc` menu cannot cut out one row: `EXT` gives a file F1 makes unreadable, and `sethdr` is not an allowed tool. So when Y is complex it runs the chain on every row and appends `TP | PS -p0 0.0 -p1 0.0 -di | TP` (`REAL_Y_TAIL` in `packages/spex-ui/src/workspaces/nmrdraw/com-script.ts`), then reads one row. It works, but it costs time proportional to the plane, and the extra stages show up in the job's script.

**Resolved by `P1-10`:** the trial job now cuts the row with `EXT` (`-y1 2k-1 -yn 2k` on complex-X/complex-Y input, `-y1 k -yn k` otherwise) and `REAL_Y_TAIL` is gone.

### F4. D5: Bruker 3D `FnMODE=6` mismatch is unverified

`spex-conv` maps `FnMODE=6` to `Echo-AntiEcho`. That matches `conv.tcl` for the 2D references in `crates/spex-conv/tests/data/bruker_2d*_ref`. An earlier session reported a mismatch for 3D. Nothing in the repository records the details, and there is no 3D Bruker fixture to reproduce it with.

### F5. e2e NMRPipe runs fail confusingly without `SPEX_NMRBASE`

The NMRPipe-only Playwright tests are gated on `SPEX_NMRPIPE=1` alone. If `SPEX_NMRBASE` is not set, the servers start without NMRPipe and the tests fail inside the run step, not with a clear message.

---

## 2. Tickets

### `P1-09`: Reader layout from NMRPipe's real sizing rule (F1, F2)

* **Targets:** `crates/spex-core` (`fdata.rs`, `reader.rs`, `storage.rs` only if multi-file sizing changes, tests and test data), `docs/reference/NMRPIPE_FORMAT_SPEC.md`.
* **Deliverables:**
  1. **Pin the rule with NMRPipe output.** Extend `crates/spex-core/tests/data/nmrpipe/generate.csh` to write small files for every case below, and commit them (each is a few KB):
     - 2D: X complex/real × Y complex/real, untransposed and after `TP`;
     - `EXT` single rows and row ranges from the real-X/complex-Y plane;
     - 3D single-file stream and `%03d` set with X real and Z complex, plus Y real or complex;
     - one 4D stream with X real.

     For each file, record the header sizes and the data byte count. Write the rule down only once every case is explained.
  2. **Fix the layout.** Derive each axis's stored vector count from the rule. As a guard, also check the data byte count of single files: if neither reading fits, return a `CoreError` that names both candidate layouts. Multi-file sets check each file against the same rule.
  3. **`data_range()`** returns `None` when `FDMIN > FDMAX` or either value is non-finite or has magnitude ≥ 1e16 (the bruk2pipe sentinel). Add a unit test with bruk2pipe's values.
  4. **Format spec:** correct the `FDSPECNUM`/`FDF3SIZE`/`FDF4SIZE` rows and the §2 note, and add the rule to §4. Add a line on bruk2pipe's `FDMIN`/`FDMAX` sentinel.
* **Gate:** all `P1_COMPLETION.md` §2 gates. In addition:
  - every new file reads with the right shape;
  - one row taken through `SpectrumReader` from each real-X/complex-Y file equals the same row read with the plain layout arithmetic (real row `2k`, imaginary row `2k+1`);
  - the existing NMRPipe parity tests still pass.

### `P1-10`: Single-row trial jobs (F3)

* **Depends on:** `P1-09` merged.
* **Targets:** `packages/spex-ui/src/workspaces/nmrdraw/` (`com-script.ts`, trial panel), `crates/spex-runner` (trial chain) if the chain is built there, plus e2e specs.
* **Deliverables:**
  - The trial chain cuts the chosen row with `EXT -y1 k -yn k` before the trial stages, and drops `REAL_Y_TAIL`.
  - The result reader opens the one-row output directly. With `P1-09`, `FDSPECNUM = 1` with complex Y is valid.
  - Delete `REAL_Y_TAIL` and the comment explaining the workaround.
* **Gate:** §2 gates. The NMRPipe trial e2e test produces the same overlay trace as before (compare against the current output, saved before the change, within 1e-5), and the job script contains no `TP` stages.

### `P1-11`: Bruker 3D `FnMODE=6` (F4)

* **Blocked on a human step:** a real 3D Bruker dataset with `FnMODE=6` in an indirect dimension (an HNCO or HSQC-NOESY-HSQC is fine; truncate the `ser` to a few planes), plus the `fid.com` that NMRPipe's `bruker` / `conv.tcl` GUI writes for it. That GUI needs `nmrWish`, so generate the script once, on a machine where NMRPipe's own GUI runs, outside spex. spex itself never calls it (invariant 1).
* **Checked and not suitable:** the NMRPipe demo sets `gb3` (2D, `FnMODE=5`) and `cbcaconh` (3D, XWIN-NMR, no `FnMODE`, parameter files describe a pseudo-2D). Both are now conversion fixtures (`bruker_2d_gb3`, `bruker_3d_cbcaconh`), but neither covers `FnMODE=6` in 3D.
* **Targets:** `crates/spex-conv` (Bruker parser and emitter), `crates/spex-conv/tests/data/bruker_3d_ref/`.
* **Deliverables:**
  - Add the dataset as `bruker_3d_ref` with the reference script, in the same form as the 2D references.
  - Find where spex's emitted script differs. Decide which is correct by converting both with `bruk2pipe` (`SPEX_NMRPIPE=1`), processing with a standard 3D script, and checking that the peaks land at the same ppm in every dimension.
  - Fix the emitter, or document why `conv.tcl` is wrong, in the test and in `P1_COMPLETION.md` §6.
* **Gate:** §2 gates. `conv_reference.rs` matches the 3D reference (or the documented exception), and the `SPEX_NMRPIPE=1` conversion of the fixture reads in spex with the expected sizes.

### Small fix on `main` (F5)

`playwright.config.ts`: when `SPEX_NMRPIPE=1`, require `SPEX_NMRBASE`. Stop with a one-line message naming the variable, and pass it to the `spex-server` web server. Note it in `README.md` under Checks.

---

## 3. Sequencing

| Order | Work | Owns | Runs |
| :--- | :--- | :--- | :--- |
| 1 | F5 small fix | `playwright.config.ts`, `README.md` | here, on `main` |
| 2 | `P1-09` | `crates/spex-core`, format spec | its own session |
| 2 | `P1-11` | `crates/spex-conv` | its own session, once the human step is done |
| 3 | `P1-10` | `spex-ui/src/workspaces/nmrdraw/`, trial chain | after `P1-09` merges |

`P1-09` and `P1-11` touch different crates and can run in parallel. `P1-10` needs `P1-09`'s reader.

Phase 1 also still needs its two human steps from `P1-00`: launch the desktop app by hand (`pnpm dev:desktop`), and add a git remote so CI runs.
