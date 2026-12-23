// The backend of the test host: its login, its pages, and what stands between
// a browser and spex-server (docs/EMBEDDING.md, "The server"). Each user gets
// a spex-server of their own, started when it is first needed.
//
// It is written to be read: Node's own modules only. A real host has its own
// login, session store and proxy, and does the same five things:
//   1. no request reaches spex without a login;
//   2. requests of other sites' pages are refused, then `Origin` is dropped;
//   3. the user, never the request, decides which server is asked;
//   4. the server's token is added here and never sent to the browser;
//   5. a WebSocket needs a ticket, good for one connection.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";

const PREFIX = "/api/spex";
const TICKET_MS = 10_000;
/** The policy docs/EMBEDDING.md asks for. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
].join("; ");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const secret = () => randomBytes(32).toString("base64url");

export interface User {
  password: string;
  /** Everything of this user's that spex may see. */
  folder: string;
  /** `SPEX_ACCESS`. */
  access: "view" | "edit" | "full";
  /** Needed for `full`. */
  nmrbase?: string;
}

interface Spex {
  child: ChildProcess;
  port: Promise<number>;
  token: string;
}

/** Starts a spex-server for one user; the system chooses the port. */
function startSpex(program: string, { folder, access, nmrbase }: User): Spex {
  const token = secret();
  const child = spawn(program, [], {
    // Only what it needs: the host's own secrets are not its business.
    env: {
      PATH: process.env.PATH,
      HOME: folder,
      NO_COLOR: "1",
      SPEX_ADDR: "127.0.0.1:0",
      SPEX_DATA_ROOT: folder,
      SPEX_ACCESS: access,
      SPEX_TOKEN: token,
      ...(nmrbase ? { SPEX_NMRBASE: nmrbase } : {}),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = new Promise<number>((resolve, reject) => {
    createInterface(child.stdout).on("line", (line) => {
      const found = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(line);
      if (found) {
        resolve(Number(found[1]));
      }
    });
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`spex-server ended with ${code}`)));
  });
  return { child, port, token };
}

export interface HostOptions {
  /** `spex-server`. */
  program: string;
  /** The folder with the built pages. */
  pages: string;
  users: Record<string, User>;
}

export async function startHost({ program, pages, users }: HostOptions) {
  /** Session → user name. */
  const sessions = new Map<string, string>();
  /** Ticket → the user it is for and when it ends. */
  const tickets = new Map<string, { user: string; until: number }>();
  /** User name → their spex-server. */
  const servers = new Map<string, Spex>();

  const serverOf = (user: string): Spex => {
    let server = servers.get(user);
    if (!server || server.child.exitCode !== null) {
      server = startSpex(program, users[user]!);
      servers.set(user, server);
    }
    return server;
  };
  const userOf = (req: IncomingMessage) => sessions.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
  /** A browser sends `Origin` with every request that could change something. */
  const foreign = (req: IncomingMessage) => req.headers.origin !== undefined && req.headers.origin !== url;

  const answer = (res: ServerResponse, status: number, body: string | object) => {
    res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain" : "application/json" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

  /** Asks this user's server for `route`: what was checked, not the raw address. */
  const forward = async (req: IncomingMessage, route: string, user: string) => {
    const { port, token } = serverOf(user);
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: `127.0.0.1:${await port}`, authorization: `Bearer ${token}` };
    delete headers.origin;
    delete headers.cookie;
    return http.request({ host: "127.0.0.1", port: await port, method: req.method, path: route.slice(PREFIX.length), headers });
  };

  const bodyOf = async (req: IncomingMessage) => {
    let text = "";
    for await (const part of req) {
      text += part;
    }
    return JSON.parse(text) as { user: string; password: string };
  };

  const server = http.createServer(async (req, res) => {
    try {
      const { pathname, search } = new URL(req.url!, url);
      if (foreign(req)) {
        answer(res, 403, "not from this site");
      } else if (req.method === "POST" && pathname === "/login") {
        const { user, password } = await bodyOf(req);
        if (!Object.hasOwn(users, user) || users[user]!.password !== password) {
          answer(res, 401, "wrong user or password");
          return;
        }
        const session = secret();
        sessions.set(session, user);
        answer(res, 200, { session });
      } else if (req.method === "POST" && pathname === "/ticket") {
        const user = userOf(req);
        if (!user) {
          answer(res, 401, "log in first");
          return;
        }
        const ticket = secret();
        tickets.set(ticket, { user, until: Date.now() + TICKET_MS });
        answer(res, 200, { ticket });
      } else if (pathname.startsWith(`${PREFIX}/`)) {
        const user = userOf(req);
        if (!user) {
          answer(res, 401, "log in first");
          return;
        }
        const up = await forward(req, pathname + search, user);
        up.on("response", (r) => {
          res.writeHead(r.statusCode!, r.headers);
          r.pipe(res);
        });
        up.on("error", () => (res.headersSent ? res.destroy() : answer(res, 502, "spex does not answer")));
        res.on("close", () => up.destroy());
        req.pipe(up);
      } else {
        const file = path.join(pages, pathname === "/" ? "index.html" : pathname);
        const type = TYPES[path.extname(file)];
        if (!file.startsWith(pages + path.sep) || !type || !existsSync(file)) {
          answer(res, 404, "not here");
          return;
        }
        res.writeHead(200, { "Content-Type": type, "Content-Security-Policy": CSP });
        res.end(readFileSync(file));
      }
    } catch (e) {
      console.error(e);
      if (!res.headersSent) {
        answer(res, 500, "the host failed");
      }
    }
  });

  server.on("upgrade", async (req, socket, head) => {
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.on("error", () => socket.destroy());
    const asked = new URL(req.url!, url);
    const key = asked.searchParams.get("ticket") ?? "";
    const ticket = tickets.get(key);
    tickets.delete(key);
    if (foreign(req)) {
      refuse("403 Forbidden");
    } else if (asked.pathname !== `${PREFIX}/api/v1/ws` || !ticket || ticket.until < Date.now()) {
      refuse("401 Unauthorized");
    } else {
      const up = await forward(req, asked.pathname, ticket.user).catch(() => null);
      up?.on("upgrade", (res, upSocket, upHead) => {
        const lines = Object.entries(res.headers).map(([name, value]) => `${name}: ${value}\r\n`);
        socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join("")}\r\n`);
        socket.write(upHead);
        upSocket.write(head);
        socket.pipe(upSocket).pipe(socket);
        upSocket.on("error", () => socket.destroy());
        socket.on("close", () => upSocket.destroy());
      });
      up?.on("response", () => refuse("502 Bad Gateway"));
      up?.on("error", () => refuse("502 Bad Gateway"));
      if (up) {
        up.end();
      } else {
        refuse("502 Bad Gateway");
      }
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    /** For the tests: the address and token of a user's server. */
    async spexOf(user: string) {
      const { port, token } = serverOf(user);
      return { url: `http://127.0.0.1:${await port}`, token };
    },
    async stop() {
      server.closeAllConnections();
      server.close();
      // SIGTERM: spex-server cancels its jobs before it ends.
      await Promise.all(
        [...servers.values()].map(({ child }) => {
          const ended = new Promise((resolve) => child.once("exit", resolve));
          return child.exitCode === null && child.kill("SIGTERM") ? ended : undefined;
        }),
      );
    },
  };
}
