// The host's own login. spex takes part in it only through these functions.

let session = "";

async function post(path: string, body?: unknown): Promise<Record<string, string>> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authorization() },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return (await res.json()) as Record<string, string>;
}

export function authorization(): Record<string, string> {
  return session ? { Authorization: `Bearer ${session}` } : {};
}

export async function login(user: string, password: string): Promise<void> {
  session = (await post("/login", { user, password })).session!;
}

/** A WebSocket cannot carry the login; a ticket is good for one connection. */
export async function ticket(): Promise<string> {
  return (await post("/ticket")).ticket!;
}
