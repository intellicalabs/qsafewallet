import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { normalize } from "viem/ens";
import { encodeAction, HBAR, hederaTestnet as net, type Action } from "@rkw/core";
import { useApp } from "../state/app";
import { balanceOf, useData, useNow } from "../state/data";
import { useKeys, ownerKeyAddress } from "../state/keys";
import { useActions, type Run } from "../state/actions";
import { actionRows, actionTitle, keyNo, outcomeText, signerName } from "../lib/describe";
import { BALANCE_TOKENS, fmtToken, RULE_TOKENS, sameAddr, tokenMeta } from "../lib/tokens";
import { AmountError, errText, fmtAmount, parseAmount, shortAddr } from "../lib/format";
import { Note, TxLink } from "./ui";
import { Ic } from "./Icons";

export function TxFlow() {
  const { flow, closeFlow, busy } = useActions();
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!flow) return;
    const last = document.activeElement as HTMLElement | null;
    const first = modalRef.current?.querySelector<HTMLElement>("input,select,button.btn-p,button.btn");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFlow();
      if (e.key === "Tab" && modalRef.current) {
        const f = Array.from(modalRef.current.querySelectorAll<HTMLElement>("button,input,select,a[href]")).filter((x) => !(x as HTMLButtonElement).disabled);
        if (!f.length) return;
        const a = f[0];
        const z = f[f.length - 1];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          z.focus();
        } else if (!e.shiftKey && document.activeElement === z) {
          e.preventDefault();
          a.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (last?.isConnected) last.focus();
    };
  }, [flow?.kind, closeFlow]);

  if (!flow) return null;
  const showProgress = flow.kind === "progress" || (busy && flow.kind !== "review");
  return (
    <div className="scrim show" onMouseDown={(e) => e.target === e.currentTarget && flow.kind !== "review" && closeFlow()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle" ref={modalRef}>
        {showProgress ? (
          <FlightView />
        ) : flow.kind === "send" ? (
          <SendForm initialToken={flow.token ?? HBAR} />
        ) : flow.kind === "addAgent" ? (
          <AddForm />
        ) : flow.kind === "review" ? (
          <Review action={flow.action} />
        ) : null}
      </div>
    </div>
  );
}

function Head({ title }: { title: string }) {
  const { closeFlow } = useActions();
  return (
    <div className="m-h">
      <h2 id="mTitle">{title}</h2>
      <button type="button" className="ibtn" onClick={closeFlow} aria-label="Close">
        <Ic name="x" size={18} />
      </button>
    </div>
  );
}

function Field({ id, label, error, hint, children }: { id: string; label: string; error?: string | null; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <span className="err">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

function amountOf(input: string, decimals: number): { value: bigint | null; error: string | null } {
  try {
    return { value: parseAmount(input, decimals), error: null };
  } catch (e) {
    return { value: null, error: e instanceof AmountError ? e.message : errText(e) };
  }
}

function SendForm({ initialToken }: { initialToken: Address }) {
  const { config, sepolia } = useApp();
  const { account } = useData();
  const { openFlow, closeFlow } = useActions();
  const [token, setToken] = useState<Address>(initialToken);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [shown, setShown] = useState(false);
  const [resolved, setResolved] = useState<{ name: string; address: Address | null; error?: string } | null>(null);
  const meta = tokenMeta(token);
  const balance = balanceOf(account, token);
  const name = to.trim().toLowerCase();
  const isName = name.endsWith(".eth");

  useEffect(() => {
    if (!isName) return setResolved(null);
    if (!sepolia) return setResolved({ name, address: null, error: "Set VITE_SEPOLIA_RPC_URL to send to a name." });
    let stale = false;
    const t = setTimeout(() => {
      sepolia
        .getEnsAddress({ name: normalize(name) })
        .then((a) => !stale && setResolved({ name, address: a ?? null, error: a ? undefined : "This name has no address." }))
        .catch((e) => !stale && setResolved({ name, address: null, error: errText(e) }));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [name, isName, sepolia]);

  const recipient: Address | null = isName
    ? resolved?.name === name ? resolved.address : null
    : /^0x[0-9a-f]{40}$/i.test(name) ? getAddress(name) : null;

  let toErr: string | null = null;
  if (isName && resolved?.name !== name) toErr = null;
  else if (isName && resolved?.error) toErr = resolved.error;
  else if (!recipient) toErr = "Enter an ENS name or a 0x address of 40 hex digits.";
  else if (sameAddr(recipient, config.account)) toErr = "The account cannot send to itself.";
  else if (/^0x0{40}$/i.test(recipient)) toErr = "The zero address cannot receive.";

  const amt = amountOf(amount, meta.decimals);
  let amtErr = amt.error;
  if (!amtErr && amt.value === 0n) amtErr = "Enter an amount above zero.";
  if (!amtErr && amt.value !== null && balance !== null && amt.value > balance) amtErr = `More than the ${fmtToken(balance, token)} available.`;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShown(true);
    if (toErr || amtErr || !recipient || amt.value === null) return;
    openFlow({ kind: "review", action: { type: "transfer", token, to: recipient, amount: amt.value } });
  };

  return (
    <form onSubmit={submit} noValidate>
      <Head title="Send" />
      <div className="m-b">
        <Field
          id="fTok"
          label="Asset"
          hint={
            balance === null ? "Balance loading" : (
              <>
                Available {fmtToken(balance, token, meta.decimals)}{" "}
                <button type="button" className="linkbtn" onClick={() => setAmount(fmtAmount(balance, meta.decimals, meta.decimals).replace(/,/g, ""))}>
                  Use all
                </button>
              </>
            )
          }
        >
          <select className="inp" id="fTok" value={token} onChange={(e) => setToken(e.target.value as Address)}>
            {BALANCE_TOKENS.map((t) => (
              <option key={t} value={t}>
                {tokenMeta(t).symbol}
              </option>
            ))}
          </select>
        </Field>
        <Field
          id="fTo"
          label="Recipient"
          error={shown || (to && isName) ? toErr : null}
          hint={isName && recipient ? <span className="num">{recipient}</span> : isName && resolved?.name !== name ? "Resolving on Sepolia…" : null}
        >
          <input
            className="inp"
            id="fTo"
            placeholder={`name.eth or 0x…`}
            autoComplete="off"
            spellCheck={false}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            aria-invalid={shown && !!toErr}
          />
        </Field>
        <Field id="fAmt" label="Amount" error={shown || amount ? amtErr : null}>
          <input
            className="inp"
            id="fAmt"
            inputMode="decimal"
            placeholder="0.00"
            autoComplete="off"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-invalid={shown && !!amtErr}
          />
        </Field>
      </div>
      <div className="m-f">
        <button type="button" className="btn btn-s" onClick={closeFlow}>
          Cancel
        </button>
        <button className="btn btn-p">Review</button>
      </div>
    </form>
  );
}

export function nextAgentId(ids: number[]): number {
  return ids.reduce((m, id) => Math.max(m, id), 0) + 1;
}

function AddForm() {
  const { config } = useApp();
  const { account } = useData();
  const { openFlow, closeFlow } = useActions();
  const [firstKey, setFirstKey] = useState("");
  const [token, setToken] = useState<Address>(net.usdc);
  const [v, setV] = useState({ h1: "5", h2: "30", t1: "10", t2: "60" });
  const [shown, setShown] = useState(false);
  const id = account ? nextAgentId(account.agents.map((a) => a.id)) : null;
  const tm = tokenMeta(token);

  const h1 = amountOf(v.h1, 8);
  const h2 = amountOf(v.h2, 8);
  const t1 = amountOf(v.t1, tm.decimals);
  const t2 = amountOf(v.t2, tm.decimals);
  const fk = firstKey.trim();
  const keyErr = !isAddress(fk, { strict: false }) || /^0x0{40}$/i.test(fk)
    ? "Paste the key 0 address that agent enroll printed."
    : account && [account.owner, ...account.agents].some((s) => sameAddr(s.key, fk))
      ? "This key already belongs to a signer."
      : null;
  const overDay =
    (h1.value !== null && h2.value !== null && h1.value > h2.value) || (t1.value !== null && t2.value !== null && t1.value > t2.value);
  const limitError =
    [h1, h2, t1, t2].find((x) => x.error)?.error ?? (overDay ? "A per action limit cannot be above the per day limit." : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShown(true);
    if (id === null || keyErr || limitError) return;
    openFlow({
      kind: "review",
      action: {
        type: "addAgent",
        id,
        firstKey: getAddress(fk),
        a: { token: HBAR, perAction: h1.value!, perDay: h2.value! },
        b: { token, perAction: t1.value!, perDay: t2.value! },
      },
    });
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });

  return (
    <form onSubmit={submit} noValidate>
      <Head title="Add agent" />
      <div className="m-b">
        <Field
          id="aKey"
          label="First key"
          error={shown || fk ? keyErr : null}
          hint={id !== null ? `Run agent enroll with AGENT_ID=${id}. Its ENS name will be ${signerName(id, config.ensName)}.` : null}
        >
          <input className="inp" id="aKey" placeholder="0x…" autoComplete="off" spellCheck={false} value={firstKey} onChange={(e) => setFirstKey(e.target.value)} aria-invalid={shown && !!keyErr} />
        </Field>
        <div className="inrow">
          <Field id="aH1" label="HBAR per action">
            <input className="inp" id="aH1" inputMode="decimal" value={v.h1} onChange={set("h1")} />
          </Field>
          <Field id="aH2" label="HBAR per day">
            <input className="inp" id="aH2" inputMode="decimal" value={v.h2} onChange={set("h2")} />
          </Field>
        </div>
        <Field id="aTok" label="Second token">
          <select className="inp" id="aTok" value={token} onChange={(e) => setToken(e.target.value as Address)}>
            {RULE_TOKENS.map((t) => (
              <option key={t.address} value={t.address}>
                {t.symbol}
              </option>
            ))}
          </select>
        </Field>
        <div className="inrow">
          <Field id="aU1" label={`${tm.symbol} per action`}>
            <input className="inp" id="aU1" inputMode="decimal" value={v.t1} onChange={set("t1")} />
          </Field>
          <Field id="aU2" label={`${tm.symbol} per day`}>
            <input className="inp" id="aU2" inputMode="decimal" value={v.t2} onChange={set("t2")} />
          </Field>
        </div>
        <span className="err">{shown ? limitError : null}</span>
        <p className="hint" style={{ margin: 0 }}>
          The agent can only swap between HBAR and {tm.symbol}, and can never transfer. A swap over the per action limit waits for you.
        </p>
      </div>
      <div className="m-f">
        <button type="button" className="btn btn-s" onClick={closeFlow}>
          Cancel
        </button>
        <button className="btn btn-p" disabled={id === null}>
          Review
        </button>
      </div>
    </form>
  );
}

const TYPE_NAME: Record<Action["type"], [string, string]> = {
  transfer: ["Transfer", "send"],
  swap: ["Swap", "swap"],
  addAgent: ["AddAgent", "new agent"],
  removeAgent: ["RemoveAgent", "removal"],
  approve: ["Approve", "approval"],
  associate: ["Associate", "association"],
};

function Review({ action }: { action: Action }) {
  const { config } = useApp();
  const { account } = useData();
  const keys = useKeys();
  const { canSign, start, closeFlow } = useActions();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [nextKey, setNextKey] = useState<Address | null>(null);
  const encoded = useMemo(() => {
    try {
      return encodeAction(action);
    } catch (e) {
      return { error: errText(e) };
    }
  }, [action]);
  const owner = account?.owner;
  const ownerIndex = owner?.index;

  // The next key is derived locally so the owner sees which key the account rotates to.
  useEffect(() => {
    if (ownerIndex === undefined) return;
    let stale = false;
    void keys.ownerStore.get("seed").then((seed) => {
      if (!stale) setNextKey(seed && seed.length === 32 ? ownerKeyAddress(seed, config.account, ownerIndex + 1n) : null);
    });
    return () => {
      stale = true;
    };
  }, [keys.ownerStore, config.account, ownerIndex]);

  const pending = action.type === "approve" ? account?.pending.find((p) => p.pendingId === action.pendingId) : undefined;
  const agentName = (id: number) => signerName(id, config.ensName);
  const wallet = config.ensName ?? "the account";
  let effect: string | null = null;
  if (action.type === "approve" && pending && pending.action.type === "swap") {
    const s = pending.action;
    effect = `Executes ${agentName(pending.signerId)}'s swap of ${fmtToken(s.amountIn, s.tokenIn)} for at least ${fmtToken(s.minAmountOut, s.tokenOut)} through SaucerSwap V1. The output is paid to ${wallet}.`;
  } else if (action.type === "approve") effect = "This pending swap is no longer on chain. The approval would be refused.";
  if (action.type === "removeAgent")
    effect = `Agent ${action.id} can no longer sign. Its name stops resolving, and its pending swaps can no longer be approved.`;
  if (action.type === "transfer") effect = `Moves ${fmtToken(action.amount, action.token, tokenMeta(action.token).decimals)} out of ${wallet}.`;

  const [typeName, verb] = TYPE_NAME[action.type];
  const k = owner ? Number(owner.index) + 1 : null;

  return (
    <>
      <Head title={`Review ${verb}`} />
      <div className="m-b">
        <div className="rv">
          <dl className="kv">
            <dt>Action</dt>
            <dd>
              {typeName} (type {"error" in encoded ? "?" : encoded.actionType})
            </dd>
            {actionRows(action, config.ensName).map((r) => (
              <Frag key={r.label} dt={r.label} dd={<span className={r.mono ? "num" : undefined}>{r.value}</span>} />
            ))}
            <dt>Signer</dt>
            <dd>{agentName(0)} (signer 0)</dd>
            <dt>Signs with</dt>
            <dd>{owner ? `${keyNo(owner.index)}, ${shortAddr(owner.key)}` : "…"}</dd>
            <dt>Next key</dt>
            <dd className="num">{nextKey ?? "Derived from the seed once imported"}</dd>
            {"error" in encoded ? null : (
              <>
                <dt>Action data</dt>
                <dd className="hexd">{encoded.actionData}</dd>
              </>
            )}
          </dl>
        </div>
        {effect && (
          <div className="note note-info" style={{ marginBottom: 12 }}>
            <Ic name="swap" size={16} />
            <span>{effect}</span>
          </div>
        )}
        {"error" in encoded && <Note tone="err">Cannot encode this action: {encoded.error}</Note>}
        {!canSign.ok && <div className="busy">{canSign.reason}</div>}
        {error && (
          <div style={{ marginBottom: 12 }}>
            <Note tone="err">{error}</Note>
          </div>
        )}
        <p className="hint" style={{ margin: 0 }}>
          {k !== null
            ? `Key ${k} signs this action once. A commit hides it for ${account!.wait.toString()} seconds; the reveal executes it, retires Key ${k} and installs Key ${k + 1}.`
            : "The current key signs this action once, then retires."}
        </p>
      </div>
      <div className="m-f">
        <button className="btn btn-s" onClick={closeFlow}>
          Cancel
        </button>
        <button
          className="btn btn-p"
          disabled={!canSign.ok || sending || "error" in encoded}
          onClick={async () => {
            setError(null);
            setSending(true);
            try {
              await start(action);
            } catch (e) {
              setError(errText(e));
            } finally {
              setSending(false);
            }
          }}
        >
          Sign and submit
        </button>
      </div>
    </>
  );
}

function Frag({ dt, dd }: { dt: string; dd: ReactNode }) {
  return (
    <>
      <dt>{dt}</dt>
      <dd>{dd}</dd>
    </>
  );
}

/** 0 signing, 1 committed and waiting, 2 revealing, 3 done. -1 failed before signing. */
export function stepOf(run: Run): number {
  switch (run.step) {
    case "preparing":
      return 0;
    case "signed":
    case "committed":
      return 1;
    case "revealing":
      return 2;
    case "done":
      return 3;
    case "error":
      return run.c ? (run.committedAt ? 2 : 1) : 0;
  }
}

/** Horizontal stepper, for the queue's in flight list. */
export function Stepper({ run, keyLabel }: { run: Run; keyLabel: string }) {
  const st = stepOf(run);
  const failed = run.step === "error";
  const cls = (i: number) => (failed && i === st ? "" : st > i || st === 3 ? "done" : st === i ? "now" : "");
  const dot = (i: number) => (
    <span className="dot">{failed && i === st ? <Ic name="x" size={14} /> : st > i || st === 3 ? <Ic name="check" size={14} /> : i + 1}</span>
  );
  return (
    <div className="stepper">
      <div className={`stp ${cls(0)}`}>
        {dot(0)}
        <b>Signed</b>
        <span>{keyLabel}</span>
      </div>
      <div className={`stp ${cls(1)}`}>
        {dot(1)}
        <b>Committed</b>
        <span>{st === 1 && run.readyAt !== undefined ? <WaitLeft run={run} suffix=" s to reveal" /> : st > 1 ? "Wait passed" : "Waiting for the commit"}</span>
        {st === 1 && <CdBar run={run} />}
      </div>
      <div className={`stp ${cls(2)}`}>
        {dot(2)}
        <b>Revealed</b>
        <span>{st === 3 ? `${keyLabel} retired` : st === 2 ? <span className="spin" /> : "Next key installed"}</span>
      </div>
    </div>
  );
}

function WaitLeft({ run, suffix = "" }: { run: Run; suffix?: string }) {
  const now = useNow(250);
  const secs = run.readyAt === undefined ? 0 : Math.max(0, Math.ceil(Number(run.readyAt) - now / 1000));
  return (
    <>
      {secs}
      {suffix}
    </>
  );
}

function CdBar({ run }: { run: Run }) {
  const { account } = useData();
  const now = useNow(250);
  const wait = account ? Number(account.wait) : 10;
  const left = run.readyAt === undefined ? wait : Math.max(0, Number(run.readyAt) - now / 1000);
  const pct = Math.min(100, Math.max(0, (1 - left / wait) * 100));
  return (
    <div className="cd">
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

function FlightView() {
  const { config } = useApp();
  const { run, busy, closeFlow, dismissRun } = useActions();
  if (!run)
    return (
      <>
        <Head title="No action in flight" />
        <div className="m-b hint">Nothing is being signed.</div>
      </>
    );
  const st = stepOf(run);
  const failed = run.step === "error";
  const k = run.index !== null ? Number(run.index) + 1 : null;
  const keyLabel = k !== null ? `Key ${k}` : "The current key";
  const cls = (i: number) => (failed && i === st ? "" : st > i || st === 3 ? "done" : st === i ? "now" : "");
  const dot = (i: number) => (
    <span className="dot">
      {failed && i === st ? <Ic name="x" size={14} /> : st > i || st === 3 ? <Ic name="check" size={14} /> : st === i ? <span className="spin" /> : i + 1}
    </span>
  );
  const r = run.receipt;
  const good = r && (r.outcome === "executed" || r.outcome === "pending");
  const title = run.action ? actionTitle(run.action) : "Finishing the outstanding action";

  return (
    <>
      <Head title={title} />
      <div className="m-b">
        {run.resumed && (
          <div style={{ marginBottom: 14 }}>
            <Note tone="info">An action signed before this page was closed is being finished. Every signed action goes to reveal.</Note>
          </div>
        )}
        <ol className="vstep">
          <li className={cls(0)}>
            {dot(0)}
            <div>
              <b>Signed</b>
              <p>
                {keyLabel} of {signerName(0, config.ensName)} signed the action. It was recorded in this browser before anything was sent.
              </p>
            </div>
          </li>
          <li className={cls(1)}>
            {dot(1)}
            <div>
              <b>Committed</b>
              <p>The commit is on chain. It shows no key, no signature and no trade.</p>
              {st === 1 && run.readyAt !== undefined && (
                <div className="big-cd">
                  <strong className="num">
                    <WaitLeft run={run} />
                  </strong>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, color: "var(--mut)" }}>seconds until the reveal</div>
                    <CdBar run={run} />
                  </div>
                </div>
              )}
            </div>
          </li>
          <li className={cls(2)}>
            {dot(2)}
            <div>
              <b>Revealed</b>
              <p>
                {st === 3
                  ? `${keyLabel} is retired and the next key is installed.`
                  : run.stalled
                    ? "The reveal has not landed in time. It is sent again every 3 seconds."
                    : "The signed action is revealed, checked and executed."}
              </p>
            </div>
          </li>
        </ol>
        {r && (
          <div className={`result ${good ? "" : "bad"}`}>
            <Ic name={good ? "check" : "alert"} size={20} />
            <div>
              <b>{outcomeText(r.outcome, r.reason)}</b>
              <div>
                {keyNo(r.index)} is retired. {r.outcome === "pending" && r.pendingId !== undefined && `Pending #${r.pendingId.toString()}. `}
                {r.commitTx && <>Commit <TxLink hash={r.commitTx} /> </>}
                {r.revealTx && <>Reveal <TxLink hash={r.revealTx} /></>}
              </div>
            </div>
          </div>
        )}
        {failed && (
          <div className="result bad">
            <Ic name="alert" size={20} />
            <div>
              <b>{run.error}</b>
            </div>
          </div>
        )}
      </div>
      <div className="m-f">
        {busy ? (
          <button className="btn btn-s" onClick={closeFlow}>
            Run in background
          </button>
        ) : (
          <button
            className="btn btn-p"
            onClick={() => {
              dismissRun();
              closeFlow();
            }}
          >
            Done
          </button>
        )}
      </div>
    </>
  );
}
