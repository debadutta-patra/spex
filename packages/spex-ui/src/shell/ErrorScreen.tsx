// Stands in for a workspace that failed to render. Without it React removes
// the whole page, and a host's page with it. Unsaved work is kept per store
// (state/drafts), so it is still there when the workspace is shown again.

import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from "react";

import { TabRow } from "./TabRow";
import { color, font, space } from "./tokens";

export interface ErrorScreenProps {
  /** The way to the other workspaces. */
  nav: ReactNode;
  /** Told once for each failure, with where it happened. */
  onError?: ((error: Error, componentStack: string) => void) | undefined;
  /** Shows the log file, where the app has one. */
  onShowLog?: (() => Promise<void>) | undefined;
  children: ReactNode;
}

interface ErrorScreenState {
  error: Error | null;
  /** Why the log file did not show. */
  logProblem: string | null;
}

export class ErrorScreen extends Component<ErrorScreenProps, ErrorScreenState> {
  override state: ErrorScreenState = { error: null, logProblem: null };

  static getDerivedStateFromError(e: unknown): ErrorScreenState {
    return { error: asError(e), logProblem: null };
  }

  override componentDidCatch(e: unknown, info: ErrorInfo): void {
    this.props.onError?.(asError(e), info.componentStack ?? "");
  }

  private readonly showLog = () => {
    this.setState({ logProblem: null });
    this.props.onShowLog?.().catch((e: unknown) => this.setState({ logProblem: asError(e).message }));
  };

  override render(): ReactNode {
    const { error, logProblem } = this.state;
    if (!error) {
      return this.props.children;
    }
    return (
      <div style={styles.root} data-testid="spex-error-screen">
        {this.props.nav && <TabRow nav={this.props.nav} />}
        <div role="alert" style={styles.body}>
          <h1 style={styles.title}>This workspace stopped working</h1>
          <pre style={styles.message}>{error.message}</pre>
          <p>Your files, running jobs and unsaved work are not affected. Try again, or show another workspace.</p>
          <div style={styles.buttons}>
            <button type="button" title="Show this workspace again" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
            {this.props.onShowLog && (
              <button type="button" title="Open the folder of spex.log, which says where the error happened" onClick={this.showLog}>
                Show log file
              </button>
            )}
          </div>
          {this.props.onShowLog && (
            <p style={styles.hint}>The log file has the details of this error. It can name your files: look through it before you send it to anyone.</p>
          )}
          {logProblem && <p style={styles.message}>{logProblem}</p>}
        </div>
      </div>
    );
  }
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

const styles = {
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: color.bg, color: color.text, fontFamily: font.ui },
  body: { padding: space.xl, maxWidth: "48rem" },
  title: { margin: 0, fontSize: font.size.lg, fontWeight: 600 },
  buttons: { display: "flex", gap: space.md },
  hint: { color: color.textMuted, fontSize: font.size.md },
  message: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: color.danger },
} satisfies Record<string, CSSProperties>;
