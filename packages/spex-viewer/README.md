# @spex/viewer

[spex](https://github.com/debadutta-patra/spex), a viewer and processing interface for NMRPipe spectra, as a React component.

```tsx
import { SpexViewer } from "@spex/viewer";
import { HttpDataProvider } from "@spex/viewer/http";

const provider = new HttpDataProvider({ baseUrl: "/api/spex" });

export function Spectrum({ file }: { file: string }) {
  return (
    <div style={{ height: 600 }}>
      <SpexViewer provider={provider} file={file} />
    </div>
  );
}
```

It needs React 19 and a `spex-server` **of the same version**, which reads the spectra. That server has no users of its own: the application that embeds spex must log its users in and start one server for each. How to do that safely, and every option of the component, is in [`docs/EMBEDDING.md`](https://github.com/debadutta-patra/spex/blob/main/docs/EMBEDDING.md).

Licensed under either of the MIT License or the Apache License 2.0, at your option.
