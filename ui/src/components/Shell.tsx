import { useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import { useApp } from "../state/app";
import { totalValue, useData } from "../state/data";
import { useActions } from "../state/actions";
import { useKeys } from "../state/keys";
import { useEns } from "../state/ens";
import { href, TITLES, type Route } from "../state/router";
import { hashscan } from "../lib/config";
import { fmtUsd, shortAddr } from "../lib/format";
import { keyNo, signerName } from "../lib/describe";
import { sameAddr } from "../lib/tokens";
import { Avatar, CopyBtn, ExtLink, Sk, TxLink } from "./ui";
import { Ic, Logo, type IconName } from "./Icons";

const NAV: { route: Route; match: string; label: string; icon: IconName }[] = [
  { route: "home", match: "home", label: "Home", icon: "home" },
  { route: "assets", match: "assets", label: "Assets", icon: "assets" },
  { route: "transactions/queue", match: "transactions", label: "Transactions", icon: "tx" },
  { route: "agents", match: "agents", label: "Agents", icon: "agents" },
  { route: "names", match: "names", label: "Names", icon: "names" },
  { route: "settings", match: "settings", label: "Settings", icon: "settings" },
];

export function Sidebar({ route }: { route: Route }) {
  const { config } = useApp();
  const { account, hbarPrice } = useData();
  const { openFlow, canSign, busy } = useActions();
  const ens = useEns(config.ensName ? [config.ensName] : []);
  const rec = config.ensName ? ens[config.ensName] : undefined;
  const total = totalValue(account, hbarPrice);
  const queue = account?.pending.length ?? 0;

  return (
    <aside className="side" id="side" aria-label="Wallet navigation">
      <a className="brand" href={href("home")} aria-label="Rotor home">
        <Logo />
        <b>rotor</b>
      </a>
      <div className="acct">
        <div className="acct-top">
          <Avatar seed={config.account} size={40} />
          <div style={{ minWidth: 0 }}>
            <div className="acct-name" title={rec?.address && !sameAddr(rec.address, config.account) ? `This name resolves to ${rec.address}` : undefined}>
              {config.ensName ?? "Rotor account"}
              {rec && !rec.error && !sameAddr(rec.address, config.account) && (
                <span className="name-warn" aria-label="The name does not resolve to this account">
                  <Ic name="alert" size={14} />
                </span>
              )}
            </div>
            <div className="acct-addr">
              <span className="num">{shortAddr(config.account)}</span>
              <CopyBtn text={config.account} label="Copy account address" />
              <ExtLink href={hashscan.contract(config.account)} />
            </div>
          </div>
        </div>
        <div className="acct-val num">{total === null ? <Sk w={120} h={22} /> : fmtUsd(total)}</div>
        <div className="chips">
          <span className="chip chip-net">
            <i />
            Hedera testnet
          </span>
          <span className="chip chip-q" title="Every key signs once and is retired by the reveal">
            <Ic name="shield" size={14} />
            Quantum safe
          </span>
        </div>
      </div>
      <button
        className="btn btn-p btn-w newbtn"
        disabled={!canSign.ok}
        title={canSign.ok ? undefined : canSign.reason}
        onClick={() => openFlow(busy ? { kind: "progress" } : { kind: "send" })}
      >
        New action
      </button>
      <nav className="nav">
        {NAV.map((n) => (
          <a key={n.route} href={href(n.route)} aria-current={route.startsWith(n.match) ? "page" : undefined}>
            <Ic name={n.icon} size={20} />
            {n.label}
            {n.match === "transactions" && queue > 0 && <span className="cnt">{queue}</span>}
          </a>
        ))}
      </nav>
      <div className="side-foot">Testnet build. Keys live in this browser. Not for real funds.</div>
    </aside>
  );
}

export function Topbar({ route, onMenu }: { route: Route; onMenu(): void }) {
  const { config } = useApp();
  const { updatedAt, errors, account, feePayerWei } = useData();
  const { feePayer } = useKeys();
  const { run, busy, openFlow } = useActions();
  const pollRef = useRef<HTMLDivElement>(null);
  const stale = !!errors.account;

  // Pulse the dot on every successful read, as the mock does.
  useEffect(() => {
    const el = pollRef.current;
    if (!el || !updatedAt) return;
    el.classList.remove("on");
    void el.offsetWidth;
    el.classList.add("on");
  }, [updatedAt]);

  const fee = feePayerWei !== null ? Number(formatUnits(feePayerWei, 18)) : null;
  const step = run?.step;
  return (
    <header className="top">
      <button className="ibtn menu" onClick={onMenu} aria-label="Open navigation">
        <Ic name="menu" size={20} />
      </button>
      <h1>{TITLES[route]}</h1>
      <div className="top-r">
        <button className={`flightpill ${busy ? "show" : ""}`} onClick={() => openFlow({ kind: "progress" })}>
          <span className="spin" />
          {run?.stalled ? "Reveal stalled, retrying" : step === "committed" ? "Committed, revealing soon" : step === "revealing" ? "Revealing" : "Signing"}
        </button>
        <div ref={pollRef} className={`poll ${stale ? "err" : ""}`} title={stale ? errors.account : "The chain is read every 5 seconds"}>
          <i />
          <span>{stale ? "Chain unreachable" : updatedAt ? "Synced with Hedera" : "Connecting"}</span>
        </div>
        {feePayer && (
          <a
            className={`chip ${fee === null ? "chip-net" : fee === 0 ? "chip-warn" : fee < 5 ? "chip-warn" : "chip-net"} feechip`}
            href={href("settings")}
            title={`Fee wallet ${feePayer.address}. It pays the gas.`}
          >
            <Ic name="key" size={14} />
            {fee === null ? "Fee wallet" : fee === 0 ? "Fee wallet empty" : `Fee ${fee.toFixed(2)} HBAR`}
          </a>
        )}
        {account ? (
          <div className="who">
            <Avatar seed={account.owner.key} size={28} />
            <b>{signerName(0, config.ensName)}</b>
            <span className="mut num">{keyNo(account.owner.index)}</span>
          </div>
        ) : (
          <div className="who">
            <Sk w={120} />
          </div>
        )}
      </div>
    </header>
  );
}

export function Banners() {
  const { banners, clearBanner } = useActions();
  if (banners.length === 0) return null;
  return (
    <div className="banners">
      {banners.map((b) => (
        <div key={b.kind} className={`note banner ${b.kind === "KeyCompromised" ? "note-err" : "note-warn"}`} role="alert">
          <Ic name="alert" size={16} />
          <div className="banner-t">
            <b>{b.kind === "KeyCompromised" ? "Key compromised" : "Reveal stalled"}</b>
            <span>{b.detail}</span>
            {(b.commitTx || b.revealTx) && (
              <span className="banner-links">
                Superseded action: {b.commitTx && <>commit <TxLink hash={b.commitTx} /></>} {b.revealTx && <>reveal <TxLink hash={b.revealTx} /></>}
              </span>
            )}
            <span className="banner-at">Raised {new Date(b.at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</span>
          </div>
          <button className="btn btn-s btn-sm" onClick={() => clearBanner(b.kind)}>
            Clear
          </button>
        </div>
      ))}
    </div>
  );
}

export function Toasts() {
  const { toasts } = useActions();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.bad ? "bad" : ""}`}>
          <span>
            <Ic name={t.bad ? "alert" : "check"} size={16} />
          </span>
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

export function useDrawer(route: Route): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    document.body.classList.toggle("drawer", open);
  }, [open]);
  return [open, setOpen];
}
