// HttpDataProvider: spex-server over HTTP, for the standalone and embedded web app.

import { decodeHttpPlane, type PlaneFrame } from "./codec";
import type { components, paths } from "./generated/openapi";
import type { HealthResponse, SpectrumDataProvider, SpectrumMetadata } from "./index";

const HEALTH_PATH = "/api/v1/health" satisfies keyof paths;
const OPEN_PATH = "/api/v1/spectra/open" satisfies keyof paths;
const PLANE_PATH = "/api/v1/spectra/{id}/plane" satisfies keyof paths;

type OpenSpectrumRequest = components["schemas"]["OpenSpectrumRequest"];
type ErrorResponse = components["schemas"]["ErrorResponse"];

const planePath = (id: string) => PLANE_PATH.replace("{id}", encodeURIComponent(id));

export interface HttpDataProviderOptions {
  /** Origin (and optional path prefix) of spex-server. Default: same origin. */
  baseUrl?: string;
  /** Extra headers sent with every request, e.g. auth for embedded use. */
  headers?: HeadersInit;
  /** Injected fetch, for tests and non-browser hosts. Default: globalThis.fetch. */
  fetch?: typeof fetch;
}

export class HttpRequestError extends Error {
  override name = "HttpRequestError";
  constructor(
    readonly status: number,
    readonly url: string,
    detail: string,
  ) {
    super(`HTTP ${status} from ${url}${detail ? `: ${detail}` : ""}`);
  }
}

export class HttpDataProvider implements SpectrumDataProvider {
  private readonly baseUrl: string;
  private readonly headers: HeadersInit;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpDataProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
    this.headers = options.headers ?? {};
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async request(path: string, accept: string, jsonBody?: unknown): Promise<Response> {
    const url = this.baseUrl + path;
    const headers = new Headers(this.headers);
    headers.set("Accept", accept);
    const init: RequestInit = { headers };
    if (jsonBody !== undefined) {
      headers.set("Content-Type", "application/json");
      init.method = "POST";
      init.body = JSON.stringify(jsonBody);
    }
    const response = await this.fetchImpl(url, init);
    if (!response.ok) {
      throw new HttpRequestError(response.status, url, await errorDetail(response));
    }
    return response;
  }

  async health(): Promise<HealthResponse> {
    const response = await this.request(HEALTH_PATH, "application/json");
    return (await response.json()) as HealthResponse;
  }

  async openSpectrum(path: string): Promise<SpectrumMetadata> {
    const body: OpenSpectrumRequest = { path };
    const response = await this.request(OPEN_PATH, "application/json", body);
    return (await response.json()) as SpectrumMetadata;
  }

  async fetchPlane(id: string): Promise<PlaneFrame> {
    const response = await this.request(planePath(id), "application/octet-stream");
    return decodeHttpPlane(await response.arrayBuffer(), response.headers);
  }
}

/** The server's `{ error }` message, or the raw body text. */
async function errorDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as Partial<ErrorResponse>;
    if (typeof parsed.error === "string") {
      return parsed.error;
    }
  } catch {
    // Not JSON; fall through.
  }
  return text.slice(0, 500);
}
