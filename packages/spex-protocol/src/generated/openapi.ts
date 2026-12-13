// This file is generated from openapi/spex-server.openapi.json by
// scripts/codegen-openapi.mjs. Do not edit it by hand; run
// `pnpm --filter @spex/protocol codegen`.

export interface paths {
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
    "/api/v1/spectra/open": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Open an NMRPipe file inside the server's workspace roots. */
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
         * The 2D plane of a real 2D spectrum as raw little-endian `f32` bytes,
         *     row-major (Y-outer, X-inner).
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
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** @description Calibration of one physical axis (`NMRPIPE_FORMAT_SPEC.md` §3). */
        AxisMetadata: {
            /** @description Nucleus label, e.g. `HN`. */
            label: string;
            /**
             * Format: int32
             * @description Points along the axis.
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
        };
        /** @description JSON error body. */
        ErrorResponse: {
            error: string;
        };
        /** @description Liveness check returned by `GET /api/v1/health`. */
        HealthResponse: {
            /** @description Always `"ok"` when the server is answering. */
            status: string;
            /** @description `spex-server` crate version. */
            version: string;
        };
        /** @description Request body of `POST /api/v1/spectra/open`. */
        OpenSpectrumRequest: {
            /**
             * @description File path, relative to the server's first workspace root or absolute
             *     inside one of its roots.
             */
            path: string;
        };
        /** @description An open spectrum. */
        SpectrumMetadata: {
            /** @description Session-scoped id used by the other spectrum routes. */
            id: string;
            /** @description Path as the client should display it. */
            path: string;
            /**
             * Format: int32
             * @description Number of dimensions.
             */
            dims: number;
            /** @description Physical axes in storage order: X first, then Y. */
            axes: components["schemas"]["AxisMetadata"][];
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
    get_plane: {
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
            /** @description Plane values */
            200: {
                headers: {
                    /** @description Points per row */
                    "X-Dim-X"?: number;
                    /** @description Number of rows */
                    "X-Dim-Y"?: number;
                    /** @description Always `float32-le` */
                    "X-Dtype"?: string;
                    /** @description Scaled MAD noise estimate */
                    "X-Noise-Mad"?: number;
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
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
            /** @description Not a real 2D spectrum */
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
}
