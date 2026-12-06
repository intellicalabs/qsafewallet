import { useState, type FormEvent } from "react";
import { useApp } from "../state/app";
import { useData } from "../state/data";
import { useKeys } from "../state/keys";
import { errText } from "../lib/format";
import { KV } from "../components/ui";
import { Logo } from "../components/Icons";
import { FeePanel } from "../components/TxFlow";
import { fmtHbar } from "../components/Shell";

function plainSeedError(e: unknown): string {
  const t = errText(e);
  if (/32 bytes|hex/i.test(t)) return "A seed is 64 characters: the digits 0 to 9 and the letters a to f.";
  if (/does not control/i.test(t)) return "This seed does not belong to this wallet. Check that you copied the right one.";
  if (/outstanding/i.test(t)) return "An action is still finishing. Try again in a few seconds.";
  return t;
}

/** First run: welcome, owner seed, fund the fee wallet, ready. */
export function Onboarding({ onDone, onSkip }: { onDone(): void; onSkip(): void }) {
  const { config } = useApp();
  const { account, feePayerWei } = useData();
  const keys = useKeys();
  const [step, setStep] = useState(() => (keys.seedPresent ? 2 : 0));
  const [seed, setSeed] = useState("");
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const funded = feePayerWei !== null && feePayerWei > 0n;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!backup) return setError("Keep a backup first, then tick the box.");
    if (!account) return setError("Still connecting to the network. Try again in a moment.");
    setBusy(true);
    try {
      await keys.importSeed(seed, account.owner);
      setSeed("");
      setStep(2);
    } catch (err) {
      setError(plainSeedError(err));
    } finally {
      setBusy(false);
    }
  };

  const n = step === 1 || step === 2 ? <div className="step-n">Step {step} of 2</div> : null;
  let body;
  if (step === 0)
    body = (
      <>
        <h1>Go quantum safe now</h1>
        <p className="lead">
          qsafewallet signs every action with a key that is used once, so your funds stay safe from quantum computers while Hedera upgrades at its own
          pace. Agents trade for you inside limits you set.
        </p>
        <div className="choice">
          <button className="btn btn-p" onClick={() => setStep(1)}>
            Set up this device
          </button>
        </div>
        <p className="hint" style={{ marginTop: "var(--space-5)" }}>
          Testnet build. Do not use a seed that holds real funds.{" "}
          <button className="link" style={{ fontSize: 14 }} onClick={onSkip}>
            Look around first
          </button>
        </p>
      </>
    );
  else if (step === 1)
    body = (
      <form onSubmit={submit} noValidate>
        {n}
        <h1>Enter your owner seed</h1>
        <p className="lead">The seed you were given when this wallet was made. It stays on this device and signs every action you take.</p>
        <div className="field">
          <label htmlFor="oSeed">Owner seed</label>
          <input
            className="inp mono"
            id="oSeed"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            aria-invalid={!!error}
          />
          <span className="err">{error}</span>
        </div>
        <label className="chk">
          <input type="checkbox" checked={backup} onChange={(e) => setBackup(e.target.checked)} />I keep a backup of this seed elsewhere
        </label>
        <p className="hint" style={{ margin: 0 }}>
          This browser keeps the seed. Clearing its data for this site removes it.
        </p>
        <div className="onb-f">
          <button type="button" className="btn btn-q" onClick={() => setStep(0)}>
            Back
          </button>
          <button className="btn btn-p" disabled={busy || !backup || !seed.trim()}>
            Continue
          </button>
        </div>
      </form>
    );
  else if (step === 2)
    body = (
      <>
        {n}
        <h1>Fund your fee wallet</h1>
        <p className="lead">qsafewallet made a fee wallet on this device. It pays the network fees for your actions and cannot move your funds.</p>
        <FeePanel />
        <div className="onb-f">
          {!keys.seedPresent && (
            <button className="btn btn-q" onClick={() => setStep(1)}>
              Back
            </button>
          )}
          <button className="btn btn-p" disabled={!funded} onClick={() => setStep(3)}>
            Continue
          </button>
        </div>
      </>
    );
  else
    body = (
      <>
        <h1>You are quantum safe</h1>
        <p className="lead">Your first key is ready. After each action it is retired and a new one takes over, so a key is never used twice.</p>
        <div className="panel">
          <KV
            rows={[
              ["Wallet", config.ensName ?? "Your wallet"],
              ["Fee wallet", feePayerWei !== null ? fmtHbar(feePayerWei) : "…"],
              ["Network", "Hedera testnet"],
            ]}
          />
        </div>
        <div className="onb-f">
          <button className="btn btn-p" onClick={onDone}>
            Open wallet
          </button>
        </div>
      </>
    );

  return (
    <div className="onb">
      <div className="onb-top">
        <span className="brand">
          <Logo />
          qsafewallet
        </span>
      </div>
      <div className="onb-c">{body}</div>
    </div>
  );
}
