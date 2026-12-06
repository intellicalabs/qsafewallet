import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { normalize } from "viem/ens";
import { HBAR, hederaTestnet as net, type Action, type Receipt } from "@rkw/core";
import { useApp } from "../state/app";
import { balanceOf, useData, useNow } from "../state/data";
import { useKeys, ownerKeyAddress } from "../state/keys";
import { useActions, type Run } from "../state/actions";
import { useNames } from "../state/names";
import { useLines } from "../state/lines";
import { keyNo } from "../lib/describe";
import { BALANCE_TOKENS, fmtToken, RULE_TOKENS, sameAddr, tokenMeta } from "../lib/tokens";
import { AmountError, errText, fmtAmount, parseAmount, shortAddr } from "../lib/format";
import { FAUCET_URL, FEE_LOW_WEI } from "../lib/config";
import { findCommitTx } from "../lib/mirror";
import { actionDoing, actionDone, actionDoneTitle, plainReason, when, type Line } from "../lib/words";
import { CopyBtn, Details, KV, SheetHead, TxLink } from "./ui";
import { Ic } from "./Icons";
import { ActionPicture, type ActionPhase } from "./infographics/ActionPicture";
import { ExposureTimeline, NowLater } from "./infographics/QuantumSafe";
import { actionsLeft, fmtHbar } from "./Shell";

export function TxFlow() {
  const { flow, closeFlow, busy } = useActions();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!flow) return;
    const last = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("input,select,.btn-p,.btn")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFlow();
      if (e.key === "Tab" && ref.current) {
        const f = Array.from(ref.current.querySelectorAll<HTMLElement>("button,input,select,a[href],summary")).filter((x) => !(x as HTMLButtonElement).disabled);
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

  // The page behind an open sheet does not scroll.
  const open = flow !== null;
  useEffect(() => {
    if (!open) return;
    document.body.classList.add("lock");
    return () => document.body.classList.remove("lock");
  }, [open]);

  if (!flow) return null;
  const progress = flow.kind === "progress" || (busy && (flow.kind === "send" || flow.kind === "addAgent"));
  return (
    <div className="scrim show" onMouseDown={(e) => e.target === e.currentTarget && flow.kind !== "review" && closeFlow()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="shT" ref={ref}>
        {progress ? (
          <Progress />
        ) : flow.kind === "send" ? (
          <SendForm initialToken={flow.token ?? HBAR} />
        ) : flow.kind === "addAgent" ? (
          <AddForm />
        ) : flow.kind === "review" ? (
          <Confirm action={flow.action} />
        ) : flow.kind === "receive" ? (
          <Receive />
        ) : flow.kind === "topup" ? (
          <TopUp />
        ) : flow.kind === "item" ? (
          <Item id={flow.id} />
        ) : flow.kind === "qs" ? (
          <QuantumSafeSheet />
        ) : null}
      </div>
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

function Foot({ children }: { children: ReactNode }) {
  return <div className="sh-f">{children}</div>;
}

function CloseBtn({ label = "Cancel" }: { label?: string }) {
  const { closeFlow } = useActions();
  return (
    <button type="button" className="btn btn-q" onClick={closeFlow}>
      {label}
    </button>
  );
}

function SendForm({ initialToken }: { initialToken: Address }) {
  const { config, sepolia } = useApp();
  const { account } = useData();
  const { openFlow } = useActions();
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
    if (!sepolia) return setResolved({ name, address: null, error: "Names cannot be looked up in this build. Enter an address." });
    let stale = false;
    const t = setTimeout(() => {
      sepolia
        .getEnsAddress({ name: normalize(name) })
        .then((a) => !stale && setResolved({ name, address: a ?? null, error: a ? undefined : "This name has no address." }))
        .catch(() => !stale && setResolved({ name, address: null, error: "This name could not be looked up." }));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [name, isName, sepolia]);

  const recipient: Address | null = isName ? (resolved?.name === name ? resolved.address : null) : /^0x[0-9a-f]{40}$/i.test(name) ? getAddress(name) : null;

  let toErr: string | null = null;
  if (isName && resolved?.name !== name) toErr = null;
  else if (isName && resolved?.error) toErr = resolved.error;
  else if (!recipient) toErr = "Enter an address: 0x and 40 letters or digits, or a name ending in .eth.";
  else if (sameAddr(recipient, config.account)) toErr = "That is this wallet.";
  else if (/^0x0{40}$/i.test(recipient)) toErr = "That address cannot receive.";

  const amt = amountOf(amount, meta.decimals);
  let amtErr = amt.error;
  if (!amtErr && amt.value === 0n) amtErr = "Enter an amount above zero.";
  if (!amtErr && amt.value !== null && balance !== null && amt.value > balance) amtErr = `You have ${fmtToken(balance, token)}.`;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShown(true);
    if (toErr || amtErr || !recipient || amt.value === null) return;
    openFlow({ kind: "review", action: { type: "transfer", token, to: recipient, amount: amt.value } });
  };

  return (
    <form onSubmit={submit} noValidate>
      <SheetHead title="Send" />
      <Field id="sTok" label="Asset" hint={balance === null ? null : `You have ${fmtToken(balance, token)}`}>
        <select className="inp" id="sTok" value={token} onChange={(e) => setToken(e.target.value as Address)}>
          {BALANCE_TOKENS.map((t) => (
            <option key={t} value={t}>
              {tokenMeta(t).symbol}
            </option>
          ))}
        </select>
      </Field>
      <Field id="sTo" label="To" error={shown || (to && isName) ? toErr : null} hint={isName && recipient ? shortAddr(recipient) : isName && resolved?.name !== name ? "Looking up the name" : null}>
        <input className="inp mono" id="sTo" placeholder="0x… or name.eth" autoComplete="off" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={shown && !!toErr} />
      </Field>
      <Field id="sAmt" label="Amount" error={shown || amount ? amtErr : null}>
        <input className="inp" id="sAmt" inputMode="decimal" placeholder="0" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={shown && !!amtErr} />
      </Field>
      <Foot>
        <CloseBtn />
        <button className="btn btn-p">Continue</button>
      </Foot>
    </form>
  );
}

export function nextAgentId(ids: number[]): number {
  return ids.reduce((m, id) => Math.max(m, id), 0) + 1;
}

function AddForm() {
  const { account } = useData();
  const { openFlow } = useActions();
  const [firstKey, setFirstKey] = useState("");
  const [token, setToken] = useState<Address>(net.usdc);
  const [v, setV] = useState({ h1: "5", h2: "30", t1: "2", t2: "10" });
  const [shown, setShown] = useState(false);
  const id = account ? nextAgentId(account.agents.map((a) => a.id)) : null;
  const tm = tokenMeta(token);
  const h1 = amountOf(v.h1, 8);
  const h2 = amountOf(v.h2, 8);
  const t1 = amountOf(v.t1, tm.decimals);
  const t2 = amountOf(v.t2, tm.decimals);
  const fk = firstKey.trim();
  const keyErr =
    !isAddress(fk, { strict: false }) || /^0x0{40}$/i.test(fk)
      ? "Paste the address the agent showed when it was set up."
      : account && [account.owner, ...account.agents].some((s) => sameAddr(s.key, fk))
        ? "This key is already in use."
        : null;
  const overDay = (h1.value !== null && h2.value !== null && h1.value > h2.value) || (t1.value !== null && t2.value !== null && t1.value > t2.value);
  const limitError = [h1, h2, t1, t2].find((x) => x.error)?.error ?? (overDay ? "A per trade limit cannot be above the per day limit." : null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShown(true);
    if (id === null || keyErr || limitError) return;
    openFlow({
      kind: "review",
      action: { type: "addAgent", id, firstKey: getAddress(fk), a: { token: HBAR, perAction: h1.value!, perDay: h2.value! }, b: { token, perAction: t1.value!, perDay: t2.value! } },
    });
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });

  return (
    <form onSubmit={submit} noValidate>
      <SheetHead title="Add agent" sub="Set how much it may trade. Anything above waits for your approval." />
      <Field id="aKey" label="Agent address" error={shown || fk ? keyErr : null} hint={id !== null ? `The agent shows this when it is set up as agent ${id}.` : null}>
        <input className="inp mono" id="aKey" placeholder="0x…" autoComplete="off" spellCheck={false} value={firstKey} onChange={(e) => setFirstKey(e.target.value)} aria-invalid={shown && !!keyErr} />
      </Field>
      <div className="two">
        <Field id="a1" label="HBAR per trade">
          <input className="inp" id="a1" inputMode="decimal" value={v.h1} onChange={set("h1")} />
        </Field>
        <Field id="a2" label="HBAR per day">
          <input className="inp" id="a2" inputMode="decimal" value={v.h2} onChange={set("h2")} />
        </Field>
      </div>
      <Field id="aTok" label="It trades HBAR with">
        <select className="inp" id="aTok" value={token} onChange={(e) => setToken(e.target.value as Address)}>
          {RULE_TOKENS.map((t) => (
            <option key={t.address} value={t.address}>
              {t.symbol}
            </option>
          ))}
        </select>
      </Field>
      <div className="two">
        <Field id="a3" label={`${tm.symbol} per trade`}>
          <input className="inp" id="a3" inputMode="decimal" value={v.t1} onChange={set("t1")} />
        </Field>
        <Field id="a4" label={`${tm.symbol} per day`}>
          <input className="inp" id="a4" inputMode="decimal" value={v.t2} onChange={set("t2")} />
        </Field>
      </div>
      <span className="err">{shown ? limitError : null}</span>
      <Foot>
        <CloseBtn />
        <button className="btn btn-p" disabled={id === null}>
          Continue
        </button>
      </Foot>
    </form>
  );
}

function useWallet(): string {
  const { config } = useApp();
  return config.ensName ?? "your wallet";
}

function confirmWords(action: Action, ctx: { name: (id: number) => string; wallet: string; pending: ReturnType<typeof useData>["account"] }) {
  const { name, wallet } = ctx;
  switch (action.type) {
    case "transfer":
      return { ask: `Send ${fmtToken(action.amount, action.token)}?`, say: `To ${shortAddr(action.to)}. It leaves ${wallet}.`, cta: "Send" };
    case "approve": {
      const p = ctx.pending?.pending.find((x) => x.pendingId === action.pendingId);
      if (!p || p.action.type !== "swap") return { ask: "Approve this swap?", say: "This request is no longer waiting. The approval would not go through.", cta: "Approve" };
      const s = p.action;
      return {
        ask: `Approve ${name(p.signerId)}'s swap?`,
        say: `${fmtToken(s.amountIn, s.tokenIn)} for at least ${fmtToken(s.minAmountOut, s.tokenOut)}. The result is paid to ${wallet}.`,
        cta: "Approve",
      };
    }
    case "removeAgent":
      return {
        ask: `Remove ${name(action.id)}?`,
        say: `${name(action.id)} stops trading at once and its waiting approvals are cancelled. Its past actions stay in Activity.`,
        cta: "Remove agent",
        danger: true,
      };
    case "addAgent": {
      const r = (x: typeof action.a) => `up to ${fmtToken(x.perAction, x.token)} per trade and ${fmtToken(x.perDay, x.token)} per day`;
      return { ask: `Add agent ${action.id}?`, say: `It may trade ${r(action.a)}, and ${r(action.b)}.`, cta: "Add agent" };
    }
    case "swap":
      return { ask: `Swap ${fmtToken(action.amountIn, action.tokenIn)}?`, say: `For at least ${fmtToken(action.minAmountOut, action.tokenOut)}.`, cta: "Swap" };
    case "associate":
      return { ask: `Turn on ${tokenMeta(action.token).symbol}?`, say: "The wallet can then hold it.", cta: "Turn on" };
  }
}

function Confirm({ action }: { action: Action }) {
  const { config } = useApp();
  const { account } = useData();
  const keys = useKeys();
  const name = useNames();
  const wallet = useWallet();
  const { canSign, start } = useActions();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [nextKey, setNextKey] = useState<Address | null>(null);
  const ownerIndex = account?.owner.index;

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

  const w = confirmWords(action, { name, wallet, pending: account });
  const secs = account ? Number(account.wait) + 2 : 12;
  return (
    <>
      <SheetHead title={w.ask} sub={w.say} />
      <p className="hint" style={{ margin: 0 }}>
        Signed with your one time key. It takes about {secs} seconds.
      </p>
      {!canSign.ok && <p className="block">{canSign.reason}</p>}
      {error && <div className="note note-err">{error}</div>}
      <Details
        rows={[
          ["Signs with", account ? `${keyNo(account.owner.index)}, used once` : "…"],
          ["Next key", nextKey ? <span className="mono">{shortAddr(nextKey)}</span> : "Made when this signs"],
          ["Fee", "Paid from fee credit"],
        ]}
      />
      <Foot>
        <CloseBtn />
        <button
          className={`btn ${"danger" in w && w.danger ? "btn-d" : "btn-p"}`}
          disabled={!canSign.ok || sending}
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
          {w.cta}
        </button>
      </Foot>
    </>
  );
}

/** 0 signing, 1 waiting, 2 finishing, 3 done. */
function stepOf(run: Run): number {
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

function SecsLeft({ readyAt }: { readyAt: bigint }) {
  const now = useNow(250);
  return <>{Math.max(0, Math.ceil(Number(readyAt) - now / 1000))} s</>;
}

function outcomeLine(r: Receipt): { text: string; bad: boolean } | null {
  switch (r.outcome) {
    case "executed":
      return null;
    case "pending":
      return { text: "It is waiting for an approval.", bad: false };
    case "superseded":
      return { text: "Another device used this key first. Signing has stopped.", bad: true };
    case "removed":
      return { text: "This wallet can no longer sign.", bad: true };
    default:
      return { text: `It did not go through. ${plainReason(r.reason, "You")}`, bad: true };
  }
}

function Progress() {
  const { account } = useData();
  const name = useNames();
  const { run, busy, closeFlow, dismissRun } = useActions();
  if (!run)
    return (
      <>
        <SheetHead title="Nothing is running" />
        <Foot>
          <CloseBtn label="Close" />
        </Foot>
      </>
    );
  const st = stepOf(run);
  const failed = run.step === "error";
  const wait = account ? Number(account.wait) : 10;
  const cls = (i: number) => (failed && i === st ? "fail" : st > i || st === 3 ? "done" : st === i || (i === 1 && st === 2) ? "now" : "");
  const mark = (i: number) => {
    const c = cls(i);
    return (
      <span className="m">
        {c === "done" ? <Ic name="check" size={16} width={2} /> : c === "fail" ? <Ic name="x" size={14} width={2} /> : c === "now" ? <span className="spin" /> : null}
      </span>
    );
  };
  const r = run.receipt;
  const out = r ? outcomeLine(r) : null;
  const phase: ActionPhase = run.step === "preparing" || run.step === "signed" ? "seal" : run.step === "committed" ? "wait" : st >= 2 ? "turn" : st === 1 ? "wait" : "seal";
  return (
    <>
      <SheetHead title={st === 3 && !failed && !out ? actionDoneTitle(run.action, name) : actionDoing(run.action, name)} />
      {!failed && !out?.bad && <ActionPicture phase={phase} readyAt={run.readyAt} committedAt={run.committedAt} waitSecs={wait} />}
      <ol className="prog">
        <li className={cls(0)}>
          {mark(0)}
          <span>Signed with a one time key</span>
        </li>
        <li className={cls(1)}>
          {mark(1)}
          <span>
            {run.stalled ? "Still sending. The network is slow." : `Waiting ${wait} seconds`}
            {st === 1 && run.readyAt !== undefined && !run.stalled && (
              <span className="cdn num">
                <SecsLeft readyAt={run.readyAt} />
              </span>
            )}
          </span>
        </li>
        <li className={cls(2)}>
          {mark(2)}
          <span>Done. Your key has changed.</span>
        </li>
      </ol>
      {out && <p className={`prog-res ${out.bad ? "bad" : ""}`}>{out.text}</p>}
      {st === 3 && !out && <p className="prog-res">{actionDone(run.action, name)}</p>}
      {failed && <p className="prog-res bad">{run.error}</p>}
      <Details
        rows={[
          ["Signed with", run.index !== null ? keyNo(run.index) : "Your current key"],
          ["Commit", r?.commitTx ? <TxLink hash={r.commitTx} /> : run.c ? "Sent" : "Pending"],
          ["Reveal", r?.revealTx ? <TxLink hash={r.revealTx} /> : "After the wait"],
          ["Fee", "Paid from fee credit"],
        ]}
      />
      <Foot>
        {busy ? (
          <button className="btn btn-q" onClick={closeFlow}>
            Close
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
      </Foot>
    </>
  );
}

function Receive() {
  const { config } = useApp();
  const wallet = config.ensName ?? "Your wallet";
  return (
    <>
      <SheetHead title="Receive" sub="Send HBAR or USDC on Hedera testnet to this address." />
      <div className="fw" style={{ gridTemplateColumns: "minmax(0,1fr)" }}>
        <div>
          <span className="fw-l">{wallet}</span>
          <div className="fw-addr">{config.account}</div>
          <div className="fw-act">
            <CopyBtn text={config.account} label="Copy address" />
          </div>
        </div>
      </div>
      <Foot>
        <CloseBtn label="Done" />
      </Foot>
    </>
  );
}

/** The fee credit address and a live funding status. Used in onboarding and the Add fee credit sheet. */
/** Fee wallet address, deposit status and faucet link. `wei` comes from a fee balance poll. */
export function FeePanel({ address, wei: feePayerWei, ask }: { address: Address | null; wei: bigint | null; ask: string }) {
  const feePayer = address ? { address } : null;
  const [start, setStart] = useState<bigint | null>(null);
  useEffect(() => {
    if (start === null && feePayerWei !== null) setStart(feePayerWei);
  }, [feePayerWei, start]);
  if (!feePayer) return <div className="fw">Making your fee credit account…</div>;
  const got = start !== null && feePayerWei !== null && feePayerWei > start ? feePayerWei - start : null;
  return (
    <>
      <div className="fw" style={{ gridTemplateColumns: "minmax(0,1fr)" }}>
        <div>
          <span className="fw-l">Fee credit address on Hedera testnet</span>
          <div className="fw-addr">{feePayer.address}</div>
          <div className="fw-act">
            <CopyBtn text={feePayer.address} label="Copy address" />
          </div>
        </div>
      </div>
      <div className={`fw-st ${got ? "got" : ""}`} role="status" aria-live="polite">
        {got && feePayerWei !== null ? (
          <>
            <span>
              <Ic name="check" size={18} width={2} />
            </span>
            <div>
              <b>Received {fmtHbar(got)}</b>
              <span className="hint">
                Balance {fmtHbar(feePayerWei)}, about {actionsLeft(feePayerWei)} actions.
              </span>
            </div>
          </>
        ) : (
          <>
            <span className="fw-dot" />
            <div>
              <b>Waiting for funds</b>
              <span className="hint">qsafewallet checks every few seconds.</span>
            </div>
            <div className="fw-go">
              <a className="link" href={FAUCET_URL} target="_blank" rel="noopener noreferrer">
                Open faucet
              </a>
            </div>
          </>
        )}
      </div>
      <p className="hint" style={{ margin: "var(--space-3) 0 0" }}>
        {ask}
      </p>
    </>
  );
}

function TopUp() {
  const { feePayerWei } = useData();
  const { feePayer } = useKeys();
  return (
    <>
      <SheetHead title="Add fee credit" sub={feePayerWei !== null ? `Balance ${fmtHbar(feePayerWei)}, about ${actionsLeft(feePayerWei)} actions.` : undefined} />
      {feePayerWei !== null && feePayerWei < FEE_LOW_WEI && (
        <div className="note note-warn" style={{ marginBottom: "var(--space-4)" }}>
          Fee credit is low. When it runs out, you cannot send or approve.
        </div>
      )}
      <FeePanel address={feePayer?.address ?? null} wei={feePayerWei} ask="Send 100 HBAR. It covers about 30 actions." />
      <Foot>
        <CloseBtn label="Done" />
      </Foot>
    </>
  );
}

function CommitLink({ revealTx }: { revealTx: Hex }) {
  const { config } = useApp();
  const [state, setState] = useState<{ tx: Hex | null } | null>(null);
  useEffect(() => {
    let stale = false;
    findCommitTx(config.mirrorUrl, config.account, revealTx).then(
      (tx) => !stale && setState({ tx }),
      () => !stale && setState({ tx: null }),
    );
    return () => {
      stale = true;
    };
  }, [config.mirrorUrl, config.account, revealTx]);
  if (!state) return <>Looking up</>;
  return state.tx ? <TxLink hash={state.tx} /> : <>Not found</>;
}

function ItemDetails({ l }: { l: Line }) {
  const [open, setOpen] = useState(false);
  const h = l.item;
  return (
    <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Details</summary>
      <dl className="kv tech">
        <dt>Signed with</dt>
        <dd>{keyNo(h.index)}, used once</dd>
        <dt>Next key</dt>
        <dd>{shortAddr(h.nextKey)}</dd>
        <dt>Signer id</dt>
        <dd>{h.signerId}</dd>
        <dt>Commit</dt>
        <dd>{open ? <CommitLink revealTx={h.tx} /> : "…"}</dd>
        <dt>Reveal</dt>
        <dd>
          <TxLink hash={h.tx} />
        </dd>
        {h.reason && (
          <>
            <dt>Reason</dt>
            <dd>{h.reason}</dd>
          </>
        )}
        {h.pendingId !== undefined && (
          <>
            <dt>Request</dt>
            <dd>#{h.pendingId.toString()}</dd>
          </>
        )}
        <dt>Network</dt>
        <dd>Hedera testnet</dd>
      </dl>
    </details>
  );
}

function Item({ id }: { id: string }) {
  const { list } = useLines();
  const name = useNames();
  const l = list?.find((x) => x.id === id);
  if (!l)
    return (
      <>
        <SheetHead title="Not found" sub="This entry is no longer in the history." />
        <Foot>
          <CloseBtn label="Close" />
        </Foot>
      </>
    );
  const who = l.item.signerId === 0 ? "You" : `${name(l.item.signerId)}, agent`;
  const res = l.result === "Done" ? "Done" : l.why ? `${l.result}. ${l.why}` : l.result;
  return (
    <>
      <SheetHead title={l.head} />
      <KV
        rows={[
          ["When", when(l.time)],
          ["Who", who],
          ["Result", res],
        ]}
      />
      <ItemDetails l={l} />
      <Foot>
        <CloseBtn label="Close" />
      </Foot>
    </>
  );
}

function QuantumSafeSheet() {
  return (
    <>
      <SheetHead title="How your wallet stays quantum safe" />
      <ExposureTimeline />
      <NowLater />
      <Foot>
        <CloseBtn label="Close" />
      </Foot>
    </>
  );
}
