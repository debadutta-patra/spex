// A small application that embeds spex. It knows spex only through the
// installed package, and its own backend (../backend) through `login.ts`.
import { lazy, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";

import { login } from "./login";

// The viewer is loaded when a page first shows it.
const Spectra = lazy(() => import("./Spectra"));

const plain = document.title === "Plain page";

function App() {
  const [user, setUser] = useState<string | null>(null);
  const [page, setPage] = useState<"spectra" | "two" | "notes">("spectra");
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");

  if (!user) {
    return (
      <form
        className="host-bar"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const name = String(form.get("user"));
          login(name, String(form.get("password"))).then(
            () => setUser(name),
            (err: Error) => setError(err.message),
          );
        }}
      >
        <input name="user" aria-label="User" />
        <input name="password" type="password" aria-label="Password" />
        <button type="submit">Log in</button>
        <span role="alert">{error}</span>
      </form>
    );
  }
  const viewers = (
    <Suspense fallback="Loading">
      <Spectra two={page === "two"} plain={plain} onUnsaved={setUnsaved} />
    </Suspense>
  );
  if (plain) {
    return viewers;
  }
  return (
    <>
      <div className="host-bar">
        <button onClick={() => setPage("spectra")}>Spectra</button>
        <button onClick={() => setPage("two")}>Two spectra</button>
        <button onClick={() => setPage("notes")}>Notes</button>
        <input aria-label="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <output aria-label="Unsaved work">{unsaved.join("; ")}</output>
      </div>
      <p className="host-text">Notes of {user}</p>
      {page !== "notes" && viewers}
      <p className="host-text">End of the page</p>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
