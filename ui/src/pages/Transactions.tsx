import { useEffect, useState } from "react";
import { decodeAbiParameters, type Hex } from "viem";
import { quote, type HistoryItem, type PendingSwap } from "@rkw/core";
import { useApp } from "../state/app";
import { useData, useNow } from "../state/data";
import { useActions } from "../state/actions";
import { href, type Route } from "../state/router";
import { actionTitle, keyNo, safeDecode, signerName } from "../lib/describe";
import { fmtToken, tokenMeta } from "../lib/tokens";
import { errText, fmtAgo } from "../lib/format";
import { findCommitTx } from "../lib/mirror";
import { Empty, Note, Sk, St, TimeLeft, TxLink } from "../components/ui";
import { Ic } from "../components/Icons";
import { Stepper } from "../components/TxFlow";
import { BusyNote, iconOf, pendingTitle, STATUS, TYPE_LABEL } from "./shared";

export function Transactions({ route }: { route: Route }) {
  const { account } = useData();
  const q = route !== "transactions/history";
  const n = account?.pending.length ?? 0;
  return (
    <>
      <div className="tabs" role="tablist">
        <a className="tab" role="tab" aria-selected={q} href={href("transactions/queue")}>
          Queue
          {n > 0 && <span className="cnt">{n}</span>}
        </a>
        <a className="tab" role="tab" aria-selected={!q} href={href("transactions/history")}>
          History
        </a>
      </div>
      {q ? <Queue /> : <History />}
    </>
  );
}

function Queue() {
  const { account, errors } = useData();
  const { run, busy, openFlow } = useActions();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const showRun = run && (busy || run.step === "done" || run.step === "error");

  return (
    <>
      {errors.account && (
        <div style={{ marginBottom: 12 }}>
          <Note tone="err">The queue may be stale: {errors.account}</Note>
        </div>
      )}
      <h3 className="sec-t">Needs your approval</h3>
      {!account ? (
        <div className="card" style={{ padding: 22 }}>
          <Sk w="80%" />
        </div>
      ) : account.pending.length ? (
        account.pending.map((p) => <PendingTx key={p.pendingId.toString()} p={p} open={open.has(`q${p.pendingId}`)} onToggle={() => toggle(`q${p.pendingId}`)} />)
      ) : (
        <Empty card title="Nothing waits for you">
          Swaps over an agent's per action limit appear here with the time left to approve.
        </Empty>
      )}

      <h3 className="sec-t">In flight</h3>
      {showRun ? (
        <div className="tx">
          <button className="tx-h" onClick={() => openFlow({ kind: "progress" })}>
            <span className="tx-ic">
              <Ic name={iconOf(run.action)} size={18} />
            </span>
            <span style={{ minWidth: 0 }}>
              <span className="tx-t" style={{ display: "block" }}>
                {run.action ? actionTitle(run.action) : "Finishing the outstanding action"}
              </span>
              <span className="tx-s" style={{ display: "block" }}>
                Owner{run.stalled ? ", reveal stalled, retrying every 3 seconds" : ""}
              </span>
            </span>
            <span className="tx-amt" />
            {run.step === "done" && run.receipt ? (
              <St s={run.receipt.outcome === "executed" ? "Executed" : run.receipt.outcome === "pending" ? "Waiting" : "Refused"}>
                {run.receipt.outcome === "superseded" ? "Superseded" : undefined}
              </St>
            ) : run.step === "error" ? (
              <St s="Failed">Not sent</St>
            ) : (
              <St s="Flight" />
            )}
            <span />
          </button>
          <Stepper run={run} keyLabel={run.index !== null ? keyNo(run.index) : "Current key"} />
        </div>
      ) : (
        <div className="card empty" style={{ padding: 24 }}>
          <Ic name="check" size={24} />
          <span>No actions in flight.</span>
        </div>
      )}
    </>
  );
}

function PendingTx({ p, open, onToggle }: { p: PendingSwap; open: boolean; onToggle(): void }) {
  const { config, hedera } = useApp();
  const { account, audit } = useData();
  const { canSign, openFlow } = useActions();
  const now = useNow(1000);
  const [poolOut, setPoolOut] = useState<bigint | null>(null);
  const swap = p.action.type === "swap" ? p.action : null;
  const agent = account?.agents.find((a) => a.id === p.signerId);
  const rule = swap && agent?.rules?.find((r) => r.token.toLowerCase() === swap.tokenIn.toLowerCase());
  const why = audit.get(`p:${p.pendingId.toString()}`)?.why;
  const expired = Number(p.expiresAt) * 1000 <= now;

  useEffect(() => {
    if (!open || !swap) return;
    let stale = false;
    quote(hedera, swap.tokenIn, swap.tokenOut, swap.amountIn).then(
      (q) => !stale && setPoolOut(q),
      () => !stale && setPoolOut(null),
    );
    return () => {
      stale = true;
    };
  }, [open, hedera, swap?.tokenIn, swap?.tokenOut, swap?.amountIn]);

  return (
    <div className={`tx ${open ? "open" : ""}`}>
      <button className="tx-h" onClick={onToggle} aria-expanded={open}>
        <span className="tx-ic">
          <Ic name="swap" size={18} />
        </span>
        <span style={{ minWidth: 0 }}>
          <span className="tx-t" style={{ display: "block" }}>
            {pendingTitle(p, true)}
          </span>
          <span className="tx-s" style={{ display: "block" }}>
            {signerName(p.signerId, config.ensName)}, pending #{p.pendingId.toString()}
          </span>
        </span>
        <span className="tx-amt tx-s">
          <TimeLeft to={p.expiresAt} />
        </span>
        <St s="Waiting" />
        <span className="chev">
          <Ic name="chev" size={18} />
        </span>
      </button>
      <div className="tx-b">
        <dl className="kv">
          <dt>Agent</dt>
          <dd>{signerName(p.signerId, config.ensName)}</dd>
          {rule && swap && (
            <>
              <dt>Limit per action</dt>
              <dd className="num">{fmtToken(rule.perAction, rule.token)}</dd>
              <dt>This swap</dt>
              <dd className="num">
                {fmtToken(swap.amountIn, swap.tokenIn)}
                {rule.perAction > 0n && `, ${(Number((swap.amountIn * 10n) / rule.perAction) / 10).toFixed(1)} times the limit`}
              </dd>
            </>
          )}
          {swap && poolOut !== null && (
            <>
              <dt>Pool gives now</dt>
              <dd className="num">{fmtToken(poolOut, swap.tokenOut, tokenMeta(swap.tokenOut).decimals)}</dd>
            </>
          )}
          <dt>Created</dt>
          <dd>{fmtAgo(p.createdAt, now)}</dd>
          <dt>Expires</dt>
          <dd>
            <TimeLeft to={p.expiresAt} />
          </dd>
        </dl>
        <div className="why">
          <h4>Agent's reason</h4>
          <p>{why ?? <span className="mut">{config.auditTopicId ? "No audit entry found for this swap yet." : "Audit topic not configured."}</span>}</p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              className="btn btn-p"
              disabled={!canSign.ok || expired}
              title={canSign.ok ? undefined : canSign.reason}
              onClick={() => openFlow({ kind: "review", action: { type: "approve", pendingId: p.pendingId } })}
            >
              Approve
            </button>
          </div>
          <BusyNote />
        </div>
      </div>
    </div>
  );
}

const FILTERS = ["All", "Executed", "Refused", "Failed", "Waiting"] as const;

function History() {
  const { history, errors } = useData();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(50);

  if (!history)
    return errors.history ? (
      <Note tone="err">Cannot read history from the mirror node: {errors.history}</Note>
    ) : (
      <div className="card" style={{ padding: 22 }}>
        <Sk w="80%" />
      </div>
    );

  const list = history.filter((h) => filter === "All" || STATUS[h.kind] === filter);
  let lastDay = "";
  return (
    <>
      {errors.history && (
        <div style={{ marginBottom: 12 }}>
          <Note tone="warn">History may be stale: {errors.history}</Note>
        </div>
      )}
      <div className="filters" role="group" aria-label="Filter by status">
        {FILTERS.map((f) => (
          <button key={f} className="fchip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <div className="card empty" style={{ marginTop: 12 }}>
          <Ic name="inbox" size={32} />
          <b>{history.length === 0 ? "No actions yet" : `No ${filter.toLowerCase()} actions`}</b>
          <span>{history.length === 0 ? "Every finished action appears here with the key it retired." : "Try another filter."}</span>
        </div>
      ) : (
        list.slice(0, limit).map((h) => {
          const id = `${h.tx}:${h.signerId}:${h.index}`;
          const day = new Date(Number(h.time) * 1000).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
          const head = day !== lastDay ? <div className="day">{day}</div> : null;
          lastDay = day;
          return (
            <div key={id}>
              {head}
              <HistoryTx
                h={h}
                open={open.has(id)}
                onToggle={() =>
                  setOpen((s) => {
                    const n = new Set(s);
                    if (n.has(id)) n.delete(id);
                    else n.add(id);
                    return n;
                  })
                }
              />
            </div>
          );
        })
      )}
      {list.length > limit && (
        <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
          <button className="btn btn-s" onClick={() => setLimit(limit + 50)}>
            Show more
          </button>
        </div>
      )}
    </>
  );
}

function receivedOf(result: Hex | undefined): bigint | null {
  if (!result || result === "0x") return null;
  try {
    return decodeAbiParameters([{ type: "uint256" }], result)[0];
  } catch {
    return null;
  }
}

function HistoryTx({ h, open, onToggle }: { h: HistoryItem; open: boolean; onToggle(): void }) {
  const { config } = useApp();
  const { audit, account } = useData();
  const a = safeDecode(h.actionType, h.actionData);
  const status = STATUS[h.kind];
  const name = signerName(h.signerId, config.ensName);
  const received = receivedOf(h.result);
  const entry = h.signerId > 0 ? audit.get(`${h.signerId}:${h.index.toString()}`) : undefined;
  const stillPending = h.kind === "pending" && h.pendingId !== undefined && account?.pending.some((p) => p.pendingId === h.pendingId);
  const outToken = a?.type === "swap" ? a.tokenOut : null;

  let res = null;
  if (h.kind === "refused") res = <Note tone="err">Refused: {h.reason}. Nothing moved.</Note>;
  else if (h.kind === "failed") res = <Note tone="err">Failed: {h.reason ?? "execution_failed"}. Nothing moved; the key is still retired.</Note>;
  else if (h.kind === "pending")
    res = (
      <Note tone="warn">
        Over the per action limit. {stillPending ? `Waiting for the owner as pending #${h.pendingId}.` : `Pending #${h.pendingId} is no longer waiting.`}
      </Note>
    );
  else if (received !== null)
    res = (
      <Note tone="info" icon="check">
        Received {outToken ? fmtToken(received, outToken, tokenMeta(outToken).decimals) : `${received} base units`}.
      </Note>
    );

  return (
    <div className={`tx ${open ? "open" : ""}`}>
      <button className="tx-h" onClick={onToggle} aria-expanded={open}>
        <span className="tx-ic">
          <Ic name={iconOf(a)} size={18} />
        </span>
        <span style={{ minWidth: 0 }}>
          <span className="tx-t" style={{ display: "block" }}>
            {actionTitle(a, h.actionType)}
          </span>
          <span className="tx-s" style={{ display: "block" }}>
            {name}, {new Date(Number(h.time) * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
          </span>
        </span>
        <span className="tx-amt tx-s">{a ? TYPE_LABEL[a.type] : `Type ${h.actionType}`}</span>
        <St s={status} />
        <span className="chev">
          <Ic name="chev" size={18} />
        </span>
      </button>
      {open && (
        <div className="tx-b">
          <dl className="kv">
            <dt>Signer</dt>
            <dd>{name}</dd>
            <dt>Key retired</dt>
            <dd>
              {keyNo(h.index)}, <span className="num">{h.retiredKey}</span>
            </dd>
            <dt>Next key</dt>
            <dd className="num">{h.nextKey}</dd>
            <dt>Commit</dt>
            <dd>
              <CommitLink revealTx={h.tx} />
            </dd>
            <dt>Reveal</dt>
            <dd>
              <TxLink hash={h.tx} />
            </dd>
            <dt>When</dt>
            <dd>{new Date(Number(h.time) * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</dd>
          </dl>
          <div className="why">
            {res && <div style={{ marginBottom: 14 }}>{res}</div>}
            {h.signerId > 0 ? (
              <>
                <h4>Agent's reason, from the audit topic</h4>
                <p>
                  {entry?.why ?? <span className="mut">{config.auditTopicId ? "No audit entry for this key." : "Audit topic not configured."}</span>}
                </p>
              </>
            ) : (
              <>
                <h4>Signed by the owner</h4>
                <p className="mut">Owner actions carry no reason and no policy.</p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CommitLink({ revealTx }: { revealTx: Hex }) {
  const { config } = useApp();
  const [state, setState] = useState<{ tx: Hex | null; error?: string } | null>(null);
  useEffect(() => {
    let stale = false;
    findCommitTx(config.mirrorUrl, config.account, revealTx).then(
      (tx) => !stale && setState({ tx }),
      (e) => !stale && setState({ tx: null, error: errText(e) }),
    );
    return () => {
      stale = true;
    };
  }, [config.mirrorUrl, config.account, revealTx]);
  if (!state) return <span className="sk" style={{ width: 90 }} />;
  if (!state.tx) return <span className="mut" title={state.error}>Not found</span>;
  return <TxLink hash={state.tx} />;
}
