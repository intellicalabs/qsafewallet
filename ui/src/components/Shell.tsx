import { formatUnits } from "viem";
import { useData } from "../state/data";
import { useActions } from "../state/actions";
import { useKeys } from "../state/keys";
import { useWaiting } from "../state/ignored";
import { href, type Page } from "../state/router";
import { FEE_LOW_WEI } from "../lib/config";
import { Ic, Logo, type IconName } from "./Icons";

const NAV: [Exclude<Page, "agent">, string, IconName][] = [
  ["home", "Home", "home"],
  ["activity", "Activity", "activity"],
  ["approvals", "Approvals", "approvals"],
  ["agents", "Agents", "agents"],
  ["settings", "Settings", "prefs"],
];

function NavItems({ cur, waiting }: { cur: Page; waiting: number }) {
  const at = cur === "agent" ? "agents" : cur;
  return (
    <>
      {NAV.map(([k, l, i]) => (
        <a key={k} href={href(k)} aria-current={k === at ? "page" : undefined}>
          <Ic name={i} size={22} />
          <span>{l}</span>
          {k === "approvals" && waiting > 0 && (
            <span className="cnt" aria-label={`${waiting} waiting`}>
              {waiting}
            </span>
          )}
        </a>
      ))}
    </>
  );
}

export function fmtHbar(wei: bigint): string {
  const n = Number(formatUnits(wei, 18));
  return `${n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 2 : 1 })} HBAR`;
}

/** Rough count of owner actions fee credit can pay for, at about 3 HBAR each. */
export const actionsLeft = (wei: bigint) => Number(wei / (3n * 10n ** 18n));

export function Bar({ cur }: { cur: Page }) {
  const { feePayerWei } = useData();
  const { feePayer } = useKeys();
  const { openFlow } = useActions();
  const waiting = useWaiting()?.length ?? 0;
  const low = feePayerWei !== null && feePayerWei < FEE_LOW_WEI;
  return (
    <>
      <header className="bar">
        <div className="bar-in">
          <a className="brand" href={href("home")} aria-label="qsafewallet home">
            <Logo />
            qsafewallet
          </a>
          <nav className="nav" aria-label="Main">
            <NavItems cur={cur} waiting={waiting} />
          </nav>
          {feePayer && (
            <button
              className={`fees ${low ? "low" : ""}`}
              onClick={() => openFlow({ kind: "topup" })}
              title={low ? "Fee credit is low. Add more." : feePayerWei !== null ? `Fee credit, about ${actionsLeft(feePayerWei)} actions left` : "Fee credit"}
              aria-label={`Fees: ${feePayerWei !== null ? fmtHbar(feePayerWei) : ""}${low ? ", low" : ""}. Add fee credit`}
            >
              <i />
              <span className="fl">Fees</span>
              <span className="num">{feePayerWei === null ? "…" : fmtHbar(feePayerWei)}</span>
            </button>
          )}
        </div>
      </header>
    </>
  );
}

export function Tabbar({ cur }: { cur: Page }) {
  const waiting = useWaiting()?.length ?? 0;
  return (
    <nav className="tabbar" aria-label="Main">
      <NavItems cur={cur} waiting={waiting} />
    </nav>
  );
}

export function Alarms() {
  const { banners, clearBanner } = useActions();
  const { errors } = useData();
  if (banners.length === 0 && !errors.account) return null;
  return (
    <div className="alarms">
      {banners.map((b) =>
        b.kind === "KeyCompromised" ? (
          <div key={b.kind} className="alarm alarm-err" role="alert">
            <b>Your key was used outside qsafewallet</b>
            <p>{b.detail}</p>
            <div className="a">
              <button className="btn" onClick={() => clearBanner(b.kind)}>
                Dismiss
              </button>
            </div>
          </div>
        ) : (
          <div key={b.kind} className="alarm alarm-warn" role="status">
            <b>Your last action is taking longer than usual</b>
            <p>{b.detail}</p>
            <div className="a">
              <button className="btn" onClick={() => clearBanner(b.kind)}>
                Dismiss
              </button>
            </div>
          </div>
        ),
      )}
      {errors.account && (
        <div className="alarm alarm-warn" role="status">
          <b>Cannot reach the network</b>
          <p>Balances may be out of date. qsafewallet tries again every 30 seconds.</p>
        </div>
      )}
    </div>
  );
}

export function Toasts() {
  const { toasts } = useActions();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.bad ? "bad" : ""}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
