import { useEffect, useRef, useState } from "react";
import { loadConfig, type Config } from "./lib/config";
import { errText } from "./lib/format";
import { AppProvider } from "./state/app";
import { KeysProvider, useKeys } from "./state/keys";
import { DataProvider, useData } from "./state/data";
import { ActionProvider } from "./state/actions";
import { useRoute, type Route } from "./state/router";
import { Banners, Sidebar, Toasts, Topbar, useDrawer } from "./components/Shell";
import { TxFlow } from "./components/TxFlow";
import { Home } from "./pages/Home";
import { Assets } from "./pages/Assets";
import { Transactions } from "./pages/Transactions";
import { Agents } from "./pages/Agents";
import { Names } from "./pages/Names";
import { Settings, Setup } from "./pages/Settings";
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
          <ActionProvider>
            <Shell />
          </ActionProvider>
        </DataProvider>
      </KeysProvider>
    </AppProvider>
  );
}

const SKIP_KEY = "rotor:setup-skipped";

function Shell() {
  const route = useRoute();
  const [, setDrawer] = useDrawer(route);
  const keys = useKeys();
  const [skipped, setSkipped] = useState(() => sessionStorage.getItem(SKIP_KEY) === "1");
  const viewRef = useRef<HTMLElement>(null);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    viewRef.current?.focus({ preventScroll: true });
  }, [route]);

  const { feePayerWei } = useData();
  const ready = keys.seedPresent && feePayerWei !== null && feePayerWei > 0n;
  // While the balance is unknown the setup screen is held back, so a funded wallet does not flash it.
  const wantsSetup = keys.loaded && feePayerWei !== null && !ready && !skipped && route !== "settings";
  // Once shown, the setup screen stays until Continue or skip, so funding shows "Received" first.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (wantsSetup) setHeld(true);
  }, [wantsSetup]);
  const needsSetup = (wantsSetup || held) && !skipped && route !== "settings";

  return (
    <div className="app">
      <div className="over" onClick={() => setDrawer(false)} />
      <Sidebar route={route} />
      <div className="main">
        <Topbar route={route} onMenu={() => setDrawer(true)} />
        <main className="view" ref={viewRef} tabIndex={-1}>
          <Banners />
          {needsSetup ? (
            <Setup
              onDone={() => setSkipped(true)}
              onSkip={() => {
                sessionStorage.setItem(SKIP_KEY, "1");
                setSkipped(true);
              }}
            />
          ) : (
            <Page route={route} />
          )}
        </main>
      </div>
      <TxFlow />
      <Toasts />
    </div>
  );
}

function Page({ route }: { route: Route }) {
  switch (route) {
    case "home":
      return <Home />;
    case "assets":
      return <Assets />;
    case "transactions/queue":
    case "transactions/history":
      return <Transactions route={route} />;
    case "agents":
      return <Agents />;
    case "names":
      return <Names />;
    case "settings":
      return <Settings />;
  }
}

function ConfigScreen({ error }: { error: string }) {
  return (
    <div className="cfg">
      <div className="card cfg-card">
        <div className="brand" style={{ padding: 0, marginBottom: 16 }}>
          <Logo />
          <b>rotor</b>
        </div>
        <h2>This build is not configured</h2>
        <p className="mut">{error}</p>
        <p className="hint">Set these in the repository's .env, then rebuild:</p>
        <dl className="kv" style={{ padding: 0 }}>
          <dt>VITE_ACCOUNT</dt>
          <dd>The deployed account, required</dd>
          <dt>VITE_RPC_URL</dt>
          <dd>Hedera JSON-RPC relay</dd>
          <dt>VITE_MIRROR_URL</dt>
          <dd>Hedera mirror node</dd>
          <dt>VITE_ENS_NAME</dt>
          <dd>The wallet's ENS name</dd>
          <dt>VITE_SEPOLIA_RPC_URL</dt>
          <dd>Where names resolve</dd>
          <dt>VITE_AUDIT_TOPIC_ID</dt>
          <dd>The agents' audit topic, optional</dd>
        </dl>
      </div>
    </div>
  );
}
