import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Address, PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CREATE_MIN_WEI } from "../lib/config";
import { adopt, DeviceError, markBackedUp, readDeploy, readPending, storePending, type PendingKeys } from "../lib/device";
import { CreateError, createWallet, type CreateStage } from "../lib/create";
import { checkWords, keysFromWords, newWords, RecoveryError, walletFromKeys, walletFromWords, WORD_COUNT } from "../lib/recovery";
import { WordBoxes } from "../components/WordBoxes";

const ALL_SLOTS = Array.from({ length: WORD_COUNT }, (_, i) => i);
import { errText, shortAddr } from "../lib/format";
import { useFeeBalance } from "../state/data";
import { CopyBtn, KV } from "../components/ui";
import { Logo } from "../components/Icons";
import { FeePanel } from "../components/TxFlow";
import { KeyRing } from "../components/infographics/KeyRing";

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="onb">
      <div className="onb-top">
        <span className="brand">
          <Logo />
          qsafewallet
        </span>
      </div>
      <div className="onb-c">{children}</div>
    </div>
  );
}

/** Plain words for an error. Typed errors carry their own; anything else is a network problem. */
function plain(e: unknown): string {
  if (e instanceof CreateError || e instanceof RecoveryError || e instanceof DeviceError) return e.message;
  return `qsafewallet could not reach the network. Check your connection and try again. (${errText(e)})`;
}

/** Ask the browser to keep this site's storage under pressure. The answer does not change the flow. */
function persist(): void {
  void globalThis.navigator?.storage?.persist?.().catch(() => false);
}

const MIN_PASSPHRASE = 8;

type Mode =
  | { m: "loading" }
  | { m: "welcome"; pending: PendingKeys | null; deploying: boolean }
  | { m: "passphrase" }
  | { m: "words"; pass: string; words: string[] }
  | { m: "fund"; keys: PendingKeys }
  | { m: "creating"; keys: PendingKeys }
  | { m: "import" };

async function welcome(): Promise<Mode> {
  const pending = await readPending();
  return { m: "welcome", pending, deploying: pending !== null && (await readDeploy()) !== null };
}

/** A device without a wallet: create one, or import one from its 24 words and passphrase. */
export function Setup({ hedera, onDone }: { hedera: PublicClient; onDone(): void }) {
  const [mode, setMode] = useState<Mode>({ m: "loading" });
  const [error, setError] = useState<string | null>(null);

  const home = useCallback(() => {
    setError(null);
    welcome().then(
      (w) => setMode(w.m === "welcome" && w.pending ? { m: w.deploying ? "creating" : "fund", keys: w.pending } : w),
      (e) => {
        setError(plain(e));
        setMode({ m: "welcome", pending: null, deploying: false });
      },
    );
  }, []);

  // A create that was started earlier, even before a reload, continues where it stopped.
  useEffect(home, [home]);

  const back = () => {
    setError(null);
    welcome().then(setMode, (e) => setError(plain(e)));
  };

  switch (mode.m) {
    case "loading":
      return <Frame>{null}</Frame>;
    case "passphrase":
      return <Passphrase onBack={back} onNext={(pass) => setMode({ m: "words", pass, words: newWords() })} />;
    case "words":
      return <Words pass={mode.pass} words={mode.words} onBack={() => setMode({ m: "passphrase" })} onNext={(keys) => setMode({ m: "fund", keys })} />;
    case "fund":
      return <Fund hedera={hedera} keys={mode.keys} onBack={back} onNext={() => setMode({ m: "creating", keys: mode.keys })} />;
    case "creating":
      return <Creating hedera={hedera} keys={mode.keys} onFund={() => setMode({ m: "fund", keys: mode.keys })} onDone={onDone} />;
    case "import":
      return <Import hedera={hedera} onBack={back} onDone={onDone} />;
  }
  const pending = mode.pending;
  return (
    <Frame>
      <h1>Go quantum safe now</h1>
      <p className="lead">qsafewallet keeps your funds safe from quantum computers. Agents trade for you inside limits you set.</p>
      <KeyRing />
      <div className="choice">
        {pending ? (
          <button className="btn btn-p" onClick={() => setMode({ m: "fund", keys: pending })}>
            Continue creating your wallet
          </button>
        ) : (
          <button className="btn btn-p" onClick={() => setMode({ m: "passphrase" })}>
            Create a wallet
          </button>
        )}
      </div>
      {error && (
        <p className="err" role="alert" style={{ marginTop: "var(--space-3)" }}>
          {error}
        </p>
      )}
      <p className="hint" style={{ marginTop: "var(--space-5)" }}>
        <button className="link" style={{ fontSize: 14 }} onClick={() => setMode({ m: "import" })}>
          I already have a wallet
        </button>
      </p>
      <p className="hint">Testnet build. Do not keep real funds here.</p>
    </Frame>
  );
}

function ShowToggle({ shown, onToggle }: { shown: boolean; onToggle(): void }) {
  return (
    <button type="button" className="link" style={{ fontSize: 14, justifySelf: "start" }} aria-pressed={shown} onClick={onToggle}>
      {shown ? "Hide passphrase" : "Show passphrase"}
    </button>
  );
}

function Passphrase({ onBack, onNext }: { onBack(): void; onNext(pass: string): void }) {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pass.length < MIN_PASSPHRASE) return setError(`Use at least ${MIN_PASSPHRASE} characters.`);
    if (pass !== again) return setError("The two passphrases are not the same.");
    onNext(pass);
  };
  return (
    <Frame>
      <form onSubmit={submit} noValidate>
        <div className="step-n">Step 1 of 4</div>
        <h1>Choose a passphrase</h1>
        <p className="lead">Your 24 words and this passphrase together restore your wallet. Nobody can reset the passphrase, not even qsafewallet.</p>
        <div className="field">
          <label htmlFor="pp1">Passphrase</label>
          <input className="inp" id="pp1" type={shown ? "text" : "password"} autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} aria-invalid={!!error} />
        </div>
        <div className="field">
          <label htmlFor="pp2">Passphrase again</label>
          <input className="inp" id="pp2" type={shown ? "text" : "password"} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} aria-invalid={!!error} />
          <span className="err" role="alert">
            {error}
          </span>
          <ShowToggle shown={shown} onToggle={() => setShown((s) => !s)} />
        </div>
        <div className="onb-f">
          <button type="button" className="btn btn-q" onClick={onBack}>
            Back
          </button>
          <button className="btn btn-p" disabled={!pass || !again}>
            Continue
          </button>
        </div>
      </form>
    </Frame>
  );
}

function Words({ pass, words, onBack, onNext }: { pass: string; words: string[]; onBack(): void; onNext(keys: PendingKeys): void }) {
  const [ok, setOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = async () => {
    setError(null);
    setBusy(true);
    try {
      // Give the button a frame to show "Saving" before the key stretching runs.
      await new Promise((r) => setTimeout(r, 0));
      const keys = keysFromWords(words.join(" "), pass);
      await storePending(keys);
      onNext(keys);
    } catch (err) {
      setError(plain(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Frame>
      <div className="step-n">Step 2 of 4</div>
      <h1>Write down your 24 words</h1>
      <p className="lead">Write them on paper, in this order, and keep them with your passphrase. qsafewallet does not keep them, so it cannot show them again later.</p>
      <ol className="words">
        {words.map((w, i) => (
          <li key={i}>
            <span className="words-n">{i + 1}</span>
            <span className="mono">{w}</span>
          </li>
        ))}
      </ol>
      <div className="key" style={{ marginTop: "var(--space-4)" }}>
        <CopyBtn text={words.join(" ")} label="Copy words" failText="Copy is blocked here. Write the words down from the screen." />
        <span className="hint">Nothing is sent anywhere.</span>
      </div>
      <label className="chk">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />I wrote down my 24 words and my passphrase
      </label>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <div className="onb-f">
        <button className="btn btn-q" onClick={onBack}>
          Back
        </button>
        <button className="btn btn-p" disabled={!ok || busy} onClick={next}>
          {busy ? "Saving" : "Continue"}
        </button>
      </div>
    </Frame>
  );
}

function Fund({ hedera, keys, onBack, onNext }: { hedera: PublicClient; keys: PendingKeys; onBack(): void; onNext(): void }) {
  const address = useMemo(() => privateKeyToAccount(keys.feeKey).address, [keys.feeKey]);
  const { wei, error } = useFeeBalance(hedera, address, CREATE_MIN_WEI);
  const enough = wei !== null && wei >= CREATE_MIN_WEI;
  return (
    <Frame>
      <div className="step-n">Step 3 of 4</div>
      <h1>Add fee credit</h1>
      <p className="lead">Your wallet needs a little HBAR to pay network fees. It pays for creating your wallet and for each action, and it cannot move your funds.</p>
      <FeePanel address={address} wei={wei} ask="Add at least 12 HBAR. It covers creating your wallet and your first actions." />
      {error && (
        <p className="err" role="alert" style={{ marginTop: "var(--space-3)" }}>
          qsafewallet cannot check the balance right now. It keeps trying.
        </p>
      )}
      <div className="onb-f">
        <button className="btn btn-q" onClick={onBack}>
          Back
        </button>
        <button className="btn btn-p" disabled={!enough} onClick={onNext}>
          Continue
        </button>
      </div>
    </Frame>
  );
}

const STAGE: Record<CreateStage, string> = {
  sending: "Sending your new wallet to the network.",
  confirming: "Waiting for the network to confirm it. This takes a few seconds.",
  checking: "Checking the network for your wallet.",
};

/** One create at a time in this page, also across the double mount of development mode. */
let inFlight: Promise<Address> | null = null;

function Creating({ hedera, keys, onFund, onDone }: { hedera: PublicClient; keys: PendingKeys; onFund(): void; onDone(): void }) {
  const [stage, setStage] = useState<CreateStage>("checking");
  const [error, setError] = useState<{ text: string; funds: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const live = useRef(true);

  const run = useCallback(() => {
    if (!inFlight)
      inFlight = createWallet(hedera, keys, (s) => live.current && setStage(s)).finally(() => {
        inFlight = null;
      });
    return inFlight;
  }, [hedera, keys]);

  useEffect(() => {
    live.current = true;
    let stale = false;
    setError(null);
    run().then(
      () => {
        if (stale) return;
        persist();
        onDone();
      },
      (e) => !stale && setError({ text: plain(e), funds: e instanceof CreateError && e.code === "funds" }),
    );
    return () => {
      stale = true;
      live.current = false;
    };
  }, [run, attempt, onDone]);

  return (
    <Frame>
      <div className="step-n">Step 4 of 4</div>
      <h1>Creating your wallet</h1>
      <p className="lead">qsafewallet is making a wallet that only your keys can sign for. You can close this page; it picks up where it stopped.</p>
      <KeyRing />
      {error ? (
        <>
          <div className="note note-err" role="alert">
            {error.text}
          </div>
          <div className="onb-f">
            {error.funds && (
              <button className="btn btn-q" onClick={onFund}>
                Add fee credit
              </button>
            )}
            <button className="btn btn-p" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </button>
          </div>
        </>
      ) : (
        <p className="hint" role="status" aria-live="polite">
          {STAGE[stage]}
        </p>
      )}
    </Frame>
  );
}

function Import({ hedera, onBack, onDone }: { hedera: PublicClient; onBack(): void; onDone(): void }) {
  const [words, setWords] = useState<string[]>(() => Array(WORD_COUNT).fill(""));
  const [round, setRound] = useState(0);
  const [pass, setPass] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adv, setAdv] = useState({ address: "", seed: "", fee: "" });
  const [advError, setAdvError] = useState<string | null>(null);

  const finish = async (account: Address, keys: PendingKeys) => {
    await adopt(account, keys, true);
    persist();
    onDone();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const phrase = checkWords(words);
      await new Promise((r) => setTimeout(r, 0));
      const keys = keysFromWords(phrase, pass);
      await finish(await walletFromWords(hedera, keys), keys);
    } catch (err) {
      setError(plain(err));
    } finally {
      setBusy(false);
    }
  };

  const submitKeys = async (e: FormEvent) => {
    e.preventDefault();
    setAdvError(null);
    setBusy(true);
    try {
      const { account, keys } = await walletFromKeys(hedera, adv.address, adv.seed, adv.fee);
      await finish(account, keys);
    } catch (err) {
      setAdvError(plain(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame>
      <form onSubmit={submit} noValidate>
        <h1>Import a wallet</h1>
        <p className="lead">Enter your 24 words and your passphrase. qsafewallet finds your wallet on the network and checks that it answers to them.</p>
        <div className="field">
          <div className="wbox-h">
            <span id="iwl">Your 24 words</span>
            <button
              type="button"
              className="link"
              style={{ fontSize: 14, minHeight: 0 }}
              onClick={() => {
                setWords(Array(WORD_COUNT).fill(""));
                setRound((r) => r + 1);
                setError(null);
              }}
            >
              Clear
            </button>
          </div>
          <WordBoxes key={round} slots={ALL_SLOTS} values={words} onChange={setWords} checksum onLast={() => document.getElementById("ip")?.focus()} />
          <span className="hint">Pasting all 24 words into the first box fills every box.</span>
        </div>
        <div className="field">
          <label htmlFor="ip">Passphrase</label>
          <input className="inp" id="ip" type={shown ? "text" : "password"} autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} aria-invalid={!!error} />
          <span className="err" role="alert">
            {error}
          </span>
          <ShowToggle shown={shown} onToggle={() => setShown((s) => !s)} />
        </div>
        <div className="onb-f">
          <button type="button" className="btn btn-q" onClick={onBack}>
            Back
          </button>
          <button className="btn btn-p" disabled={busy || words.some((w) => !w) || !pass}>
            {busy ? "Checking" : "Import wallet"}
          </button>
        </div>
      </form>
      <details className="adv">
        <summary>Advanced: import from a file</summary>
        <form onSubmit={submitKeys} noValidate>
          <p className="hint">For a wallet made from the command line, which has no words. Copy the values from its files.</p>
          <div className="field">
            <label htmlFor="aa">Wallet address</label>
            <input className="inp mono" id="aa" autoComplete="off" spellCheck={false} value={adv.address} onChange={(e) => setAdv({ ...adv, address: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="as">Seed</label>
            <input className="inp mono" id="as" type="password" autoComplete="off" value={adv.seed} onChange={(e) => setAdv({ ...adv, seed: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="af">Fee key</label>
            <input className="inp mono" id="af" type="password" autoComplete="off" value={adv.fee} onChange={(e) => setAdv({ ...adv, fee: e.target.value })} aria-invalid={!!advError} />
            <span className="err" role="alert">
              {advError}
            </span>
          </div>
          <div className="onb-f">
            <button className="btn btn-q" disabled={busy || !adv.address.trim() || !adv.seed.trim() || !adv.fee.trim()}>
              Import with keys
            </button>
          </div>
        </form>
      </details>
    </Frame>
  );
}

/** The wallet exists on chain and on this device. */
export function Ready({ account, onDone }: { account: Address; onDone(): void }) {
  const [error, setError] = useState<string | null>(null);
  const open = () => {
    try {
      markBackedUp(account);
      onDone();
    } catch (e) {
      setError(plain(e));
    }
  };
  return (
    <Frame>
      <h1>Your wallet is ready</h1>
      <p className="lead">It is yours alone. Your 24 words and your passphrase open it on any device.</p>
      <div className="panel">
        <KV
          rows={[
            [
              "Wallet",
              <span key="w" className="key" style={{ marginTop: 0 }}>
                <span className="mono">{shortAddr(account)}</span>
                <CopyBtn text={account} />
              </span>,
            ],
            ["Network", "Hedera testnet"],
          ]}
        />
      </div>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <div className="onb-f">
        <button className="btn btn-p" onClick={open}>
          Open wallet
        </button>
      </div>
    </Frame>
  );
}
