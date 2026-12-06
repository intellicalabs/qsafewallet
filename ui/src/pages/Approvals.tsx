import type { PendingSwap } from "@rkw/core";
import { useData, useNow } from "../state/data";
import { useActions } from "../state/actions";
import { useNames } from "../state/names";
import { useLines } from "../state/lines";
import { fmtToken } from "../lib/tokens";
import { pastApprovals, pendingWords } from "../lib/words";
import { ByDay, Expires, HistoryUnavailable, Money } from "../components/ui";
import { useIgnored, useWaiting } from "../state/ignored";

export function WaitCard({ p }: { p: PendingSwap }) {
  const { account } = useData();
  const { canSign, openFlow, toast } = useActions();
  const { ignore } = useIgnored();
  const name = useNames();
  const now = useNow(15_000);
  const w = pendingWords(p, name);
  const agent = account?.agents.find((a) => a.id === p.signerId);
  const swap = p.action.type === "swap" ? p.action : null;
  const rule = swap && agent?.rules?.find((r) => r.token.toLowerCase() === swap.tokenIn.toLowerCase());
  const expired = Number(p.expiresAt) * 1000 <= now;
  return (
    <article className="panel appr">
      <div className="t">
        <Money text={w.ask} />
      </div>
      {rule && <p>It is over {w.agent}'s limit of {fmtToken(rule.perAction, rule.token)} per trade.</p>}
      <div className="appr-f">
        <button
          className="btn btn-p"
          disabled={!canSign.ok || expired}
          onClick={() => openFlow({ kind: "review", action: { type: "approve", pendingId: p.pendingId } })}
        >
          Approve
        </button>
        <button
          type="button"
          className="link ign"
          onClick={() => {
            ignore(p.pendingId);
            toast("Ignored. It expires by itself within the hour.");
            document.querySelector<HTMLElement>("main.page")?.focus({ preventScroll: true });
          }}
        >
          Ignore
        </button>
        <span className="hint">
          <Expires at={p.expiresAt} />
        </span>
      </div>
      {!canSign.ok && !expired && <p className="block">{canSign.reason}</p>}
    </article>
  );
}

export function IgnoreNote() {
  return (
    <p className="hint" style={{ margin: 0 }}>
      An ignored request disappears from here and expires by itself within the hour.
    </p>
  );
}

export function Approvals() {
  const { account } = useData();
  const name = useNames();
  const { list, failing } = useLines();
  const waiting = useWaiting() ?? [];
  const past = list ? pastApprovals(list) : null;
  return (
    <>
      <div className="ph">
        <h1>Approvals</h1>
        <p>An agent asks you when a trade is over its limits. Nothing moves until you approve.</p>
      </div>
      <section>
        <div className="sec-h">
          <h2>Waiting</h2>
        </div>
        {!account ? (
          <div className="empty">Loading</div>
        ) : waiting.length ? (
          <>
            {waiting.map((p) => (
              <WaitCard key={p.pendingId.toString()} p={p} />
            ))}
            <IgnoreNote />
          </>
        ) : (
          <div className="empty">
            <b>Nothing waits for you</b>
            Trades over an agent's limits appear here.
          </div>
        )}
      </section>
      <section className="sec">
        <div className="sec-h">
          <h2>Past approvals</h2>
        </div>
        {past === null ? (
          failing ? <HistoryUnavailable /> : <div className="empty">Loading</div>
        ) : past.length ? (
          <ByDay list={past} name={name} agentFace />
        ) : (
          <div className="empty">None yet.</div>
        )}
      </section>
    </>
  );
}
