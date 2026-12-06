import { useState, type FormEvent } from "react";
import { formatUnits } from "viem";
import { hederaTestnet as net } from "@rkw/core";
import { useApp } from "../state/app";
import { useData } from "../state/data";
import { useKeys } from "../state/keys";
import { useActions } from "../state/actions";
import { hashscan } from "../lib/config";
import { keyNo, signerName } from "../lib/describe";
import { errText, shortAddr } from "../lib/format";
import { CopyBtn, ExtLink, Note } from "../components/ui";
import { Ic } from "../components/Icons";

export function TestnetNotice() {
  return (
    <div className="note note-warn" style={{ marginBottom: 16 }}>
      <Ic name="alert" size={16} />
      <span>
        This is a demonstration build for Hedera testnet. The owner seed and the fee payer key are kept unencrypted in this browser's storage.
        Do not use it with real funds.
      </span>
    </div>
  );
}

export function SeedImport() {
  const { config } = useApp();
  const { account } = useData();
  const keys = useKeys();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (keys.seedPresent)
    return (
      <div className="keyrow">
        <span className="keyrow-ok">
          <Ic name="check" size={16} /> Imported. It matches {account ? `owner ${keyNo(account.owner.index)} on chain` : "the owner key"}.
        </span>
        <button
          className="btn btn-d btn-sm"
          onClick={async () => {
            if (!window.confirm("Remove the owner seed from this browser? Without it, this browser cannot sign. Keep a copy elsewhere first.")) return;
            try {
              await keys.forgetSeed();
            } catch (e) {
              setError(errText(e));
            }
          }}
        >
          Remove
        </button>
        {error && <span className="err">{error}</span>}
      </div>
    );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!account) return setError("The account is not read yet. Wait for the chain, then try again.");
    setBusy(true);
    try {
      await keys.importSeed(value, account.owner);
      setValue("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <div className="field">
        <label htmlFor="seed">Owner seed</label>
        <input
          className="inp"
          id="seed"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="64 hex characters"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={!!error}
        />
        {error ? (
          <span className="err">{error}</span>
        ) : (
          <span className="hint">
            The 32 byte seed the deploy command created for {shortAddr(config.account)}. It is checked against the owner's key on chain before it is
            kept. A seed lives in one place at a time: delete the CLI's copy once this works.
          </span>
        )}
      </div>
      <button className="btn btn-p btn-sm" disabled={busy || !value.trim()}>
        Import seed
      </button>
    </form>
  );
}

export function FeePayerImport() {
  const keys = useKeys();
  const { feePayerWei } = useData();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (keys.feePayer)
    return (
      <div className="keyrow">
        <span className="keyrow-ok">
          <Ic name="check" size={16} />
          <span className="num">{shortAddr(keys.feePayer.address)}</span>
          {feePayerWei !== null && <span className="mut">{Number(formatUnits(feePayerWei, 18)).toFixed(2)} HBAR</span>}
          <CopyBtn text={keys.feePayer.address} label="Copy fee payer address" />
          <ExtLink href={hashscan.account(keys.feePayer.address)} />
        </span>
        <button
          className="btn btn-s btn-sm"
          onClick={async () => {
            if (!window.confirm("Remove the fee payer key from this browser?")) return;
            await keys.forgetFeePayer();
          }}
        >
          Remove
        </button>
      </div>
    );

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          await keys.importFeePayer(value);
          setValue("");
        } catch (err) {
          setError(errText(err));
        }
      }}
    >
      <div className="field">
        <label htmlFor="fee">Fee payer key</label>
        <input
          className="inp"
          id="fee"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="0x… ECDSA private key"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={!!error}
        />
        {error ? (
          <span className="err">{error}</span>
        ) : (
          <span className="hint">A funded ECDSA account on Hedera testnet. It pays for every commit and reveal and has no authority over the wallet.</span>
        )}
      </div>
      <button className="btn btn-p btn-sm" disabled={!value.trim()}>
        Import key
      </button>
    </form>
  );
}

export function Settings() {
  const { config } = useApp();
  const { account, errors } = useData();
  const keys = useKeys();
  const { banners, clearBanner } = useActions();
  return (
    <>
      <div className="ph">
        <div>
          <h2>Settings</h2>
        </div>
      </div>
      <TestnetNotice />
      <div className="card">
        <div className="set">
          <div>
            <h3>Account</h3>
            <p>The smart account that holds the funds.</p>
          </div>
          <dl className="kv" style={{ padding: 0 }}>
            <dt>ENS name</dt>
            <dd>{config.ensName ?? "Not set"}</dd>
            <dt>Address</dt>
            <dd className="num">
              {config.account} <CopyBtn text={config.account} label="Copy account address" />
            </dd>
            <dt>Network</dt>
            <dd>Hedera testnet, chain 296</dd>
            <dt>Commit wait</dt>
            <dd>{account ? `${account.wait.toString()} seconds` : "…"}</dd>
            <dt>Keys retired</dt>
            <dd className="num">{account ? account.retired.toLocaleString("en-US") : "…"}</dd>
          </dl>
        </div>
        <div className="set">
          <div>
            <h3>Owner seed</h3>
            <p>Derives every owner key. Signing happens in this browser.</p>
          </div>
          <SeedImport />
        </div>
        <div className="set">
          <div>
            <h3>Fee payer</h3>
            <p>Sends the commit and reveal transactions.</p>
          </div>
          <FeePayerImport />
        </div>
        <div className="set">
          <div>
            <h3>Signing</h3>
            <p>How every action reaches the chain.</p>
          </div>
          <dl className="kv" style={{ padding: 0 }}>
            <dt>Signer</dt>
            <dd>{signerName(0, config.ensName)}</dd>
            <dt>Owner key</dt>
            <dd>{account ? `${keyNo(account.owner.index)}, ${shortAddr(account.owner.key)}` : "…"}</dd>
            <dt>Outstanding action</dt>
            <dd>{keys.outstanding ? "Recorded, being finished" : "None"}</dd>
            <dt>Alarms</dt>
            <dd>
              {banners.length === 0
                ? "None"
                : banners.map((b) => (
                    <span key={b.kind} style={{ display: "inline-flex", alignItems: "center", gap: 8, marginRight: 12 }}>
                      {b.kind}
                      <button className="btn btn-s btn-sm" onClick={() => clearBanner(b.kind)}>
                        Clear
                      </button>
                    </span>
                  ))}
            </dd>
          </dl>
        </div>
        <div className="set">
          <div>
            <h3>Exchange and audit</h3>
            <p>Fixed at deployment.</p>
          </div>
          <dl className="kv" style={{ padding: 0 }}>
            <dt>Exchange</dt>
            <dd>
              SaucerSwap V1 router, <span className="num">{shortAddr(net.router)}</span>
            </dd>
            <dt>Audit topic</dt>
            <dd>
              {config.auditTopicId ? (
                <>
                  {config.auditTopicId} <CopyBtn text={config.auditTopicId} label="Copy audit topic ID" />
                  <ExtLink href={hashscan.topic(config.auditTopicId)} />
                </>
              ) : (
                "Not set (VITE_AUDIT_TOPIC_ID)"
              )}
            </dd>
            <dt>Chain reads</dt>
            <dd>Every 5 seconds, events from the mirror node</dd>
          </dl>
        </div>
        <div className="set">
          <div>
            <h3>Endpoints</h3>
            <p>From the build's environment.</p>
          </div>
          <dl className="kv" style={{ padding: 0 }}>
            <dt>JSON-RPC relay</dt>
            <dd className="num">
              {config.rpcUrl}
              {config.defaulted.includes("VITE_RPC_URL") && <span className="mut"> (default)</span>}
            </dd>
            <dt>Mirror node</dt>
            <dd className="num">
              {config.mirrorUrl}
              {config.defaulted.includes("VITE_MIRROR_URL") && <span className="mut"> (default)</span>}
            </dd>
            <dt>Sepolia RPC</dt>
            <dd className="num">{config.sepoliaRpcUrl ?? "Not set, names do not resolve"}</dd>
          </dl>
        </div>
      </div>
      {(errors.account || errors.history || errors.price || errors.audit) && (
        <div style={{ marginTop: 16, display: "grid", gap: 8 }}>
          {errors.account && <Note tone="err">Account read: {errors.account}</Note>}
          {errors.history && <Note tone="err">History read: {errors.history}</Note>}
          {errors.price && <Note tone="warn">Price read: {errors.price}</Note>}
          {errors.audit && <Note tone="warn">Audit topic read: {errors.audit}</Note>}
        </div>
      )}
    </>
  );
}

/** First run: shown until both keys are imported, or the visitor chooses to look around read only. */
export function Setup({ onSkip }: { onSkip(): void }) {
  const keys = useKeys();
  const { config } = useApp();
  return (
    <div className="setup">
      <div className="ph">
        <div>
          <h2>Set up this browser</h2>
          <p>
            Import the owner seed of {config.ensName ?? shortAddr(config.account)} and a fee payer key to sign actions here. Balances, agents and
            history are visible without them.
          </p>
        </div>
      </div>
      <TestnetNotice />
      <div className="card">
        <div className="set">
          <div>
            <h3>
              <span className={`setup-n ${keys.seedPresent ? "done" : ""}`}>{keys.seedPresent ? <Ic name="check" size={14} /> : 1}</span> Owner seed
            </h3>
            <p>Checked against the owner's current key on chain.</p>
          </div>
          <SeedImport />
        </div>
        <div className="set">
          <div>
            <h3>
              <span className={`setup-n ${keys.feePayer ? "done" : ""}`}>{keys.feePayer ? <Ic name="check" size={14} /> : 2}</span> Fee payer
            </h3>
            <p>Pays gas. Holds no authority over the wallet.</p>
          </div>
          <FeePayerImport />
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
        <button className="btn btn-s" onClick={onSkip}>
          View read only
        </button>
      </div>
    </div>
  );
}
