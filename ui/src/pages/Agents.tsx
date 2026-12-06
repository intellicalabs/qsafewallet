import type { Rule, SignerState } from "@rkw/core";
import { useData, useNow } from "../state/data";
import { useActions } from "../state/actions";
import { useNames } from "../state/names";
import { useLines } from "../state/lines";
import { agentHref, href } from "../state/router";
import { fmtToken } from "../lib/tokens";
import { shortAddr } from "../lib/format";
import { pastApprovals } from "../lib/words";
import { keyNo, signerName } from "../lib/describe";
import { useApp } from "../state/app";
import { useWaiting } from "../state/ignored";
import { Lifeline } from "../components/infographics/Lifeline";
import { Avatar, ByDay, CopyBtn, Details, HistoryUnavailable } from "../components/ui";
import { Ic } from "../components/Icons";
import { IgnoreNote, WaitCard } from "./Approvals";
import { hashscan } from "../lib/config";

const WINDOW = 86_400n;

/** The total in effect: the stored amount while the window is open, otherwise zero (SPEC section 4.3). */
export function spentInEffect(agent: SignerState, token: string, nowSec: bigint): bigint {
  const s = agent.spent?.find((x) => x.token.toLowerCase() === token.toLowerCase());
  if (!s || nowSec >= s.windowStart + WINDOW) return 0n;
  return s.amount;
}

/** "Key N, live", the short address and a copy control. The sentence about keys changing is said once, at the top. */
function KeyLine({ s }: { s: SignerState }) {
  return (
    <div className="keyline">
      <b>{keyNo(s.index)}, live</b>
      <span className="mono">{shortAddr(s.key)}</span>
      <CopyBtn text={s.key} />
    </div>
  );
}

export function Agents() {
  const { account } = useData();
  const { openFlow, canSign } = useActions();
  const name = useNames();
  const agents = account?.agents ?? [];
  return (
    <>
      <div className="ph">
        <h1>Agents</h1>
        <p>Each agent trades inside limits you set. A key changes after every action, so each row shows the one that is live now.</p>
      </div>
      <div className="panel ag-wrap">
        <div className="ag">
          <Avatar id={0} name="You" lg />
          <div>
            <h3>You</h3>
            {account ? <KeyLine s={account.owner} /> : <div className="keyline"><span className="hint">Loading</span></div>}
          </div>
          <span className="state">Live</span>
        </div>
        {agents.map((a) => (
          <div key={a.id} className="ag">
            <Avatar id={a.id} name={name(a.id)} lg />
            <div>
              <h3>
                <a className="ag-l" href={agentHref(a.id)}>
                  {name(a.id)}
                </a>
              </h3>
              {a.active ? (
                <KeyLine s={a} />
              ) : (
                <div className="keyline">
                  <span className="hint">Removed. It can no longer sign.</span>
                </div>
              )}
            </div>
            <span className={`state ${a.active ? "" : "off"}`}>
              {a.active ? "Trading" : "Removed"}{" "}
              <span className="chev">
                <Ic name="chev" size={16} />
              </span>
            </span>
          </div>
        ))}
      </div>
      <div className="acts">
        <button className="btn btn-p" disabled={!canSign.ok || !account} onClick={() => openFlow({ kind: "addAgent" })}>
          Add agent
        </button>
      </div>
      {!canSign.ok && <p className="block">{canSign.reason}</p>}
    </>
  );
}

function Limit({ rule, agent }: { rule: Rule; agent: SignerState }) {
  const now = BigInt(Math.floor(useNow(30_000) / 1000));
  const spent = spentInEffect(agent, rule.token, now);
  const pct = rule.perDay === 0n ? (spent > 0n ? 100 : 0) : Math.min(100, Number((spent * 10_000n) / rule.perDay) / 100);
  return (
    <div className="lim">
      <p>
        Up to {fmtToken(rule.perAction, rule.token)} per trade, {fmtToken(rule.perDay, rule.token)} per day.
      </p>
      <div className={`meter ${pct > 80 ? "hi" : ""}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Spent today">
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="sp">
        <span>Spent today</span>
        <span className="num">
          {fmtToken(spent, rule.token)} of {fmtToken(rule.perDay, rule.token)}
        </span>
      </div>
    </div>
  );
}

export function AgentPage({ id }: { id: number }) {
  const { config } = useApp();
  const { account, history } = useData();
  const waiting = useWaiting();
  const { openFlow, canSign } = useActions();
  const name = useNames();
  const { list, failing } = useLines();
  const a = account?.agents.find((x) => x.id === id);
  const back = (
    <a className="back" href={href("agents")}>
      <Ic name="back" size={16} />
      Agents
    </a>
  );
  if (!account)
    return (
      <>
        {back}
        <div className="empty">Loading</div>
      </>
    );
  if (!a)
    return (
      <>
        {back}
        <div className="empty">
          <b>No such agent</b>
          It may not have been added yet.
        </div>
      </>
    );
  const n = name(id);
  const wait = (waiting ?? []).filter((p) => p.signerId === id);
  const used = history ? history.filter((h) => h.signerId === id).map((h) => h.index) : [];
  const past = list ? pastApprovals(list).filter((l) => l.agentId === id) : [];
  const acts = list ? list.filter((l) => l.item.signerId === id) : [];
  return (
    <>
      {back}
      <div className="ph" style={{ display: "flex", gap: "var(--space-4)", alignItems: "center" }}>
        <Avatar id={id} name={n} lg />
        <div>
          <h1>{n}</h1>
          {config.ensName && <div className="ens">{signerName(id, config.ensName)}</div>}
        </div>
      </div>
      {a.active ? (
        <section className="panel" style={{ marginBottom: "var(--space-7)" }}>
          <KeyLine s={a} />
          <Lifeline id={id} name={n} used={used} live={a.index} />
        </section>
      ) : (
        <p className="state off">Removed. It can no longer sign.</p>
      )}
      <section>
        <div className="sec-h">
          <h2>Limits</h2>
        </div>
        <div className="panel lims">
          {(a.rules ?? []).map((r) => (
            <Limit key={r.token} rule={r} agent={a} />
          ))}
        </div>
        <p className="hint" style={{ margin: "var(--space-3) 0 0" }}>
          Limits are set when the agent is added.
        </p>
      </section>
      <section className="sec">
        <div className="sec-h">
          <h2>Approvals</h2>
        </div>
        {wait.map((p) => (
          <WaitCard key={p.pendingId.toString()} p={p} />
        ))}
        {wait.length > 0 && <IgnoreNote />}
        {past.length > 0 && <ByDay list={past} name={name} />}
        {!wait.length && !past.length && <div className="empty">{list === null ? `Nothing from ${n} waits for you.` : `${n} has not asked for an approval.`}</div>}
      </section>
      <section className="sec">
        <div className="sec-h">
          <h2>Actions</h2>
        </div>
        {list === null ? failing ? <HistoryUnavailable /> : <div className="empty">Loading</div> : acts.length ? <ByDay list={acts} name={name} /> : <div className="empty">No actions yet.</div>}
      </section>
      {a.active && (
        <Details
          rows={[
            [
              "Live key",
              <a key="k" href={hashscan.account(a.key)} target="_blank" rel="noopener noreferrer">
                {a.key}
              </a>,
            ],
            ["Keys used", a.index.toString()],
            ["Signer id", String(id)],
          ]}
        />
      )}
      {a.active && (
        <div className="danger-zone">
          <p>Removing {n} stops it from trading. Its waiting approvals are cancelled.</p>
          <button className="btn btn-d btn-s" disabled={!canSign.ok} onClick={() => openFlow({ kind: "review", action: { type: "removeAgent", id } })}>
            Remove agent
          </button>
        </div>
      )}
    </>
  );
}
