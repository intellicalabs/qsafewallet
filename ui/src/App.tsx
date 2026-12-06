import { useEffect, useRef, useState } from "react";
import { loadConfig, type Config } from "./lib/config";
import { errText } from "./lib/format";
import { AppProvider } from "./state/app";
import { KeysProvider, useKeys } from "./state/keys";
import { DataProvider, useData } from "./state/data";
import { ActionProvider } from "./state/actions";
import { NamesProvider, useNames } from "./state/names";
import { TITLES, useRoute, type Route } from "./state/router";
import { Alarms, Bar, Tabbar, Toasts } from "./components/Shell";
import { TxFlow } from "./components/TxFlow";
import { Home } from "./pages/Home";
import { Activity } from "./pages/Activity";
import { Approvals } from "./pages/Approvals";
import { AgentPage, Agents } from "./pages/Agents";
import { Settings } from "./pages/Settings";
import { Onboarding } from "./pages/Onboarding";
import { Logo } from "./components/Icons";

export function App() {
  const [config] = useState<{ ok: true; config: Config } | { ok: false; error: string }>(() => {
    try {
      return { ok: true, config: loadConfig() };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  });
  if (!config.ok) return <ConfigScreen error={config.error} />;
  return (
    <AppProvider config={config.config}>
      <KeysProvider>
        <DataProvider>
          <NamesProvider>
            <ActionProvider>
              <Shell />
            </ActionProvider>
          </NamesProvider>
        </DataProvider>
      </KeysProvider>
    </AppProvider>
  );
}

const SKIP_KEY = "qsafewallet:setup-skipped";

function Shell() {
  const route = useRoute();
  const keys = useKeys();
  const name = useNames();
  const { feePayerWei } = useData();
  const [skipped, setSkipped] = useState(() => sessionStorage.getItem(SKIP_KEY) === "1");
  const [asked, setAsked] = useState(false);
  const viewRef = useRef<HTMLElement>(null);
  const first = useRef(true);

  useEffect(() => {
    document.title = `${route.page === "agent" ? name(route.id) : TITLES[route.page]}, qsafewallet`;
    if (first.current) {
      first.current = false;
      return;
    }
    viewRef.current?.focus({ preventScroll: true });
  }, [route, name]);

  const ready = keys.seedPresent && feePayerWei !== null && feePayerWei > 0n;
  // While the fee balance is unknown onboarding is held back, so a funded wallet does not flash it.
  const wants = keys.loaded && feePayerWei !== null && !ready && !skipped;
  // Once shown, onboarding stays until it is finished or skipped, so funding shows "Received" first.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (wants) setHeld(true);
  }, [wants]);

  if (((wants || held) && !skipped) || asked)
    return (
      <>
        <Onboarding
          onDone={() => {
            setSkipped(true);
            setHeld(false);
            setAsked(false);
            window.location.hash = "#/home";
          }}
          onSkip={() => {
            sessionStorage.setItem(SKIP_KEY, "1");
            setSkipped(true);
            setHeld(false);
            setAsked(false);
          }}
        />
        <Toasts />
      </>
    );

  return (
    <div className="app">
      <Bar cur={route.page} />
      <Alarms />
      <main className="page" ref={viewRef} tabIndex={-1}>
        <Page route={route} onSetup={() => setAsked(true)} />
      </main>
      <Tabbar cur={route.page} />
      <TxFlow />
      <Toasts />
    </div>
  );
}

function Page({ route, onSetup }: { route: Route; onSetup(): void }) {
  switch (route.page) {
    case "home":
      return <Home />;
    case "activity":
      return <Activity />;
    case "approvals":
      return <Approvals />;
    case "agents":
      return <Agents />;
    case "agent":
      return <AgentPage id={route.id} />;
    case "settings":
      return <Settings onSetup={onSetup} />;
  }
}

function ConfigScreen({ error }: { error: string }) {
  return (
    <div className="cfg">
      <div className="panel">
        <div className="brand" style={{ marginBottom: "var(--space-5)" }}>
          <Logo />
          qsafewallet
        </div>
        <h1>This build is not set up</h1>
        <p className="mut">{error}</p>
        <p className="hint">Set VITE_ACCOUNT, and optionally VITE_RPC_URL, VITE_MIRROR_URL, VITE_ENS_NAME and VITE_SEPOLIA_RPC_URL, in the repository's .env, then rebuild.</p>
      </div>
    </div>
  );
}
