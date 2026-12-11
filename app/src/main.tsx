import { initializeLanguage } from "./i18n/language";
import { appBoundaryText } from "./i18n/zh-CN/appBoundary";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { TipProvider } from "./components/ui";
import "./index.css";
import { SettingsProvider } from "./lib/settings";
import { StatusProvider } from "./lib/status";
import { UpdateProvider } from "./lib/updates";

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-full items-center justify-center p-6">
          <div className="card max-w-md space-y-4 p-6 text-center">
            <h1 className="display text-lg text-ink">{appBoundaryText().title}</h1>
            <p className="text-sm leading-6 text-ink-2">{appBoundaryText().recovery}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-9 items-center justify-center rounded-[var(--radius-control)] bg-primary px-4 text-[13px] font-medium text-primary-ink hover:opacity-90"
            >{appBoundaryText().reload}</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

void initializeLanguage().then(() => createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <SettingsProvider>
        <TipProvider>
          <StatusProvider>
            <UpdateProvider>
              <App />
            </UpdateProvider>
          </StatusProvider>
        </TipProvider>
      </SettingsProvider>
    </ErrorBoundary>
  </StrictMode>,
));
