import { Component, type ReactNode } from "react";

/** A crash shows a way out instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  reset = () => {
    if (!confirm("Reset the data saved in this browser? A backup copy is kept under the name atlas-v1-backup.")) return;
    try {
      const saved = localStorage.getItem("atlas-v1");
      if (saved) localStorage.setItem("atlas-v1-backup", saved);
      localStorage.removeItem("atlas-v1");
    } catch { /* storage blocked: reloading is all we can do */ }
    location.reload();
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="center" role="alert">
        <h2>Something broke</h2>
        <p className="muted">Reload first. If it happens again, the data saved in this browser may be the cause.</p>
        <button className="btn btn-primary" onClick={() => location.reload()}>Reload</button>
        <button className="btn btn-quiet" onClick={this.reset}>Reset saved data</button>
      </div>
    );
  }
}
