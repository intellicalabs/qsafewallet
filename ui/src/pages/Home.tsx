import { HBAR, hederaTestnet as net } from "@rkw/core";
import { useApp } from "../state/app";
import { balanceOf, totalValue, useData, useNow, valueOf } from "../state/data";
import { useActions } from "../state/actions";
import { href } from "../state/router";
import { keyNo, signerName } from "../lib/describe";
import { BALANCE_TOKENS, fmtToken, tokenMeta } from "../lib/tokens";
import { fmtAmount, fmtUsd, shortAddr } from "../lib/format";
import { Avatar, Bar, Empty, Note, Sk, TokIcon } from "../components/ui";
import { Ic } from "../components/Icons";
import { BusyNote, HistoryItemRow, QueueItem } from "./shared";
import { spentInEffect } from "./Agents";

function KeyStrip({ index }: { index: bigint }) {
  const n = Number(index);
  const start = Math.max(0, n - 15);
  const cells = [];
  for (let i = start; i < start + 20; i++)
    cells.push(
      <i key={i} className={i < n ? "r" : i === n ? "c" : "f"} title={`Key ${i + 1}${i < n ? ", retired" : i === n ? ", current" : ", not yet used"}`} />,
    );
  return (
    <div className="strip" aria-label={`Owner keys ${start + 1} to ${start + 20}`}>
      {cells}
    </div>
  );
}

export function Home() {
  const { config } = useApp();
  const { account, hbarPrice, history, errors } = useData();
  const { openFlow, canSign } = useActions();
  const now = BigInt(Math.floor(useNow(5000) / 1000));

  if (!account) {
    const b = (
      <div className="card" style={{ padding: 22 }}>
        <Sk w="40%" h={14} />
        <br />
        <br />
        <Sk w="70%" h={28} />
        <br />
        <br />
        <Sk w="90%" />
      </div>
    );
    return (
      <>
        {errors.account && (
          <div style={{ marginBottom: 16 }}>
            <Note tone="err">Cannot read the account: {errors.account}</Note>
          </div>
        )}
        <div className="grid">
          <div className="c12">{b}</div>
          <div className="c7">{b}</div>
          <div className="c5">{b}</div>
        </div>
      </>
    );
  }

  const total = totalValue(account, hbarPrice);
  const hbar = balanceOf(account, HBAR) ?? 0n;
  const usdc = balanceOf(account, net.usdc) ?? 0n;
  const agents = account.agents.filter((a) => a.active);
  const wallet = config.ensName ?? shortAddr(config.account);

  return (
    <div className="grid">
      <section className="card c12 total">
        <div>
          <small>Total value</small>
          <strong className="num">{total === null ? <Sk w={180} h={36} /> : fmtUsd(total)}</strong>
          <div className="hint" style={{ marginTop: 6 }}>
            {fmtToken(hbar, HBAR, 2)} and {fmtToken(usdc, net.usdc, 2)} held by {wallet}
            {hbarPrice !== null && `, at the pool price of ${fmtToken(hbarPrice, net.usdc)} per HBAR`}
          </div>
        </div>
        <div className="row">
          <button className="btn btn-p" disabled={!canSign.ok} title={canSign.ok ? undefined : canSign.reason} onClick={() => openFlow({ kind: "send" })}>
            <Ic name="send" size={16} />
            Send
          </button>
          <a className="btn btn-s" href={href("agents")}>
            <Ic name="plus" size={16} />
            Add agent
          </a>
        </div>
      </section>

      <section className="card c7 wide">
        <div className="card-h">
          <h2>Owner key</h2>
          <a className="link" href={href("names")}>
            See on ENS
          </a>
        </div>
        <div className="card-b kc">
          <div className="kc-n">
            <strong className="num">{keyNo(account.owner.index)}</strong>
            <span className="mut">signs the next owner action, then retires</span>
          </div>
          <KeyStrip index={account.owner.index} />
          <div className="legend">
            <span>
              <i style={{ background: "#3A3B3E" }} />
              Retired, public key revealed
            </span>
            <span>
              <i style={{ background: "var(--acc)" }} />
              Current, hidden behind its hash
            </span>
            <span>
              <i style={{ border: "1px dashed var(--line)" }} />
              Not yet used
            </span>
          </div>
        </div>
        <div className="stat2">
          <div>
            <small>Keys retired by this wallet</small>
            <b className="num">{account.retired.toLocaleString("en-US")}</b>
          </div>
          <div>
            <small>Current owner key address</small>
            <b className="num" style={{ fontSize: 15 }}>
              {shortAddr(account.owner.key)}
            </b>
          </div>
        </div>
      </section>

      <section className="card c5">
        <div className="card-h">
          <h2>Pending approvals</h2>
          <a className="link" href={href("transactions/queue")}>
            View queue
          </a>
        </div>
        {account.pending.length ? (
          <>
            <ul className="list" style={{ marginTop: 8 }}>
              {account.pending.map((p) => (
                <QueueItem key={p.pendingId.toString()} p={p} />
              ))}
            </ul>
            <div style={{ padding: "0 20px 14px" }}>
              <BusyNote />
            </div>
          </>
        ) : (
          <Empty title="Nothing waits for you">Swaps over an agent's per action limit appear here.</Empty>
        )}
      </section>

      <section className="card c5">
        <div className="card-h">
          <h2>Assets</h2>
          <a className="link" href={href("assets")}>
            View all
          </a>
        </div>
        <ul className="list" style={{ marginTop: 8 }}>
          {BALANCE_TOKENS.map((t) => {
            const m = tokenMeta(t);
            const b = balanceOf(account, t) ?? 0n;
            const v = valueOf(t, b, hbarPrice);
            return (
              <li className="li" key={t}>
                <TokIcon symbol={m.symbol} />
                <div className="li-main">
                  <div className="li-t">{m.symbol}</div>
                  <div className="li-s num">{fmtToken(b, t, 2)}</div>
                </div>
                <b className="num">{v === null ? <Sk w={60} /> : fmtUsd(v)}</b>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card c7">
        <div className="card-h">
          <h2>Agents spent today</h2>
          <a className="link" href={href("agents")}>
            Manage
          </a>
        </div>
        <ul className="list" style={{ marginTop: 8 }}>
          {agents.length ? (
            agents.map((a) => {
              const r = a.rules?.find((x) => x.token.toLowerCase() === HBAR.toLowerCase()) ?? a.rules?.[0];
              const spent = r ? spentInEffect(a, r.token, now).amount : 0n;
              return (
                <li className="li" key={a.id}>
                  <Avatar seed={a.key} size={32} />
                  <div className="li-main">
                    <div className="li-t">
                      Agent {a.id}{" "}
                      <span className="mut" style={{ fontWeight: 400 }}>
                        {signerName(a.id, config.ensName)}
                      </span>
                    </div>
                    <div style={{ marginTop: 6 }}>{r && <Bar value={spent} max={r.perDay} />}</div>
                  </div>
                  <span className="num li-s">
                    {r ? `${fmtAmount(spent, tokenMeta(r.token).decimals)} / ${fmtToken(r.perDay, r.token)}` : ""}
                  </span>
                </li>
              );
            })
          ) : (
            <li className="empty">
              <b>No agents</b>
              <span>Add an agent to let it trade inside your limits.</span>
            </li>
          )}
        </ul>
      </section>

      <section className="card c12">
        <div className="card-h">
          <h2>Recent activity</h2>
          <a className="link" href={href("transactions/history")}>
            View history
          </a>
        </div>
        {history === null ? (
          <div className="card-b">
            {errors.history ? <Note tone="err">Cannot read the history from the mirror node: {errors.history}</Note> : <Sk w="90%" />}
          </div>
        ) : history.length === 0 ? (
          <Empty title="No actions yet">Every finished action appears here with the key it retired.</Empty>
        ) : (
          <ul className="list" style={{ marginTop: 8 }}>
            {history.slice(0, 5).map((h) => (
              <HistoryItemRow key={`${h.tx}:${h.signerId}:${h.index}`} h={h} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
