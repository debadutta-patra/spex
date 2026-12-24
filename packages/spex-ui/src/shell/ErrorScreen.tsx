// Stands in for a workspace that failed to render. Without it React removes
// the whole page, and a host's page with it. Unsaved work is kept per store
// (state/drafts), so it is still there when the workspace is shown again.

import { Component, type CSSProperties, type ReactNode } from "react";

import { TabRow } from "./TabRow";
import { color, font, space } from "./tokens";

export interface ErrorScreenProps {
  /** The way to the other workspaces. */
  nav: ReactNode;
  children: ReactNode;
}

export class ErrorScreen extends Component<ErrorScreenProps, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(e: unknown): { error: Error } {
    return { error: e instanceof Error ? e : new Error(String(e)) };
  }

  override render(): ReactNode {
    const { error } = this.state;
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
          <button type="button" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      </div>
    );
  }
}

const styles = {
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: color.bg, color: color.text, fontFamily: font.ui },
  body: { padding: space.xl, maxWidth: "48rem" },
  title: { margin: 0, fontSize: font.size.lg, fontWeight: 600 },
  message: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: color.danger },
} satisfies Record<string, CSSProperties>;
