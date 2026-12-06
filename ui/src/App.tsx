import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadConfig, type Config, type NetConfig } from "./lib/config";
import { ACCOUNT_KEY, dropPendingFor, readDevice, type Device as DeviceState } from "./lib/device";
import { hederaClient } from "./lib/clients";
import { errText } from "./lib/format";
import { AppProvider } from "./state/app";
import { KeysProvider } from "./state/keys";
import { DataProvider } from "./state/data";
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
import { Ready, Setup } from "./pages/Onboarding";
import { Logo } from "./components/Icons";

export function App() {
  const [net] = useState<{ ok: true; config: NetConfig } | { ok: false; error: string }>(() => {
    try {
      return { ok: true, config: loadConfig() };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  });
  if (!net.ok) return <ConfigScreen title="This build is not set up" error={net.error} hint={HINT} />;
  return <Device net={net.config} />;
}

const HINT =
  "Optionally set VITE_RPC_URL, VITE_MIRROR_URL, VITE_AUDIT_TOPIC_ID, VITE_ENS_NAME and VITE_SEPOLIA_RPC_URL in the repository's .env, then rebuild.";

type DeviceRead = { ok: true; device: DeviceState } | { ok: false; error: string };

function read(): DeviceRead {
  try {
    return { ok: true, device: readDevice() };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

/** One wallet per device: setup until there is one, the recovery step until it is saved, then the wallet. */
function Device({ net }: { net: NetConfig }) {
  const [state, setState] = useState<DeviceRead>(read);
  const refresh = useCallback(() => setState(read()), []);
  const hedera = useMemo(() => hederaClient(net.rpcUrl), [net.rpcUrl]);
  const account = state.ok ? state.device.account : null;

  // Another tab that creates, imports or removes the wallet changes this one too.
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key === null || e.key === ACCOUNT_KEY || e.key.endsWith(":backed-up")) refresh();
    };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, [refresh]);

  // A create that stopped after the wallet was stored but before its pending keys were cleared.
  useEffect(() => {
    if (account) void dropPendingFor(account).catch(() => undefined);
  }, [account]);

  const opened = useCallback(() => {
    refresh();
    window.location.hash = "#/home";
  }, [refresh]);

  const config = useMemo<Config | null>(() => (account ? { ...net, account } : null), [net, account]);

  if (!state.ok) return <ConfigScreen title="This device's wallet data is unreadable" error={state.error} hint="Clear this site's data in the browser, then import it again with your 24 words and passphrase." />;
  if (!account || !config) return <Setup hedera={hedera} onDone={opened} />;
  if (!state.device.backedUp) return <Ready account={account} onDone={opened} />;
  return (
    <AppProvider key={account} config={config}>
      <KeysProvider>
        <DataProvider>
          <NamesProvider>
            <ActionProvider>
              <Shell onRemoved={refresh} />
            </ActionProvider>
          </NamesProvider>
        </DataProvider>
      </KeysProvider>
    </AppProvider>
  );
}

function Shell({ onRemoved }: { onRemoved(): void }) {
  const route = useRoute();
  const name = useNames();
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

  return (
    <div className="app">
      <Bar cur={route.page} />
      <Alarms />
      <main className="page" ref={viewRef} tabIndex={-1}>
        <Page route={route} onRemoved={onRemoved} />
      </main>
      <Tabbar cur={route.page} />
      <TxFlow />
      <Toasts />
    </div>
  );
}

function Page({ route, onRemoved }: { route: Route; onRemoved(): void }) {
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
      return <Settings onRemoved={onRemoved} />;
  }
}

function ConfigScreen({ title, error, hint }: { title: string; error: string; hint: string }) {
  return (
    <div className="cfg">
      <div className="panel">
        <div className="brand" style={{ marginBottom: "var(--space-5)" }}>
          <Logo />
          qsafewallet
        </div>
        <h1>{title}</h1>
        <p className="mut">{error}</p>
        <p className="hint">{hint}</p>
      </div>
    </div>
  );
}
