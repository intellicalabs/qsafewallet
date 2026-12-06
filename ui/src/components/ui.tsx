import { useState, type ReactNode } from "react";
import { hashscan } from "../lib/config";
import { shortAddr } from "../lib/format";
import { useActions, useToast } from "../state/actions";
import { useNow } from "../state/data";
import { expiresIn, when, dayLabel, type Line } from "../lib/words";
import { Ic } from "./Icons";

export function Avatar({ id, name, lg = false }: { id: number; name: string; lg?: boolean }) {
  return (
    <span className={`av ${id === 0 ? "you" : ""} ${lg ? "lg" : ""}`} aria-hidden="true">
      {id === 0 ? "Y" : name.replace(/^agent\s+/i, "").slice(0, 1).toUpperCase()}
    </span>
  );
}

export function CopyBtn({ text, label, failText }: { text: string; label?: string; failText?: string }) {
  const [done, setDone] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const toast = useToast();
  return (
    <button
      type="button"
      className={`${label ? "btn btn-q btn-s" : "ibtn"} ${done ? "ok-state" : ""}`}
      aria-label={done ? "Copied" : label ?? "Copy address"}
      onClick={(e) => {
        e.stopPropagation();
        const fail = () => {
          const msg = failText ?? `Copy is blocked here. The address is ${text}`;
          if (toast) toast(msg, true);
          else setBlocked(true);
        };
        try {
          void navigator.clipboard.writeText(text).then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1800);
          }, fail);
        } catch {
          fail();
        }
      }}
    >
      <Ic name={done ? "check" : "copy"} size={label ? 16 : 17} width={done ? 2 : 1.6} />
      {label ? (done ? "Copied" : blocked ? "Copy is blocked here" : label) : null}
    </button>
  );
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a href={hashscan.tx(hash)} target="_blank" rel="noopener noreferrer">
      {shortAddr(hash)}
    </a>
  );
}

export function Sk({ w }: { w?: number | string }) {
  return <span className="sk" style={w !== undefined ? { width: w } : undefined} />;
}

/** The only place technical numbers appear: a collapsed Details disclosure. */
export function Details({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <details>
      <summary>Details</summary>
      <dl className="kv tech">
        {rows.map(([k, v]) => (
          <Pair key={k} k={k} v={v} />
        ))}
      </dl>
    </details>
  );
}

function Pair({ k, v }: { k: string; v: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <Pair key={k} k={k} v={v} />
      ))}
    </dl>
  );
}

const MONEY = /(?<![#\w.])\$?\d[\d,]*(?:\.\d+)?(?: (?:HBAR|USDC|SAUCE))?/g;

/** Sets amounts inside a sentence in the sans face with tabular figures; the serif is for words only. */
export function Money({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(MONEY)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <span key={at} className="amt">
        {m[0]}
      </span>,
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** One close control per sheet: the footer button. Escape and the backdrop also close. */
export function SheetHead({ title, sub }: { title: string; sub?: ReactNode }) {
  return (
    <div className="sh-h">
      <div>
        <h2 id="shT">
          <Money text={title} />
        </h2>
        {sub ? <p>{sub}</p> : null}
      </div>
    </div>
  );
}

const RES_CLASS: Record<string, string> = { Refused: "bad", Failed: "bad", Approved: "good", Waiting: "warn" };

export function Res({ r }: { r: string }) {
  if (r === "Done") return null;
  return <span className={`res ${RES_CLASS[r] ?? ""}`}>{r}</span>;
}

export function Row({ l, name, open = true, agentFace = false }: { l: Line; name: (id: number) => string; open?: boolean; agentFace?: boolean }) {
  const { openFlow } = useActions();
  const who = agentFace && l.agentId !== undefined ? l.agentId : l.item.signerId;
  const body = (
    <>
      <Avatar id={who} name={name(who)} />
      <span className="s">
        {l.text}
        <small>{when(l.time)}</small>
      </span>
      <Res r={l.result} />
    </>
  );
  return (
    <li>
      {open ? (
        <button className="row" onClick={() => openFlow({ kind: "item", id: l.id })}>
          {body}
        </button>
      ) : (
        <div className="row">{body}</div>
      )}
    </li>
  );
}

/** Rows grouped under a day heading, as in the mock. */
export function ByDay({ list, name, open = true, agentFace = false }: { list: Line[]; name: (id: number) => string; open?: boolean; agentFace?: boolean }) {
  const groups: { day: string; items: Line[] }[] = [];
  for (const l of list) {
    const d = dayLabel(l.time);
    if (groups.length === 0 || groups[groups.length - 1].day !== d) groups.push({ day: d, items: [] });
    groups[groups.length - 1].items.push(l);
  }
  return (
    <>
      {groups.map((g) => (
        <div key={g.day}>
          <h3 className="day">{g.day}</h3>
          <ul className="rows">
            {g.items.map((l) => (
              <Row key={l.id} l={l} name={name} open={open} agentFace={agentFace} />
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

export function Expires({ at }: { at: bigint }) {
  const now = useNow(15_000);
  return <>{expiresIn(Number(at) * 1000 - now)}</>;
}

/** The inline state when the history source cannot be read. It is calm on purpose: nothing is lost. */
export function HistoryUnavailable() {
  return (
    <div className="empty">
      <b>Activity is not available right now</b>
      qsafewallet cannot reach the history service. Your balance, approvals and sending still work.
    </div>
  );
}
