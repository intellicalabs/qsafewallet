import type { Rule, SignerState } from "@rkw/core";
import { useApp } from "../state/app";
import { useData, useNow } from "../state/data";
import { useActions } from "../state/actions";
import { useEns } from "../state/ens";
import { keyNo, signerName } from "../lib/describe";
import { fmtToken, sameAddr, tokenMeta } from "../lib/tokens";
import { fmtAmount, fmtDuration, shortAddr } from "../lib/format";
import { Avatar, Bar, Note, Sk, TokIcon } from "../components/ui";
import { Ic } from "../components/Icons";
import { nextAgentId } from "../components/TxFlow";

const WINDOW = 86_400n;

/** The total in effect: the stored amount while the window is open, otherwise zero (SPEC section 4.3). */
export function spentInEffect(agent: SignerState, token: string, nowSec: bigint): { amount: bigint; resetsAt: bigint | null } {
  const s = agent.spent?.find((x) => x.token.toLowerCase() === token.toLowerCase());
  if (!s || nowSec >= s.windowStart + WINDOW) return { amount: 0n, resetsAt: null };
  return { amount: s.amount, resetsAt: s.windowStart + WINDOW };
}

export function Agents() {
  const { config } = useApp();
  const { account, errors } = useData();
  const { openFlow, canSign } = useActions();
  const agents = account?.agents ?? [];
  const active = agents.filter((a) => a.active);
  const removed = agents.filter((a) => !a.active);
  const names = config.ensName ? active.map((a) => signerName(a.id, config.ensName)) : [];
  const ens = useEns(names, ["description"]);
  const next = nextAgentId(agents.map((a) => a.id));

  return (
    <>
      <div className="ph">
        <div>
          <h2>Agents</h2>
          <p>
            Each agent trades between two tokens inside limits the contract enforces. A swap over the per action limit waits for you. A refused
            action still retires the agent's key.
          </p>
        </div>
      </div>
      {errors.account && (
        <div style={{ marginBottom: 16 }}>
          <Note tone="err">Agents may be stale: {errors.account}</Note>
        </div>
      )}
      {!account ? (
        <div className="agents">
          <div className="card" style={{ padding: 22, minHeight: 280 }}>
            <Sk w="60%" />
          </div>
        </div>
      ) : (
        <div className="agents">
          {active.map((a) => {
            const name = signerName(a.id, config.ensName);
            return <AgentCard key={a.id} agent={a} name={name} rec={config.ensName ? ens[name] : undefined} />;
          })}
          <button className="addcard" disabled={!canSign.ok} title={canSign.ok ? undefined : canSign.reason} onClick={() => openFlow({ kind: "addAgent" })}>
            <span className="plus">
              <Ic name="plus" size={22} />
            </span>
            <b style={{ color: "var(--ink)" }}>Add agent {next}</b>
            <span>Run agent enroll with AGENT_ID={next}, then give it an HBAR rule and a token rule.</span>
          </button>
        </div>
      )}
      {removed.length > 0 && (
        <>
          <h3 className="sec-t" style={{ marginTop: 28 }}>
            Removed
          </h3>
          <div className="card">
            <ul className="list">
              {removed.map((a) => (
                <li className="li" key={a.id}>
                  <span className="tx-ic">
                    <Ic name="minus" size={18} />
                  </span>
                  <div className="li-main">
                    <div className="li-t">Agent {a.id}</div>
                    <div className="li-s">
                      {signerName(a.id, config.ensName)}, stopped at {keyNo(a.index)}. The id is never reused.
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </>
  );
}

function AgentCard({ agent, name, rec }: { agent: SignerState; name: string; rec?: { address: string | null; texts: Record<string, string | null>; error?: string } }) {
  const { openFlow, canSign } = useActions();
  const now = BigInt(Math.floor(useNow(5000) / 1000));
  const label = rec?.texts.description || `Agent ${agent.id}`;
  return (
    <article className="card">
      <div className="ag-h">
        <Avatar seed={agent.key} size={40} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h3>{label}</h3>
          <div className="li-s" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {name}
          </div>
        </div>
        <span className="chip chip-net num">{keyNo(agent.index)}</span>
      </div>
      {(agent.rules ?? []).map((r) => (
        <RuleView key={r.token} rule={r} agent={agent} now={now} />
      ))}
      <div className="ag-f">
        <span className="li-s num" title={agent.key}>
          {shortAddr(agent.key)}
          {rec && !rec.error && rec.address && (sameAddr(rec.address, agent.key) ? " · name current" : " · name lags")}
        </span>
        <button
          className="btn btn-d btn-sm"
          disabled={!canSign.ok}
          title={canSign.ok ? undefined : canSign.reason}
          onClick={() => openFlow({ kind: "review", action: { type: "removeAgent", id: agent.id } })}
        >
          Remove
        </button>
      </div>
    </article>
  );
}

function RuleView({ rule, agent, now }: { rule: Rule; agent: SignerState; now: bigint }) {
  const m = tokenMeta(rule.token);
  const { amount, resetsAt } = spentInEffect(agent, rule.token, now);
  return (
    <div className="rule">
      <div className="rule-t">
        <TokIcon symbol={m.symbol} size={24} />
        {m.symbol}
      </div>
      <div className="rule-l">
        <div>
          <small>Per action</small>
          <b className="num">{fmtToken(rule.perAction, rule.token)}</b>
        </div>
        <div>
          <small>Per day</small>
          <b className="num">{fmtToken(rule.perDay, rule.token)}</b>
        </div>
      </div>
      <div className="spent">
        <span>{resetsAt ? `Spent today, resets in ${fmtDuration(Number(resetsAt - now))}` : "Spent today"}</span>
        <span className="num">
          {fmtToken(amount, rule.token)} of {fmtAmount(rule.perDay, m.decimals)}
        </span>
      </div>
      <Bar value={amount} max={rule.perDay} />
    </div>
  );
}
