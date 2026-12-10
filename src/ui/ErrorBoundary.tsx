// Crash containment (review U4): a rendering error in one timeline row shows a small notice in
// that row; anything else shows a recovery screen instead of a blank window.
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State { error: Error | null }

/** One timeline row: the rest of the chat keeps working. */
export class RowErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };
  static getDerivedStateFromError(error: Error): State {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="note" className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
        This item could not be shown: {this.state.error.message}
      </div>
    );
  }
}

export interface AppErrorActions {
  onCopyDiagnostics(error: string): Promise<void>;
  onReload(): void;
  onError?(error: Error, info: ErrorInfo): void;
}

/** The whole window: explains what happened and offers diagnostics and a reload. */
export class AppErrorBoundary extends Component<{ children: ReactNode } & AppErrorActions, State & { copied: boolean }> {
  override state = { error: null as Error | null, copied: false };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }
  override render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    const text = `${e.name}: ${e.message}${e.stack ? `\n${e.stack}` : ''}`;
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="text-[15px] font-semibold">Something in this window failed</h1>
        <p className="max-w-lg text-xs text-muted-foreground">
          Docker Agent hit an error while showing this screen. Your chats are stored by the runtime and are not lost. Reloading the window stops the runtime of this window and starts it again.
        </p>
        <pre className="max-h-40 max-w-2xl overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-left text-[11px]">{e.message}</pre>
        <div className="flex gap-2">
          <button className="rounded-md border px-3 py-1.5 text-xs" onClick={() => void this.props.onCopyDiagnostics(text).then(() => this.setState({ copied: true }))}>
            {this.state.copied ? 'Copied' : 'Copy diagnostics'}
          </button>
          <button className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground" onClick={() => this.props.onReload()}>
            Reload window
          </button>
        </div>
      </div>
    );
  }
}
