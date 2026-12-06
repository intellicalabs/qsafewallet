import { HBAR, hederaTestnet as net } from "@rkw/core";
import { useApp } from "../state/app";
import { balanceOf, totalValue, useData } from "../state/data";
import { useActions } from "../state/actions";
import { useNames } from "../state/names";
import { useLines } from "../state/lines";
import { href } from "../state/router";
import { fmtToken } from "../lib/tokens";
import { fmtUsd } from "../lib/format";
import { pendingWords } from "../lib/words";
import { HistoryUnavailable, Row, Sk } from "../components/ui";
import { Ic, Seal } from "../components/Icons";
import { useWaiting } from "../state/ignored";

export function Home() {
  const { config } = useApp();
  const { account, hbarPrice } = useData();
  const { openFlow, canSign } = useActions();
  const name = useNames();
  const { list, failing } = useLines();
  const total = totalValue(account, hbarPrice);
  const hbar = balanceOf(account, HBAR);
  const usdc = balanceOf(account, net.usdc);
  const waiting = useWaiting() ?? [];
  const first = waiting[0];
  const latest = list?.slice(0, 5) ?? [];

  return (
    <>
      <section className="hero">
        <div className="who-l">{config.ensName ?? "Your wallet"}</div>
        <div className="big num">{total !== null ? fmtUsd(total) : hbar !== null ? fmtToken(hbar, HBAR, 2) : <Sk />}</div>
        <div className="assets">
          <span>
            <b className="num">{hbar !== null ? fmtToken(hbar, HBAR, 2) : <Sk />}</b>
          </span>
          <span>
            <b className="num">{usdc !== null ? fmtToken(usdc, net.usdc, 2) : <Sk />}</b>
          </span>
        </div>
        {first && (
          <div className="panel wait-card home-wait">
            <div>
              <h2>Waiting for your approval</h2>
              <p>
                {pendingWords(first, name).short}
                {waiting.length > 1 ? `, and ${waiting.length - 1} more` : ""}.
              </p>
            </div>
            <a className="btn btn-p" href={href("approvals")}>
              Review {waiting.length} approval{waiting.length > 1 ? "s" : ""}
            </a>
          </div>
        )}
        <div className="acts">
          <button className={`btn ${first ? "btn-q" : "btn-p"}`} disabled={!canSign.ok} onClick={() => openFlow({ kind: "send" })}>
            Send
          </button>
          <button className="btn btn-q" onClick={() => openFlow({ kind: "receive" })}>
            Receive
          </button>
        </div>
        {!canSign.ok && <p className="block">{canSign.reason}</p>}
        <button type="button" className="seal" onClick={() => openFlow({ kind: "qs" })}>
          <Seal />
          <span>
            <b>Quantum safe.</b> Every action is signed with a key that is used once.
          </span>
          <span className="chev">
            <Ic name="chev" size={16} />
          </span>
        </button>
      </section>
      <section className="sec">
        <div className="sec-h">
          <h2>Latest</h2>
          <a className="link" href={href("activity")}>
            All activity
          </a>
        </div>
        {list === null ? (
          failing ? <HistoryUnavailable /> : <div className="empty">Loading</div>
        ) : latest.length === 0 ? (
          <div className="empty">
            <b>Nothing here yet</b>
            Actions appear here as soon as they finish.
          </div>
        ) : (
          <ul className="rows">
            {latest.map((l) => (
              <Row key={l.id} l={l} name={name} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
