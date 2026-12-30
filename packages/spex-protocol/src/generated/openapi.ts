// This file is generated from openapi/spex-server.openapi.json by
// scripts/codegen-openapi.mjs. Do not edit it by hand; run
// `pnpm --filter @spex/protocol codegen`.

export interface paths {
    "/api/v1/conversion/emit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Render `fid.com` for an (edited) spec. */
        post: operations["emit_fid_com"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/conversion/expand-nus": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Expand a Bruker NUS `ser` into `ser_full` before its `fid.com` runs. */
        post: operations["expand_nus"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/conversion/file-size": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** The size of a file the conversion names, or `null` when there is none. */
        post: operations["conversion_file_size"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/conversion/inspect": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Parse a Bruker, Varian or JEOL Delta dataset into an editable spec. */
        post: operations["inspect_conversion"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/conversion/nus-mask": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Write the sampling mask of converted NUS data after its `fid.com` ran. */
        post: operations["write_nus_mask"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/files/com": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read a `.com` script and its `PS` stages. */
        get: operations["read_com"];
        /** Write a `.com` script (staged, then renamed). */
        put: operations["write_com"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/files/com/patch-ps": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Set `PS -p0/-p1` on every stage acting on `dim`, in the file or in the
         *     given `text`; with `write`, also save the result.
         */
        post: operations["patch_ps"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/files/list": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List a directory inside the workspace roots: the web's file chooser
         *     (Settings' "…" buttons). Directories first, hidden entries left out.
         */
        get: operations["list_directory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/files/tab": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read a GDB `.tab` table. */
        get: operations["read_tab"];
        /**
         * Write a GDB `.tab` table (staged, then renamed). Unchanged rows of an
         *     existing table keep their exact text.
         */
        put: operations["write_tab"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Report that the server is up, and its version. */
        get: operations["health"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/jobs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Running and recent jobs, oldest first. */
        get: operations["list_jobs"];
        put?: never;
        /**
         * Run a `.com` script: `{scriptPath}` runs a file in its own directory,
         *     `{text, cwd}` runs script text in `cwd`. Every `-out` target must lie
         *     inside the workspace roots. Progress arrives on `/ws`.
         */
        post: operations["start_job"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/jobs/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Cancel a running job (`SIGTERM`, then `SIGKILL`). */
        delete: operations["cancel_job"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/defaults": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** basicFT's processing defaults for a FID (file or `%03d` template). */
        post: operations["processing_defaults"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/emit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Render `nmrproc.com` for (edited) parameters. */
        post: operations["emit_proc_script"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/extract": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Write the vector or plane through a point as an NMRPipe file: nmrDraw's
         *     Extract 2D (`ext.dat` in the working folder) and Write. Staged and
         *     renamed; open spectra under the path are reloaded.
         */
        post: operations["extract"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/macro-header": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * nmrDraw's Macro Header: script text that sets the phases and the file
         *     names as variables.
         */
        post: operations["macro_header"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/nus/resample": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * NUS Resampling mode: write the schedule (from a pattern, or every
         *     increment when there is none), then the resampled FID and its mask
         *     (`resampleNMR.com`, natively).
         */
        post: operations["resample_nus"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/nus/script": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * NUS mode's Update: `nmr_nus.com` for the panel (its axis settings as
         *     nmrDraw passes them), and the parameters' NUS-style extrapolation flags.
         */
        post: operations["nus_script"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/parm/read": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Settings ▸ Read Parameters: an nmrDraw `procParm.txt` as panel values. */
        post: operations["read_proc_parm"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/parm/write": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Settings ▸ Save Parameters: write the panel as an nmrDraw `procParm.txt`
         *     (atomically; keys spex does not model are kept from the old file).
         */
        post: operations["write_proc_parm"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/parse": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Read a script back into parameters; `params` is null when the script is
         *     not in basicFT form (edited by hand).
         */
        post: operations["parse_proc_script"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/proc1d": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * nmrDraw's Auto-Process 1D: write the slice to `proc1D.dat` beside the
         *     data and return the job that pipes it through `proc1d.com` (the
         *     folder's, else NMRPipe's) into `proc1D.ft1`. Run it with `POST /jobs`.
         */
        post: operations["proc1d"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/projections": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Write the 2D projections of a 3D/4D spectrum (nmrDraw's `proj3D.tcl
         *     -axis -outDir ftproj`): `projXY.dat`, `projXZ.dat`, `projYZ.dat`, and the
         *     A pairs for 4D, each staged and renamed.
         */
        post: operations["write_projections"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/quant": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Phase 3 fitting and image jobs (`seriesTab`/`nlinLS`, `modelXY`,
         *     `addNMR`, `pcaNMR`, `imClassify`): write the job's input files into
         *     `outDir` and return its script. Run it with `POST /jobs`.
         */
        post: operations["quant"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/processing/templates": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The script editor's menus and help: the templates of nmrDraw's Macro Edit,
         *     read from the NMRPipe installation.
         */
        get: operations["script_templates"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/open": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Open an NMRPipe file (or a `%03d` 3D/4D template) inside the server's
         *     workspace roots. Opening an open file returns its id.
         */
        post: operations["open_spectrum"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Metadata of an open spectrum. */
        get: operations["get_spectrum"];
        put?: never;
        post?: never;
        /** Close an open spectrum. */
        delete: operations["close_spectrum"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/calibrate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Shifts `FDORIG` for chemical shift calibration via atomic staged writes (`P2-01`). */
        post: operations["post_calibrate_spectrum"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/header": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The header as NMRPipe's `showhdr` prints it (nmrDraw's Parameters, `q`). */
        get: operations["get_header"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/peaks/center": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Parabolically centers one interactive peak click or drag release (`P2-01`). */
        post: operations["post_center_peak"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/peaks/pick": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Automated 1D–4D peak picker (`P2-01`), returning a canonical GDB `.tab` table. */
        post: operations["post_pick_peaks"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/plane": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * One 2D plane as raw little-endian `f32` bytes, row-major (Y-outer,
         *     X-inner). Without a query: the real XY plane at the first Z/A point.
         */
        get: operations["get_plane"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/projection": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Binary 1D or 2D projection of an open spectrum (`P2-04`), with
         *     `X-Projection: max|min|sum|skyline` and standard §3.1 plane headers.
         */
        post: operations["post_projection"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/slice1d": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * One 1D vector as raw little-endian `f32` bytes (`X-Dim-Y` = 1). A
         *     complex vector sets `X-Frame-Flags` bit 0 and interleaves real and
         *     imaginary values (`2 * X-Dim-X` values).
         */
        get: operations["get_slice1d"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/strips": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Several cropped real strips as one §3.2 batch frame: `u32` count, then
         *     per strip `u32 width, u32 height, f32 noise_mad, u32 reserved` and its
         *     little-endian `f32` values. Strips come back in request order.
         */
        post: operations["post_strips"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/strips/from-table": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Extracts strips indexed by a root `.tab` table (`P2-03`), returning a §3.2
         *     packed binary batch.
         */
        post: operations["post_strips_from_table"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/spectra/{id}/versions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** The other processed versions of a cube's experiment (`ft`, `lp`, `smile`, ...), which strips compare. */
        get: operations["get_versions"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/ws": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * WebSocket of JSON [`ServiceEvent`] text messages:
         *     `{"type":"job","jobId",...,"event":{"kind":...}}` and
         *     `{"type":"fileUpdated","path","mtimeMs","byteLen","spectrumIds"}`.
         *     Nothing is replayed on connect; clients refetch after reconnecting.
         */
        get: operations["ws"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /**
         * @description Each level includes the ones before it.
         * @enum {string}
         */
        Access: "view" | "edit" | "full";
        /**
         * @description Whether an axis holds frequency-domain (FT'd) or time-domain data.
         * @enum {string}
         */
        AxisDomain: "freq" | "time";
        /** @description Calibration of one physical axis (`NMRPIPE_FORMAT_SPEC.md` §3). */
        AxisMetadata: {
            /** @description Nucleus label, e.g. `HN`. */
            label: string;
            /**
             * Format: int32
             * @description Points along the axis: complex points when `complex`, stored rows or
             *     planes when `interleaved`.
             */
            size: number;
            /**
             * Format: double
             * @description Sweep width (Hz).
             */
            swHz: number;
            /**
             * Format: double
             * @description Frequency of the last point (Hz).
             */
            origHz: number;
            /**
             * Format: double
             * @description Observe frequency (MHz).
             */
            obsMhz: number;
            /** @description True when each point has an imaginary part that a slice can return. */
            complex: boolean;
            /**
             * @description True for the complex Y, Z or A axis of a FID. Its rows (or planes) are
             *     real and imaginary in turn, and each counts as a point, as in nmrDraw:
             *     `size` is twice the complex points, and `complex` is false. Absent
             *     otherwise.
             */
            interleaved?: boolean;
            /** @description Frequency or time domain (`NDFTFLAG`). */
            domain: components["schemas"]["AxisDomain"];
            /**
             * @description The phase `PS` recorded in the header (`NDP0`/`NDP1`), in degrees;
             *     absent when it is not finite. An `-xP0 Auto` script's output holds
             *     the P0 `basicAutoPhase.com` found here.
             */
            phase?: components["schemas"]["HeaderPhase"];
            /**
             * Format: int32
             * @description `NDFTSIZE`: points the axis had when `FT` and `PS` ran, when the
             *     header records it. With [`Self::ext_x1`] it maps a slice's phase to
             *     the script's: `PS -p1` spreads over these points, not over `size`.
             */
            ftSize?: number;
            /**
             * Format: int32
             * @description `NDX1`: the first point `EXT` kept, 1-based, when the header records it.
             */
            extX1?: number;
            /**
             * @description How the axis was sampled and windowed before its transform, when the
             *     header records it.
             */
            timeDomain?: components["schemas"]["AxisTimeDomain"];
        };
        /** @description One axis shift for [`CalibrateSpectrumRequest`]. */
        AxisShift: {
            /**
             * Format: int32
             * @description Physical axis index (`0` = X, `1` = Y, `2` = Z, `3` = A).
             */
            axis: number;
            /**
             * Format: double
             * @description Chemical-shift offset `ppm_true - ppm_current`.
             */
            deltaPpm: number;
        };
        /** @description Time-domain sampling and window of a transformed axis. */
        AxisTimeDomain: {
            /**
             * Format: int32
             * @description `NDAPOD`: valid time-domain points.
             */
            points: number;
            /**
             * Format: double
             * @description Sweep width of the whole transform (Hz), before any `EXT`.
             */
            swHz: number;
            /**
             * Format: int32
             * @description `NDAPODCODE`: 0 none, 1 SP, 2 EM, 3 GM, 7 GMB.
             */
            window: number;
            /**
             * Format: double
             * @description `NDAPODQ1`–`NDAPODQ3`.
             */
            q1: number;
            /** Format: double */
            q2: number;
            /** Format: double */
            q3: number;
        };
        /** @description `bruk2pipe` options. */
        BrukerOptions: {
            bigEndian: boolean;
            digitalFilter?: components["schemas"]["DigitalFilter"] | null;
            float64: boolean;
            /**
             * @description Correct the digital filter during the conversion (`-DMX`), not when
             *     the data is processed (`-AMX`).
             */
            dmx?: boolean;
        };
        /** @description Request body of `POST /spectra/{id}/calibrate`. */
        CalibrateSpectrumRequest: {
            shifts: components["schemas"]["AxisShift"][];
        };
        /** @description Response of `POST /spectra/{id}/calibrate`. */
        CalibrateSpectrumResponse: {
            metadata: components["schemas"]["SpectrumMetadata"];
            /** @description Equivalent NMRPipe `sethdr` command text for the user's records (D2-2). */
            sethdrCommand: string;
            /**
             * Format: int32
             * @description Number of plane files updated atomically.
             */
            filesUpdated: number;
        };
        /**
         * @description `bruker`'s Chemical Shift Calibration: where Bruker carriers come from.
         * @enum {string}
         */
        CarrierCalibration: "h2o" | "o1";
        /** @description Request body of `POST /spectra/{id}/peaks/center`. */
        CenterPeakRequest: {
            /** @description 0-based coordinates `[x, y, z, a]`. */
            coords: number[];
            /**
             * Format: int32
             * @description Local extremum search half-width in points (default `2`).
             */
            searchRadius?: number | null;
        };
        /** @description One interactively centered peak (`POST /spectra/{id}/peaks/center`). */
        CenteredPeak: {
            /** Format: int32 */
            dims: number;
            /** @description 1-based sub-point coordinates `[x, y, z, a]`. */
            axis: number[];
            delta: number[];
            ppm: number[];
            widthPts: number[];
            widthHz: number[];
            /** Format: double */
            height: number;
            /** Format: double */
            dheight: number;
            /** Format: double */
            volume: number;
        };
        /** @description A `.com` script and its `PS` stages. */
        ComScriptDoc: {
            text: string;
            /** @description Every `nmrPipe -fn PS` stage, in script order. */
            psStages: components["schemas"]["PsStage"][];
        };
        /**
         * @description `-aq2D` keyword.
         * @enum {string}
         */
        ConversionAq2D: "Complex" | "States" | "Real" | "TPPI" | "Magnitude";
        /**
         * @description NMRPipe acquisition mode keyword of one axis (`-xMODE` ...).
         * @enum {string}
         */
        ConversionAxisMode: "DQD" | "Complex" | "Real" | "TPPI" | "States" | "States-TPPI" | "Echo-AntiEcho" | "Rance-Kay" | "Sequential";
        /** @description A value and the parameter it comes from (`(O2/BF2) 13C`). */
        ConversionChoice: {
            /** Format: double */
            value: number;
            source: string;
        };
        /**
         * @description The widths, frequencies and centers that NMRPipe's `bruker` and `varian`
         *     offer for the axes, read from the parameter files; the same ones for
         *     every axis. Empty for JEOL data.
         */
        ConversionChoices: {
            swHz: components["schemas"]["ConversionChoice"][];
            obsMhz: components["schemas"]["ConversionObserveChoice"][];
            carPpm: components["schemas"]["ConversionChoice"][];
        };
        /** @description Conversion parameters of one axis. */
        ConversionDim: {
            /**
             * Format: int32
             * @description `-xN`: total stored points (real + imaginary).
             */
            n: number;
            /**
             * Format: int32
             * @description `-xT`: valid time-domain points.
             */
            t: number;
            mode: components["schemas"]["ConversionAxisMode"];
            /** Format: double */
            swHz: number;
            /** Format: double */
            obsMhz: number;
            /** Format: double */
            carPpm: number;
            label: string;
        };
        /** @description Several experiments in the rows of one 2D, to be split with `COADD`. */
        ConversionInterleave: {
            /** @description One plain word for each experiment, in the order recorded. */
            names: string[];
            order: components["schemas"]["ConversionInterleaveOrder"];
            /**
             * Format: int32
             * @description Rows of the data file to use, of all experiments together.
             */
            rows: number;
            output: components["schemas"]["ConversionInterleaveOutput"];
            /** @description For `custom`: for each plane, one coefficient for each experiment. */
            coefficients: number[][];
            /** @description The tau value of each experiment; `null` numbers them. */
            tau?: number[] | null;
        };
        /** @description Interleaved experiments that the loops of the pulse program show. */
        ConversionInterleaveFound: {
            proposal: components["schemas"]["ConversionInterleave"];
            /** @description `false`: ask before anything is split. */
            certain: boolean;
            /** @description Why, in a sentence or two. */
            evidence: string;
            /** @description The loops as text, the same for every program with the same loops. */
            key: string;
        };
        /**
         * @description The order of the rows, for experiments A and B: `inner` is A1 B1 A2 B2,
         *     `middle` is A1 A2 B1 B2, `outer` is all of A and then all of B.
         * @enum {string}
         */
        ConversionInterleaveOrder: "inner" | "middle" | "outer";
        /**
         * @description The planes to make: one for each experiment, the sum and the difference
         *     of two, or sums with the given coefficients.
         * @enum {string}
         */
        ConversionInterleaveOutput: "separate" | "sumDifference" | "custom";
        /**
         * @description An observe frequency with its nucleus and center, which go with it when
         *     it is chosen.
         */
        ConversionObserveChoice: {
            /** Format: double */
            value: number;
            source: string;
            nucleus: string;
            /** Format: double */
            carPpm?: number | null;
        };
        /** @description Vendor-specific options, tagged by `vendor`. */
        ConversionOptions: (components["schemas"]["BrukerOptions"] & {
            /** @enum {string} */
            vendor: "bruker";
        }) | (components["schemas"]["VarianOptions"] & {
            /** @enum {string} */
            vendor: "varian";
        }) | (components["schemas"]["DeltaOptions"] & {
            /** @enum {string} */
            vendor: "delta";
        });
        /** @description Everything needed to render a deterministic `fid.com`. */
        ConversionSpec: {
            vendor: components["schemas"]["ConversionVendor"];
            /** @description Input path as written in the script (relative to the data directory). */
            input: string;
            /** @description Output path or `%03d` template, relative to the data directory. */
            output: string;
            /** @description Axes in X, Y, Z, A order. */
            dims: components["schemas"]["ConversionDim"][];
            aq2d: components["schemas"]["ConversionAq2D"];
            options: components["schemas"]["ConversionOptions"];
            nus?: components["schemas"]["NusSchedule"] | null;
            /**
             * Format: double
             * @description Intensity scale (`| nmrPipe -fn MULT -c`); `null` writes no stage.
             */
            scale?: number | null;
            /**
             * @description Pseudo-3D data: the tau value of each 2D plane, as recorded. The
             *     series is the `Real` one of Y (inner loop) and Z (outer loop).
             */
            tauList?: number[] | null;
            /**
             * Format: double
             * @description The sample temperature (kelvin) the ¹H carrier was calculated from;
             *     `null` when the carriers come from `O1/BF1`. Not in the script.
             */
            temperature?: number | null;
            /** @description Notes about defaults or fallbacks the parser applied. */
            notes: string[];
            /**
             * @description The values to choose from where the parameter files leave a choice.
             *     Not in the script, and need not be sent back.
             */
            choices?: components["schemas"]["ConversionChoices"];
            interleave?: components["schemas"]["ConversionInterleave"] | null;
            interleaveFound?: components["schemas"]["ConversionInterleaveFound"] | null;
        };
        /**
         * @description Spectrometer vendor; selects `bruk2pipe`, `var2pipe` or `delta2pipe`.
         * @enum {string}
         */
        ConversionVendor: "bruker" | "varian" | "delta";
        /** @description Cached data range from the header (`FDMIN`/`FDMAX`). */
        DataRange: {
            /** Format: double */
            min: number;
            /** Format: double */
            max: number;
        };
        /** @description `delta2pipe` options. */
        DeltaOptions: {
            digitalFilter: boolean;
        };
        /** @description One changed line (1-based). */
        DiffLine: {
            /** Format: int32 */
            line: number;
            old: string;
            new: string;
        };
        /** @description Bruker digital-filter parameters, as their `acqus` text. */
        DigitalFilter: {
            decim: string;
            dspfvs: string;
            grpdly: string;
        };
        /** @description One entry of a directory listing (Settings' "…" choosers on the web). */
        DirectoryEntry: {
            name: string;
            /** @description The entry's path in the client's form (as the other routes take it). */
            path: string;
            /** @description A directory (or a link to one). */
            dir: boolean;
        };
        /** @description A directory's entries: directories first, then files, each by name. */
        DirectoryListing: {
            /** @description The directory, in the client's form (`""` is the workspace root). */
            path: string;
            /** @description The directory above, when the client may list it. */
            parent?: string | null;
            entries: components["schemas"]["DirectoryEntry"][];
        };
        /** @description JSON error body. */
        ErrorResponse: {
            error: string;
        };
        /** @description Body of `POST /conversion/expand-nus` and `POST /conversion/nus-mask`. */
        ExpandNusRequest: {
            /** @description Spectrometer directory holding `ser` and `nuslist`. */
            dir: string;
            /** @description The spec the script is rendered from (its `nus` and sizes). */
            spec: components["schemas"]["ConversionSpec"];
        };
        /** @description Result of a NUS expansion. */
        ExpandedNus: {
            /** @description The file written, relative to the directory (`ser_full`). */
            file: string;
        };
        /** @description Body of `POST /processing/extract`. */
        ExtractRequest: {
            /** @description The spectrum (file or `%03d` template). */
            input: string;
            /**
             * @description The file to write (nmrDraw's Extract 2D: `ext.dat` in the working
             *     folder). Replaced atomically.
             */
            output: string;
            /**
             * @description One physical axis (0 = X .. 3 = A) for a 1D vector, or two
             *     (horizontal, vertical) for a 2D plane.
             */
            axes: number[];
            /**
             * @description Point index on each physical axis (X, Y, Z, A); the entries of
             *     `axes` are ignored, missing ones are 0.
             */
            coords: number[];
        };
        /** @description What `POST /processing/extract` wrote. */
        ExtractWritten: {
            /** @description `output` as requested. */
            path: string;
            /** @description 1 or 2. */
            dims: number;
            /** @description Points along the first axis (complex points for a complex vector). */
            width: number;
            /** @description Rows (1 for a vector). */
            height: number;
            /** @description A vector kept its imaginary part. */
            complex: boolean;
        };
        /** @description A rendered `fid.com`. */
        FidComText: {
            text: string;
        };
        /** @description The size of a file of a spectrometer directory. */
        FileSize: {
            /**
             * Format: int64
             * @description Bytes; `null` when there is no such file.
             */
            bytes?: number | null;
        };
        /** @description Body of `POST /conversion/file-size`. */
        FileSizeRequest: {
            /** @description Spectrometer directory. */
            dir: string;
            /** @description A file name as the script has it, relative to the directory. */
            file: string;
        };
        /**
         * @description A file was replaced (by a job's atomic swap, or an external edit). Open
         *     spectra under `path` were reloaded under the same ids; clients refetch
         *     their metadata and data.
         */
        FileUpdated: {
            /**
             * @description The replaced file, or directory for a `%03d` series. Adapters may
             *     rewrite it for display.
             */
            path: string;
            /** Format: int64 */
            mtimeMs: number;
            /** Format: int64 */
            byteLen: number;
            /** @description Open spectra that now read the new data. */
            spectrumIds: string[];
        };
        /** @description A point of a frame: 0-based, may lie between pixels. */
        FramePoint: {
            /** Format: double */
            x: number;
            /** Format: double */
            y: number;
        };
        /**
         * @description One table cell. Numbers are typed by their column's `FORMAT` (`%d`
         *     columns take integers, `%f`/`%e`/`%g` columns any number).
         */
        GdbCell: number | string | null;
        /** @description An NMRPipe GDB table (`NMRPIPE_FORMAT_SPEC.md` §5) as JSON. */
        GdbTableDoc: {
            /** @description `REMARK` lines, verbatim. */
            remarks?: string[];
            /** @description `DATA` lines, verbatim. */
            data?: string[];
            /** @description Column names (`VARS`). */
            vars: string[];
            /** @description printf formats (`FORMAT`), one per column. */
            formats: string[];
            /** @description Typed rows, one cell per column. */
            rows: components["schemas"]["GdbCell"][][];
        };
        /** @description `NDP0`/`NDP1` of one axis (degrees). */
        HeaderPhase: {
            /** Format: double */
            p0: number;
            /** Format: double */
            p1: number;
        };
        /** @description nmrDraw's Parameters (`q`): the header as NMRPipe's `showhdr` prints it. */
        HeaderText: {
            text: string;
        };
        /** @description Liveness report, identical from both backends. */
        HealthResponse: {
            /** @description Always `"ok"` when the backend is answering. */
            status: string;
            /** @description Backend crate version. */
            version: string;
            /**
             * @description Why this computer runs no NMRPipe jobs at all (Windows); null where
             *     it does, whether or not NMRPipe is configured.
             */
            jobsUnsupported: string | null;
            /** @description What the users of this backend may do. */
            access: components["schemas"]["Access"];
        };
        /** @description Body of `POST /conversion/inspect`. */
        InspectConversionRequest: {
            /** @description Spectrometer directory (or JEOL `.jdf` file). */
            dir: string;
            options?: components["schemas"]["InspectOptions"];
        };
        /**
         * @description How the values are filled in that the data does not state itself. Varian
         *     and JEOL data have no such choice.
         */
        InspectOptions: {
            calibration?: components["schemas"]["CarrierCalibration"];
            /**
             * Format: double
             * @description Sample temperature, kelvin; the recorded one when left out.
             */
            temperature?: number | null;
        };
        /**
         * @description One step in a job's life. `started` comes first; exactly one of
         *     `finished`, `failed` or `cancelled` comes last.
         */
        JobEvent: {
            /** @enum {string} */
            kind: "started";
        } | {
            stream: components["schemas"]["LogStream"];
            line: string;
            /** @enum {string} */
            kind: "log";
        } | {
            line: string;
            /** @enum {string} */
            kind: "progress";
        } | {
            /**
             * Format: double
             * @description Degrees, as printed (one decimal).
             */
            p0: number;
            /** @enum {string} */
            kind: "autoPhase";
        } | {
            /**
             * Format: int32
             * @description From 1.
             */
            iteration: number;
            /**
             * Format: double
             * @description Percent of the first iteration's threshold.
             */
            threshold: number;
            /** @enum {string} */
            kind: "istProgress";
        } | {
            /** Format: int32 */
            exitCode: number;
            /** @enum {string} */
            kind: "finished";
        } | {
            message: string;
            /** @enum {string} */
            kind: "failed";
        } | {
            /** @enum {string} */
            kind: "cancelled";
        };
        /** @description A running or recent job. */
        JobInfo: {
            id: string;
            state: components["schemas"]["JobState"];
            /** @description The script file, for script-file jobs. */
            scriptPath: string | null;
            cwd: string;
            /** @description Paths the job replaces when it succeeds. */
            outputs: string[];
            /** Format: int64 */
            startedMs: number;
            /** Format: int64 */
            finishedMs: number | null;
            /** Format: int32 */
            exitCode: number | null;
            /** @description Failure reason, or the stderr tail of a non-zero exit. */
            message: string | null;
        };
        /**
         * @description What to run: a script file (its directory is the working directory), or
         *     script text run in `cwd`.
         */
        JobRequest: {
            scriptPath: string;
        } | {
            text: string;
            cwd: string;
        };
        /**
         * @description Where a job is in its life.
         * @enum {string}
         */
        JobState: "running" | "finished" | "failed" | "cancelled";
        /** @description A [`JobEvent`] of one job. */
        JobUpdate: {
            jobId: string;
            event: components["schemas"]["JobEvent"];
        };
        /**
         * @description Which stream a log line came from.
         * @enum {string}
         */
        LogStream: "stdout" | "stderr";
        /** @description Body of `POST /processing/macro-header`. */
        MacroHeaderRequest: {
            /** @description P0 of the X, Y, Z and A axes (missing ones are 0). */
            p0: number[];
            /** @description P1 of the X, Y, Z and A axes. */
            p1: number[];
            /** @description `INNAME`, as the script names it. */
            input: string;
            /** @description `OUTNAME`, as the script names it. */
            output: string;
        };
        /** @description Result of writing a NUS sampling mask. */
        NusMask: {
            /**
             * @description The mask written, relative to the directory, as `conv.tcl` names it
             *     (`./mask/test%03d.fid` beside `./fid/test%03d.fid`, else `./mask.fid`).
             */
            file: string;
        };
        /**
         * @description A subsampling pattern for the schedule (spex's editor; nmrDraw has the
         *     user edit `nuslist_us` by hand). Rows are the uniform schedule's
         *     (`fakeNUS.com -nus 1.0`: Y fastest), so a 3D pattern picks (Y, Z) pairs.
         */
        NusPattern: {
            /** @enum {string} */
            kind: "all";
        } | {
            /** Format: int32 */
            step: number;
            /** Format: int32 */
            offset: number;
            /** @enum {string} */
            kind: "every";
        } | {
            /** Format: int32 */
            count: number;
            /** Format: int32 */
            seed: number;
            /** @enum {string} */
            kind: "random";
        } | {
            text: string;
            /** @enum {string} */
            kind: "text";
        };
        /** @description A non-uniform sampling schedule: one row per sampled increment. */
        NusSchedule: {
            rows: number[][];
        };
        /** @description `nmr_nus.com`: one reconstruction command (NUS mode). */
        NusScriptParams: {
            method: components["schemas"]["ProcNusMethod"];
            /**
             * Format: int32
             * @description 2 or 3.
             */
            ndim: number;
            /** @description The expanded FID, relative to the script's directory. */
            input: string;
            /** @description The sampling mask (IST, RIST, NESTA, MaxEnt). */
            mask?: string | null;
            /** @description The schedule (SMILE, hmsIST, NESTA, MaxEnt). */
            sample?: string | null;
            output: string;
            /**
             * @description Special ▸ Extrapolate: `-nusZF`, else `-nonusZF` with no indirect
             *     zero fill.
             */
            extrapolate: boolean;
            /** @description The axis settings as `basicFT` flags. */
            axisArgs: string[];
            resample?: components["schemas"]["ProcResample"] | null;
        };
        /**
         * @description The NUS script for the panel, and the flags its parameters give an
         *     extrapolation call.
         */
        NusScriptPlan: {
            nus: components["schemas"]["NusScriptParams"];
            /** @description `nmr_nus.com`'s text. */
            text: string;
            /** @description `ProcExtrapolation.args` for `params` on this FID. */
            extrapArgs: string[];
            /** @description `ProcExtrapolation.td` for this FID: `NDAPOD` of Y (and Z). */
            extrapTd: number[];
            /**
             * @description Whether this server can run the method (its program and spex's
             *     `spex-nus` stand-ins are installed).
             */
            available: boolean;
        };
        /** @description Body of `POST /processing/nus/script`: NUS mode's Update for the panel. */
        NusScriptRequest: {
            /** @description The expanded FID (file or `%03d` template). */
            fid: string;
            /**
             * @description The panel's FT script path; the FID is relative to its directory
             *     (default as for `/processing/defaults`).
             */
            script?: string | null;
            /** @description The panel's axis settings. */
            params: components["schemas"]["ProcParams"];
            method: components["schemas"]["ProcNusMethod"];
            extrapolate: boolean;
            /**
             * @description Default `mask/test%03d.fid` (3D) or `mask.fid` (2D) when the method
             *     takes a mask.
             */
            mask?: string | null;
            /** @description Default `nuslist` when the method takes a schedule. */
            sample?: string | null;
            /**
             * @description Default `ist/test%03d.ft3`, `ist_nonuszf/…`, `smile/…` (3D), or
             *     `ist.ft2` … (2D); in NUS Resampling mode with `_us` after the stem
             *     (`ist_us.ft2`, `ist_nonuszf_us.ft2`).
             */
            output?: string | null;
            resample?: components["schemas"]["ProcResample"] | null;
        };
        /** @description Request to open a spectrum. */
        OpenSpectrumRequest: {
            /**
             * @description File path (or `%03d` template), relative to the backend's data root
             *     or absolute inside it.
             */
            path: string;
        };
        /**
         * @description Result of parse: `null` when the script is not in basicFT form (edited
         *     by hand).
         */
        ParsedProcScript: {
            params?: components["schemas"]["ProcParams"] | null;
            nus?: components["schemas"]["NusScriptParams"] | null;
        };
        /** @description Sets `PS -p0/-p1` on every stage acting on `dim`. */
        PatchPsRequest: {
            /** @description The script file. */
            path: string;
            /**
             * Format: double
             * @description Zero-order phase (degrees).
             */
            p0: number;
            /**
             * Format: double
             * @description First-order phase (degrees).
             */
            p1: number;
            /**
             * Format: int32
             * @description Original dimension (0 = direct/X).
             */
            dim: number;
            /** @description Patch this text (e.g. an unsaved editor buffer) instead of the file. */
            text?: string | null;
            /** @description Also write the result to `path` (staged and renamed). */
            write?: boolean;
        };
        /** @description The patched script and what changed. */
        PatchPsResponse: {
            text: string;
            /** @description Changed lines; patching never adds or removes lines. */
            diff: components["schemas"]["DiffLine"][];
            /**
             * Format: int32
             * @description Number of `PS` stages patched.
             */
            stagesPatched: number;
        };
        /** @description One ppm exclusion box for [`PickPeaksRequest`]. */
        PeakExclusionBox: {
            x: number[];
            y?: number[] | null;
            z?: number[] | null;
            a?: number[] | null;
        };
        /** @description Request body of `POST /spectra/{id}/peaks/pick`. */
        PickPeaksRequest: {
            /**
             * Format: double
             * @description Positive height threshold; defaults to `5 * noise_mad`.
             */
            hi?: number | null;
            /**
             * Format: double
             * @description Optional negative height threshold (magnitude; `0` disables negative peaks).
             */
            lo?: number | null;
            /** @description Whether to pick negative peaks when `lo` is absent (default `true`). */
            pickNegative?: boolean | null;
            /** @description Minimum separation in points `[x, y, z, a]` (default `[1, 1, 1, 1]`). */
            minSeparation?: number[] | null;
            /** @description Optional half-open point region `[[x0, x1], [y0, y1], [z0, z1], [a0, a1]]`. */
            region?: number[][] | null;
            /** @description Optional list of `[z, a]` plane indices to scan (3D/4D). */
            planeIndices?: number[][] | null;
            /** @description Rectangular exclusion masks in ppm. */
            excludePpm?: components["schemas"]["PeakExclusionBox"][];
            /** @description Exact 0-based points `[x, y, z, a]` to exclude. */
            excludePoints?: number[][];
            /** @description Whether to compute box-sum volumes (default `true`). */
            computeVolume?: boolean | null;
            /**
             * @description Picks a 3D/4D spectrum's skyline projection onto this axis pair (`XY`, `XZ`, ...) instead of
             *     the spectrum. In the table, X and Y are the pair's axes. `hi` is then at least a tenth of
             *     the highest point by default, as nmrDraw does it for its strips.
             */
            projection?: string | null;
        };
        /**
         * @description Which part of complex data a plane returns.
         * @enum {string}
         */
        PlaneComponent: "real" | "imag" | "magnitude";
        /** @description A cropped region, in points: half-open ranges along the plane's X and Y. */
        PlaneRegion: {
            x: number[];
            y: number[];
        };
        /**
         * @description A request for one 2D plane (`spex_core::reader::PlaneRequest`).
         *     Axis numbers are physical: 0 = X, 1 = Y, 2 = Z, 3 = A.
         */
        PlaneRequest: {
            /**
             * Format: int32
             * @description Physical axis shown horizontally.
             */
            xAxis: number;
            /**
             * Format: int32
             * @description Physical axis shown vertically.
             */
            yAxis: number;
            /**
             * @description Point index on every axis that is not shown (entries for the shown
             *     axes and for missing dimensions are ignored).
             */
            fixedIndices?: number[];
            component?: components["schemas"]["PlaneComponent"];
            region?: components["schemas"]["PlaneRegion"] | null;
        };
        /** @description Body of `POST /processing/proc1d`. */
        Proc1dRequest: {
            /** @description The spectrum the slice comes from (file or `%03d` template). */
            input: string;
            /** @description Physical axis the slice runs along (0 = X .. 3 = A). */
            axis: number;
            /** @description Point index on each physical axis (X, Y, Z, A); `axis`'s is ignored. */
            coords: number[];
            /**
             * @description P0 of the X, Y, Z and A axes for the macro's `XP0 … AP0` (missing
             *     ones are 0).
             */
            p0?: number[];
            /** @description P1 of the X, Y, Z and A axes (`XP1 … AP1`). */
            p1?: number[];
        };
        /** @description The Auto-Process 1D job: run `text` in `cwd`, then open `output`. */
        Proc1dScript: {
            /**
             * @description nmrDraw's `set XP0 …` lines, `set argv`, then the macro bound to
             *     `proc1D.dat` and `proc1D.ft1`.
             */
            text: string;
            /** @description The data's folder, as the client names it. */
            cwd: string;
            /** @description The macro used: the folder's `proc1d.com`, else NMRPipe's. */
            macroPath: string;
            /** @description The slice written for the macro (`cwd`/`proc1D.dat`). */
            input: string;
            /** @description The processed slice the job writes (`cwd`/`proc1D.ft1`). */
            output: string;
        };
        /**
         * @description Apodization. `SP`: q1/q2/q3 are `-off`/`-end`/`-pow`; other windows
         *     write `APOD -qName W -q1 -q2 -q3`.
         */
        ProcApod: {
            window: components["schemas"]["ProcWindow"];
            q1: string;
            q2: string;
            q3: string;
            /** @description Extra exponential broadening (`-elb`, Hz). */
            elb: string;
            /** @description Extra Gaussian broadening (`-glb`, Hz). */
            glb: string;
            /** @description Gaussian offset (`-goff`). */
            goff: string;
            /**
             * @description First-point scale (`-c`); `null` is basicFT's `Auto` (0.5, or 1.0
             *     when |P1| ≥ 10).
             */
            c?: string | null;
        };
        /**
         * @description `basicAutoPhase.com` options for an X P0 of `Auto`. `null` leaves an
         *     option at its default and out of the script. Coordinates take `pts`,
         *     `Hz`, `ppm` or `%`.
         */
        ProcAutoPhase: {
            /**
             * Format: int32
             * @description `-apOrd`: temporary baseline order, -1 for none (default 0).
             */
            ord: number;
            mode?: components["schemas"]["ProcAutoPhaseMode"] | null;
            /**
             * @description `-apx1`/`-apxn`: X analysis region (default 15%–45% for `HN*`
             *     labels, else 55%–95%).
             */
            x1?: string | null;
            xn?: string | null;
            /** @description `-apy1`/`-apyn`: Y analysis region (default 33%–66%). */
            y1?: string | null;
            yn?: string | null;
            /** @description `-apBDX`: edge width for `balance` (default 0.1ppm). */
            bdx?: string | null;
            /** @description `-apxELB`/`-apxGLB`/`-apyELB`/`-apyGLB`: extra interim broadening, Hz. */
            xElb?: string | null;
            xGlb?: string | null;
            yElb?: string | null;
            yGlb?: string | null;
            /** @description `-apWindow`: automatic baseline window (default 8 points). */
            window?: string | null;
            /** @description `-apbx1`/`-apbxn`: signal-free region for the baseline (both or none). */
            bx1?: string | null;
            bxn?: string | null;
            /** @description `-apsx1`/`-apsxn`: solvent band zeroed before the search (both or none). */
            sx1?: string | null;
            sxn?: string | null;
            /** @description `-apxP0First`/`-apxP0Last`/`-apxP0Step` (default -200, 200, 1). */
            p0First?: string | null;
            p0Last?: string | null;
            p0Step?: string | null;
            /** @description 3D: phase on the XZ plane (`-apxz`, with Z's phase and FT flags). */
            xz: boolean;
            /**
             * Format: int32
             * @description 3D/4D: plane to analyse (`-apzPlane`, or `-apyPlane` with `xz`);
             *     `null` is plane 1.
             */
            plane?: number | null;
            /**
             * Format: int32
             * @description 4D: the A coordinate of the plane (`-apaPlane`); `null` is 1.
             */
            aPlane?: number | null;
        };
        /**
         * @description `basicAutoPhase.com -apMode`: the metric `phaseNMR` optimises.
         * @enum {string}
         */
        ProcAutoPhaseMode: "sumNeg" | "sum" | "min" | "max" | "rms" | "balance";
        /** @description Processing of one axis, in stage order. */
        ProcAxis: {
            /** @description Solvent filter (direct axis only). */
            sol: components["schemas"]["ProcSolvent"];
            lp?: components["schemas"]["ProcLp"] | null;
            apod: components["schemas"]["ProcApod"];
            zf: components["schemas"]["ProcZeroFill"];
            ft: components["schemas"]["ProcFt"];
            /**
             * @description `PS -p0`, degrees as written, or `Auto` (X only: `basicFT`'s
             *     `-xP0 Auto`, found by `basicAutoPhase.com` when the script runs).
             */
            p0: string;
            /** @description `PS -p1`. */
            p1: string;
            ext?: components["schemas"]["ProcExtract"] | null;
            baseline?: components["schemas"]["ProcBaseline"] | null;
        };
        /** @description `POLY -auto [-ord N]`. */
        ProcBaseline: {
            /** Format: int32 */
            ord?: number | null;
        };
        /** @description `EXT -x1 -xn [-sw]` (direct axis). */
        ProcExtract: {
            /** @description A number with an optional `%`, `ppm`, `Hz` or `pts` unit. */
            x1: string;
            xn: string;
            sw: boolean;
        };
        /** @description `basicFT2/3.com -nusZF -ist [-retain] [-yNUSZF zf=N] [-zNUSZF zf=N]`. */
        ProcExtrapolation: {
            method: components["schemas"]["ProcNusMethod"];
            /**
             * Format: int32
             * @description `-yNUSZF zf=N` (default 1).
             */
            yZf?: number | null;
            /**
             * Format: int32
             * @description `-zNUSZF zf=N` (3D; default 1).
             */
            zZf?: number | null;
            /**
             * @description The processing settings as `basicFT` flags for the `ist2D/3D.com`
             *     call (`-xEXTX1 3% -xEXTXN 47% …`): `extrapArgs` of
             *     `/processing/nus/script` for these parameters. IST and RIST only.
             */
            args: string[];
            /**
             * @description SMILE: `NDAPOD` of the indirect axes (Y, then Z) from the FID header
             *     (`extrapTd` of `/processing/nus/script`); `-xT`/`-yT` are these after
             *     the NUS zero fill.
             */
            td?: number[];
        };
        /** @description `FT` flags. */
        ProcFt: {
            neg: boolean;
            alt: boolean;
            auto: boolean;
        };
        /** @description `LP [-mode] [-pred N] [-ord N]` (indirect axes). */
        ProcLp: {
            mode?: components["schemas"]["ProcLpMode"] | null;
            /** Format: int32 */
            pred?: number | null;
            /** Format: int32 */
            ord?: number | null;
        };
        /**
         * @description `LP` mode flag.
         * @enum {string}
         */
        ProcLpMode: "fb" | "f" | "b" | "ps90-180" | "ps0-0";
        /**
         * @description nmrDraw's NUS Reconstruction menu, in its order (`NUS_RECON_VAL`).
         * @enum {string}
         */
        ProcNusMethod: "ist" | "rist" | "smile" | "hmsIst" | "nesta" | "maxEnt";
        /**
         * @description A `basicFT1.com` (1D: `y` null), `basicFT2.com` (2D, or a pseudo-3D
         *     series with `pseudo3d`), `basicFT3.com` (3D: `z` set) or `basicFT4.com`
         *     (4D: `z` and `a` set) processing script.
         */
        ProcParams: {
            /** @description FID file or `%03d` template, relative to the script's directory. */
            input: string;
            /** @description Output file (1D/2D) or `%03d` template (pseudo-3D, 3D, 4D). */
            output: string;
            x: components["schemas"]["ProcAxis"];
            y?: components["schemas"]["ProcAxis"] | null;
            z?: components["schemas"]["ProcAxis"] | null;
            a?: components["schemas"]["ProcAxis"] | null;
            /**
             * @description 3D/4D: template the first pass writes and the last pass reads
             *     (`ft2/…`, `ft3/…`).
             */
            intermediate?: string | null;
            /** @description 3D/4D: write the result with Y and Z exchanged (`-yz`). */
            exchangeYz: boolean;
            /** @description 4D: write the result with Y and A exchanged (`basicFT4.com -ya`). */
            exchangeYa: boolean;
            /** @description A series of 2D planes (`basicFT2.com -pseudo3D`). */
            pseudo3d: boolean;
            autophase?: components["schemas"]["ProcAutoPhase"] | null;
            xyPlane?: components["schemas"]["ProcXyPlane"] | null;
            extrap?: components["schemas"]["ProcExtrapolation"] | null;
            resample?: components["schemas"]["ProcResample"] | null;
        };
        /** @description The panel loaded from a parameter file. */
        ProcParmLoaded: {
            /**
             * @description basicFT's defaults with each field the file changes from nmrDraw's
             *     panel defaults (no auto-phase options: the file has none).
             */
            params: components["schemas"]["ProcParams"];
            /** @description Settings ▸ FT Script in the file (nmrDraw writes `nmr_ft.com`). */
            ftScript?: string | null;
            /** @description What the file asks for that the script will not do. */
            notes: string[];
            /** @description The file as read. */
            text: string;
            nus?: components["schemas"]["ProcParmNus"] | null;
        };
        /** @description NUS mode's keys of `procParm.txt`. */
        ProcParmNus: {
            method: components["schemas"]["ProcNusMethod"];
            /** @description The NUS Script's file name (`nmr_nus.com`). */
            script: string;
            /**
             * @description Special ▸ Extrapolate, which NUS mode writes as `EXTRAP_VAL` (`1`
             *     or `0`). Default on, as nmrDraw's.
             */
            extrapolate?: boolean;
        };
        /**
         * @description Body of `POST /processing/parm/read`: nmrDraw's Settings ▸ Read
         *     Parameters.
         */
        ProcParmReadRequest: {
            /** @description The parameter file (`procParm.txt`). */
            path: string;
            /** @description The FID the panel processes (file or `%03d` template). */
            fid: string;
            /**
             * @description The panel's script path; the FID is relative to its directory
             *     (default as for `/processing/defaults`).
             */
            script?: string | null;
            /** @description Load into a pseudo-3D panel (a 3D FID template as 2D planes). */
            pseudo3d?: boolean | null;
        };
        /** @description Body of `POST /processing/parm/write`: Settings ▸ Save Parameters. */
        ProcParmWriteRequest: {
            /**
             * @description The parameter file; keys spex does not model are kept from the file
             *     it replaces.
             */
            path: string;
            /** @description The FID the parameters are for (its X label sets the menu defaults). */
            fid: string;
            params: components["schemas"]["ProcParams"];
            /** @description Settings ▸ FT Script (`ftScriptName`). */
            ftScript: string;
            nus?: components["schemas"]["ProcParmNus"] | null;
        };
        /** @description The parameter file as written. */
        ProcParmWritten: {
            text: string;
            /** @description What the file could not hold (another window, LP -pred, ...). */
            notes: string[];
        };
        /**
         * @description Which plane `basicFT2.com` extracts: `xy` (`-xy`, `ext_xy.com`), `xz`
         *     (`-xz`, `ext_xz.com`) or `xa` (`-xa`, `ext_xa.com`, 4D only).
         * @enum {string}
         */
        ProcPlaneAxes: "xy" | "xz" | "xa";
        /**
         * @description `resampleNMR.com -in <input> -sample <sample> -out <output> -mask
         *     <mask>`: NUS Resampling mode's first line (nmrDraw's defaults: `test.fid`,
         *     `nuslist_us`, `nus.fid`, `mask.fid`).
         */
        ProcResample: {
            /** @description The uniform FID. */
            input: string;
            /** @description The schedule. */
            sample: string;
            /** @description The resampled FID the script then processes. */
            output: string;
            /** @description The sampling mask it writes. */
            mask: string;
        };
        /** @description Script text: the result of emit, the body of parse. */
        ProcScriptText: {
            text: string;
        };
        /**
         * @description Direct-axis solvent filter (`basicFT -xSOL`).
         * @enum {string}
         */
        ProcSolvent: "none" | "sol" | "polyTime";
        /**
         * @description Window function (`SP`, or an `APOD -qName` window).
         * @enum {string}
         */
        ProcWindow: "SP" | "EM" | "GM" | "GMB" | "TM" | "TRI" | "JMOD";
        /**
         * @description `basicFT2.com -xy`, `-xz` or `-xa`: one plane of a 3D/4D plane-series
         *     FID (`fid/test%03d.fid`, 4D `fid/test%03d%03d.fid`), extracted by
         *     `ext_xy.com`, `ext_xz.com` or `ext_xa.com` and processed as 2D.
         */
        ProcXyPlane: {
            /** @description Which plane (default `xy`). */
            axes?: components["schemas"]["ProcPlaneAxes"];
            /**
             * @description The scratch FID the extraction script writes and the pipeline reads
             *     (the runner keeps it in the job's own directory).
             */
            temp: string;
            /**
             * Format: int32
             * @description `-yPlane`: the Y coordinate of an XZ or XA plane, counting FID
             *     records from 1; 1 (the default) for an XY plane.
             */
            y?: number;
            /**
             * Format: int32
             * @description `-zPlane`: the Z coordinate, counting FID planes from 1 (1 and 2 are
             *     the real and imaginary parts of the first increment).
             */
            z: number;
            /**
             * Format: int32
             * @description `-aPlane`: the A coordinate (4D), from 1.
             */
            a: number;
            /** @description Remove the scratch FID at the end (`-noclean` keeps it). */
            clean: boolean;
        };
        /** @description `ZF` stage. */
        ProcZeroFill: {
            mode: components["schemas"]["ProcZfMode"];
            /** Format: int32 */
            count: number;
            /** @description `-auto`: round up to a power of two. */
            auto: boolean;
        };
        /**
         * @description `ZF` sizing flag.
         * @enum {string}
         */
        ProcZfMode: "zf" | "size" | "pad";
        /** @description `basicFT`'s defaults for a FID. */
        ProcessingDefaults: {
            params: components["schemas"]["ProcParams"];
            /** @description The script path, in the same form as the request's `fid`. */
            script: string;
            /** @description What the defaults could not cover (a real Z axis ...). */
            notes: string[];
            nus?: components["schemas"]["NusScriptParams"] | null;
            /**
             * @description A resampling schedule (`nuslist_us`) beside uniform data: nmrDraw's
             *     NUS Resampling mode (`-resample`, `P1-30`), not NUS mode, though a
             *     resample left `mask.fid` there.
             */
            resample?: boolean;
        };
        /** @description Body of `POST /processing/defaults`. */
        ProcessingDefaultsRequest: {
            /** @description The FID (file or `%03d` template). */
            fid: string;
            /**
             * @description Where the script will be written; default `nmrproc.com` next to the
             *     FID, or above a `fid/` or `data/` template directory.
             */
            script?: string | null;
            /**
             * @description A 3D FID template processed as a series of 2D planes
             *     (`basicFT2.com -pseudo3D`). Default: whether the FID is one, that is,
             *     its planes are complex in Y and Z is real.
             */
            pseudo3d?: boolean | null;
        };
        /** @description One file written. */
        ProjectionFile: {
            /** @description `XY`, `XZ`, `YZ` (and `XA`, `YA`, `ZA` for 4D). */
            pair: string;
            /** @description `outDir` joined with `projXY.dat`, ... */
            path: string;
        };
        /**
         * @description How points along the projected axes combine.
         * @enum {string}
         */
        ProjectionKind: "skyline" | "sum";
        /** @description Body of `POST /processing/projections`. */
        ProjectionsRequest: {
            /** @description The 3D/4D spectrum: a `%03d` template or a single file. */
            input: string;
            /**
             * @description Where the files go (nmrDraw: `ftproj` beside the script); created if
             *     missing.
             */
            outDir: string;
            mode?: components["schemas"]["ProjectionKind"] | null;
            /** @description Absolute values (`-abs`): of a finished sum, not of the points it adds. */
            abs?: boolean | null;
            /** @description Divide a sum by the number of points added (`-scale`, the default). */
            scale?: boolean | null;
        };
        /** @description The projections written, in the scripts' order. */
        ProjectionsWritten: {
            files: components["schemas"]["ProjectionFile"][];
        };
        /** @description One `PS` stage of a script. */
        PsStage: {
            /**
             * Format: int32
             * @description Original dimension the stage acts on (0 = direct/X, 1 = Y, ...),
             *     following `TP`/`ZTP`/`ATP` transposes.
             */
            dim: number;
            /** Format: double */
            p0: number | null;
            /** Format: double */
            p1: number | null;
        };
        /** @description A job to run: `text` in `cwd`. */
        QuantPlan: {
            text: string;
            /** @description `outDir`, as the client names it. */
            cwd: string;
            /**
             * @description The files the job writes, as the client names them, in the order the
             *     request's description lists them.
             */
            outputs: string[];
        };
        /**
         * @description Body of `POST /processing/quant`. `outDir` is created when missing (its
         *     parent must exist); every output goes there.
         */
        QuantRequest: {
            /** @description The planes in order: one `%03d` template, or the files. */
            planes: string[];
            /** @description Peak `.tab`; needs `X_AXIS`/`Y_AXIS` or `X_PPM`/`Y_PPM`. */
            table: string;
            method: components["schemas"]["SeriesMethod"];
            outDir: string;
            /** @enum {string} */
            kind: "series";
        } | {
            /** @description `nlin.tab` of a `series` job (or `autoFit`'s). */
            table: string;
            /** @description One per series column. */
            delays: number[];
            /**
             * Format: int32
             * @description Monte Carlo trials (default 50).
             */
            trials?: number | null;
            outDir: string;
            /** @enum {string} */
            kind: "decay";
        } | {
            inPhase: string;
            antiPhase: string;
            outDir: string;
            /** @enum {string} */
            kind: "ipap";
        } | {
            /** @description A `%03d` template of frames. */
            stack: string;
            /** Format: int32 */
            components: number;
            center: boolean;
            scale: boolean;
            outDir: string;
            /** @enum {string} */
            kind: "pca";
        } | {
            /** @description A `%03d` template of frames. */
            stack: string;
            /**
             * @description One polygon per class: the class's reference is the mean of its
             *     pixels in each frame.
             */
            classes: components["schemas"]["FramePoint"][][];
            outDir: string;
            /** @enum {string} */
            kind: "classify";
        };
        /**
         * @description What to resample, as `resampleNMR.com`'s options. Paths are relative to
         *     the request's directory.
         */
        ResampleNusRequest: {
            /** @description The directory the other paths are relative to (the FID's). */
            dir: string;
            /** @description `-in`: uniform time-domain data (`test.fid`, `fid/test%03d.fid`). */
            input: string;
            /**
             * @description `-sample`: the schedule (`nuslist_us`). Written first from `pattern`,
             *     or with every increment when it does not exist.
             */
            schedule: string;
            /** @description `-out`; default `nus.fid` (2D) or `nus/test%03d.fid`. */
            output?: string | null;
            /** @description `-mask`; default `mask.fid` (2D) or `mask/test%03d.fid`. */
            mask?: string | null;
            pattern?: components["schemas"]["NusPattern"] | null;
        };
        /** @description The files a resample wrote. */
        ResampledNus: {
            output: string;
            mask: string;
            schedule: string;
            /**
             * @description True when the schedule was written (from the pattern, or because it
             *     did not exist).
             */
            scheduleWritten: boolean;
            /** @description Sampled increments. */
            sampled: number;
            /** @description Rows of the uniform schedule (every increment). */
            increments: number;
            /** @description The schedule's text as written or read. */
            scheduleText: string;
            /** @description The log nmrDraw keeps of the resample ([`RESAMPLE_LOG`]). */
            log: string;
            /** @description The sampling profile (`profY.dat`, `profYZ.dat`), when written. */
            profile?: string | null;
        };
        /** @description One help text. */
        ScriptHelp: {
            /** @description The program, or program and function: `bruk2pipe`, `nmrPipe.FT`. */
            name: string;
            text: string;
        };
        /** @description One template. */
        ScriptTemplate: {
            label: string;
            /** @description The lines it puts into the script. */
            text: string;
            /** @description Names of its texts in `ScriptTemplates.help`. */
            help: string[];
            /** @description Why spex cannot run it; null when it can. */
            unavailable: string | null;
        };
        /** @description One menu of templates. */
        ScriptTemplateMenu: {
            label: string;
            entries: components["schemas"]["ScriptTemplate"][];
        };
        /** @description NMRPipe's script templates and help texts, as the installation has them. */
        ScriptTemplates: {
            /** @description The menus of `$NMRTXT/proc.tab`, in its order. */
            menus: components["schemas"]["ScriptTemplateMenu"][];
            /** @description Every help text of the installation. */
            help: components["schemas"]["ScriptHelp"][];
            /** @description Why there are none, such as no NMRPipe; null when they were read. */
            unavailable: string | null;
        };
        /**
         * @description How series intensities are measured.
         * @enum {string}
         */
        SeriesMethod: "heights" | "lineshapes";
        /** @description Everything pushed to clients (the `/ws` JSON messages). */
        ServiceEvent: (components["schemas"]["JobUpdate"] & {
            /** @enum {string} */
            type: "job";
        }) | (components["schemas"]["FileUpdated"] & {
            /** @enum {string} */
            type: "fileUpdated";
        });
        /** @description A request for one 1D vector. */
        Slice1DRequest: {
            /**
             * Format: int32
             * @description Physical axis the vector runs along.
             */
            axis: number;
            /** @description Point index on X, Y, Z, A (the entry for `axis` is ignored). */
            coords?: number[];
            /** @description Also return the imaginary part when the axis is complex. */
            complex?: boolean;
        };
        /** @description An open spectrum. */
        SpectrumMetadata: {
            /** @description Session-scoped id used by the other spectrum routes. */
            id: string;
            /** @description Path as the client should display it (a template for multi-file sets). */
            path: string;
            /**
             * Format: int32
             * @description Number of dimensions.
             */
            dims: number;
            /** @description Physical axes in storage order: X, Y, Z, A (`dims` entries). */
            axes: components["schemas"]["AxisMetadata"][];
            /**
             * @description File name template (e.g. `test%03d.ft3`) of a multi-file set; null
             *     for single files.
             */
            fileTemplate: string | null;
            dataRange: components["schemas"]["DataRange"] | null;
            /**
             * Format: double
             * @description Scaled MAD noise of the first plane (or of the 1D vector), computed
             *     on first request and cached per file version.
             */
            noiseMad: number | null;
        };
        /**
         * @description Whether `POST /spectra/{id}/projection` returns a 1D edge projection (`height = 1`)
         *     or a 2D projection of a 3D/4D cube.
         * @enum {string}
         */
        SpectrumProjectionKind: "1d" | "2d";
        /**
         * @description Projection combination mode for binary `POST /spectra/{id}/projection` (`P2-04`).
         * @enum {string}
         */
        SpectrumProjectionMode: "skyline" | "sum" | "max" | "min";
        /** @description Request body of `POST /spectra/{id}/projection` (`P2-04`). */
        SpectrumProjectionRequest: {
            kind: components["schemas"]["SpectrumProjectionKind"];
            mode?: components["schemas"]["SpectrumProjectionMode"];
            /**
             * Format: int32
             * @description For `kind = "1d"`: `0` projects onto X (collapsing Y); `1` projects onto Y (collapsing X).
             */
            axis?: number | null;
            /** @description For `kind = "2d"`: axis pair `"XY"`, `"XZ"`, `"YZ"`, `"XA"`, `"YA"`, or `"ZA"`. */
            pair?: string | null;
            plane?: components["schemas"]["PlaneRequest"] | null;
            /** @description For `kind = "2d"` with `mode = "sum"`: scale by number of summed points (default `false`). */
            scale?: boolean | null;
        };
        /** @description Another processed version of a spectrum. */
        SpectrumVersion: {
            /** @description Its folder's name. */
            name: string;
            /** @description The `%03d` template to open. */
            path: string;
        };
        /** @description A request for one cropped real strip (`spex_core::reader::StripRequest`). */
        StripRequest: {
            /** @description Caller's label; strips come back in request order. */
            id: string;
            /** Format: int32 */
            xAxis: number;
            /** Format: int32 */
            yAxis: number;
            fixedIndices?: number[];
            /** @description Half-open point range along `x_axis`. */
            xRange: number[];
            /** @description Half-open point range along `y_axis`. */
            yRange: number[];
        };
        /** @description Request body of `POST /spectra/{id}/strips/from-table`. */
        StripsFromTableRequest: {
            /** @description Path to the root `.tab` peak table. */
            tabPath: string;
            /**
             * Format: int32
             * @description Horizontal strip axis (physical: `0` = X .. `3` = A).
             */
            xAxis: number;
            /**
             * Format: int32
             * @description Vertical strip axis (physical: `0` = X .. `3` = A).
             */
            yAxis: number;
            /**
             * Format: double
             * @description Strip width along `xAxis` in ppm (converted to a constant point width).
             */
            widthPpm: number;
            /** @description Optional vertical crop `[ppmA, ppmB]` along `yAxis`. */
            yRangePpm?: number[] | null;
            /** @description Optional explicit column names for physical axes 0..3 (default `X_PPM`/`X_AXIS`, ...). */
            xColumn?: string | null;
            yColumn?: string | null;
            zColumn?: string | null;
            aColumn?: string | null;
            /** @description Optional subset of 0-based table row indices to extract (for virtual scrolling). */
            rowIndices?: number[] | null;
        };
        /** @description `var2pipe` options. */
        VarianOptions: {
            /** Format: int32 */
            aqOrder: number;
        };
        /** @description Body of `PUT /files/com`. */
        WriteComRequest: {
            text: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    emit_fid_com: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ConversionSpec"];
            };
        };
        responses: {
            /** @description The script */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["FidComText"];
                };
            };
            /** @description Inconsistent spec */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    expand_nus: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ExpandNusRequest"];
            };
        };
        responses: {
            /** @description The expanded file */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ExpandedNus"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description ser not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not expandable NUS data */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    conversion_file_size: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["FileSizeRequest"];
            };
        };
        responses: {
            /** @description The size, if the file exists */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["FileSize"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    inspect_conversion: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["InspectConversionRequest"];
            };
        };
        responses: {
            /** @description Conversion parameters */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ConversionSpec"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Directory or parameter file not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not a convertible dataset */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    write_nus_mask: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ExpandNusRequest"];
            };
        };
        responses: {
            /** @description The mask written */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["NusMask"];
                };
            };
            /** @description The spec has no NUS schedule */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Converted FID not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description The schedule does not fit the FID */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    read_com: {
        parameters: {
            query: {
                path: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The script */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ComScriptDoc"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description File not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    write_com: {
        parameters: {
            query: {
                path: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WriteComRequest"];
            };
        };
        responses: {
            /** @description The script as written */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ComScriptDoc"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    patch_ps: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PatchPsRequest"];
            };
        };
        responses: {
            /** @description Patched text and line diff */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PatchPsResponse"];
                };
            };
            /** @description No PS stage acts on dim */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description File not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    list_directory: {
        parameters: {
            query?: {
                path?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The directory's entries */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DirectoryListing"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Directory not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    read_tab: {
        parameters: {
            query: {
                path: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The table */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GdbTableDoc"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description File not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not a GDB table */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    write_tab: {
        parameters: {
            query: {
                path: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["GdbTableDoc"];
            };
        };
        responses: {
            /** @description The table as written */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GdbTableDoc"];
                };
            };
            /** @description A cell does not fit its column */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    health: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Server is up */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HealthResponse"];
                };
            };
        };
    };
    list_jobs: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Jobs */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["JobInfo"][];
                };
            };
        };
    };
    start_job: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["JobRequest"];
            };
        };
        responses: {
            /** @description Job started */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["JobInfo"];
                };
            };
            /** @description Script has no -out target */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description A path is outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Script or working directory not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Script runs a forbidden program */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description NMRPipe not configured */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    cancel_job: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Job id */
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The job; a cancelled event follows if it was running */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["JobInfo"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    processing_defaults: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProcessingDefaultsRequest"];
            };
        };
        responses: {
            /** @description Default parameters and script path */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProcessingDefaults"];
                };
            };
            /** @description Not a 1D–4D FID, or the FID is outside the script's directory */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description FID not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not an NMRPipe file */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    emit_proc_script: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProcParams"];
            };
        };
        responses: {
            /** @description The script */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProcScriptText"];
                };
            };
            /** @description A value is not a number, or the axes do not fit */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    extract: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ExtractRequest"];
            };
        };
        responses: {
            /** @description The file written */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ExtractWritten"];
                };
            };
            /** @description The axes or point do not fit the data */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Spectrum not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not an NMRPipe file */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    macro_header: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MacroHeaderRequest"];
            };
        };
        responses: {
            /** @description The header */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProcScriptText"];
                };
            };
            /** @description A value is not a number, or a name cannot stand in a script */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    resample_nus: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ResampleNusRequest"];
            };
        };
        responses: {
            /** @description The files written */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ResampledNus"];
                };
            };
            /** @description A path or pattern does not fit, or the schedule does not fit the FID */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description FID not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description The FID is not uniform NMRPipe data */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    nus_script: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NusScriptRequest"];
            };
        };
        responses: {
            /** @description The NUS script */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["NusScriptPlan"];
                };
            };
            /** @description A value does not fit the method or the FID */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description FID not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description The FID is not an NMRPipe file */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    read_proc_parm: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProcParmReadRequest"];
            };
        };
        responses: {
            /** @description The parameters the file gives */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProcParmLoaded"];
                };
            };
            /** @description Not a parameter file, or its values do not fit the FID */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description FID or parameter file not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description The FID is not an NMRPipe file */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    write_proc_parm: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProcParmWriteRequest"];
            };
        };
        responses: {
            /** @description The file as written */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProcParmWritten"];
                };
            };
            /** @description A value is not a number, or the FT Script is not a file name */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description FID not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    parse_proc_script: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProcScriptText"];
            };
        };
        responses: {
            /** @description The parameters, or null */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ParsedProcScript"];
                };
            };
        };
    };
    proc1d: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Proc1dRequest"];
            };
        };
        responses: {
            /** @description The job to run */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Proc1dScript"];
                };
            };
            /** @description The axis or point do not fit the data */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Spectrum or proc1d.com not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not an NMRPipe file, or the macro runs a forbidden program or has no pipeline to bind */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description NMRPipe is not configured and the folder has no proc1d.com */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    write_projections: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProjectionsRequest"];
            };
        };
        responses: {
            /** @description The files written */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectionsWritten"];
                };
            };
            /** @description Not 3D or 4D data */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Spectrum not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not an NMRPipe file */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    quant: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["QuantRequest"];
            };
        };
        responses: {
            /** @description The job to run */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["QuantPlan"];
                };
            };
            /** @description The request does not fit the data */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description An input file was not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description An input is not an NMRPipe file or `.tab` table */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description NMRPipe not configured */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    script_templates: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The menus and help texts, or why there are none */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScriptTemplates"];
                };
            };
        };
    };
    open_spectrum: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OpenSpectrumRequest"];
            };
        };
        responses: {
            /** @description Spectrum opened */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SpectrumMetadata"];
                };
            };
            /** @description Path outside the workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description File not found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Not a readable NMRPipe file */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    get_spectrum: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id from `POST /spectra/open` */
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Spectrum metadata */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SpectrumMetadata"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    close_spectrum: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Closed */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    post_calibrate_spectrum: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CalibrateSpectrumRequest"];
            };
        };
        responses: {
            /** @description Calibrated spectrum metadata and sethdr command */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CalibrateSpectrumResponse"];
                };
            };
            /** @description Invalid shift or axis */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    get_header: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id from `POST /spectra/open` */
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The header summary */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HeaderText"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    post_center_peak: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CenterPeakRequest"];
            };
        };
        responses: {
            /** @description Centered peak */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CenteredPeak"];
                };
            };
            /** @description Invalid coordinates */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    post_pick_peaks: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PickPeaksRequest"];
            };
        };
        responses: {
            /** @description Picked peak table */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GdbTableDoc"];
                };
            };
            /** @description Invalid region or options */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    get_plane: {
        parameters: {
            query?: {
                /** @description Horizontal axis (default 0). */
                xAxis?: number;
                /** @description Vertical axis (default 1). */
                yAxis?: number;
                x?: number;
                y?: number;
                z?: number;
                a?: number;
                /** @description `real` (default), `imag` or `magnitude`. */
                component?: components["schemas"]["PlaneComponent"];
                x0?: number;
                x1?: number;
                y0?: number;
                y1?: number;
            };
            header?: never;
            path: {
                /** @description Spectrum id from `POST /spectra/open` */
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Plane values */
            200: {
                headers: {
                    /** @description Points per row */
                    "X-Dim-X"?: number;
                    /** @description Number of rows */
                    "X-Dim-Y"?: number;
                    /** @description Always `float32-le` */
                    "X-Dtype"?: string;
                    /** @description Always 0 for planes */
                    "X-Frame-Flags"?: number;
                    /** @description Scaled MAD noise estimate */
                    "X-Noise-Mad"?: number;
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                };
            };
            /** @description Axes, indices or region outside the data */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    post_projection: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SpectrumProjectionRequest"];
            };
        };
        responses: {
            /** @description Binary projection frame */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                };
            };
            /** @description Invalid projection request */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    get_slice1d: {
        parameters: {
            query: {
                /** @description Physical axis the vector runs along. */
                axis: number;
                x?: number;
                y?: number;
                z?: number;
                a?: number;
                /** @description Also return the imaginary part, interleaved, when the axis is complex. */
                complex?: boolean;
            };
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Slice values */
            200: {
                headers: {
                    /** @description Points */
                    "X-Dim-X"?: number;
                    /** @description Always 1 */
                    "X-Dim-Y"?: number;
                    /** @description Always `float32-le` */
                    "X-Dtype"?: string;
                    /** @description Bit 0: complex interleaved */
                    "X-Frame-Flags"?: number;
                    /** @description Scaled MAD noise estimate of the real part */
                    "X-Noise-Mad"?: number;
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                };
            };
            /** @description Axis or indices outside the data */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    post_strips: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["StripRequest"][];
            };
        };
        responses: {
            /** @description Strip batch */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                };
            };
            /** @description A strip lies outside the data */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    post_strips_from_table: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["StripsFromTableRequest"];
            };
        };
        responses: {
            /** @description Strip batch */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                };
            };
            /** @description Invalid axes, width, or row index */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Table path outside workspace roots */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
            /** @description Unknown spectrum id or missing table */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    get_versions: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Spectrum id */
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The versions found beside it */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SpectrumVersion"][];
                };
            };
            /** @description Unknown id */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ErrorResponse"];
                };
            };
        };
    };
    ws: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description WebSocket upgrade; each text message is a ServiceEvent */
            101: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ServiceEvent"];
                };
            };
        };
    };
}
