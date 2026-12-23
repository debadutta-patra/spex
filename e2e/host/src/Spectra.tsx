import { createSpexStore, SpexViewer, type SpexViewerHandle } from "@spex/viewer";
import { HttpDataProvider } from "@spex/viewer/http";
import { useRef, useState } from "react";

import { authorization, ticket } from "./login";

const provider = new HttpDataProvider({
  baseUrl: "/api/spex",
  headers: authorization,
  webSocketUrl: async (url) => `${url}?ticket=${encodeURIComponent(await ticket())}`,
});
// Outside the component: unsaved work outlives a change of page. The page is
// loaded again for another user, so nobody sees the state of the one before.
const left = createSpexStore();
const right = createSpexStore();

interface SpectraProps {
  two: boolean;
  plain: boolean;
  onUnsaved(work: string[]): void;
}

export default function Spectra({ two, plain, onUnsaved }: SpectraProps) {
  const [file, setFile] = useState("hsqc.ft2");
  const viewer = useRef<SpexViewerHandle>(null);
  const height = { height: 640, width: two ? "50%" : 1200 };
  return (
    <>
      {!plain && (
        <div className="host-bar">
          <select aria-label="Spectrum" value={file} onChange={(e) => setFile(e.target.value)}>
            <option>hsqc.ft2</option>
            <option>shifted.ft2</option>
            <option>raw.fid</option>
          </select>
          <button onClick={() => viewer.current?.focus()}>To the spectrum</button>
        </div>
      )}
      <div style={{ display: "flex" }}>
        <div style={height} data-testid="left">
          <SpexViewer ref={viewer} provider={provider} store={left} file={file} onUnsavedChange={onUnsaved} confirmUnload={false} />
        </div>
        {two && (
          <div style={height} data-testid="right">
            <SpexViewer provider={provider} store={right} file="shifted.ft2" workspaces={["nmrDraw"]} theme="auto" />
          </div>
        )}
      </div>
    </>
  );
}
