import { useState } from "react";
import type { Address } from "viem";
import { useApp } from "../state/app";
import { forgetIgnored } from "../state/ignored";
import { DeviceError, removeWallet } from "../lib/device";
import { useData } from "../state/data";
import { useKeys } from "../state/keys";
import { useActions } from "../state/actions";
import { useSync } from "../state/lines";
import { FEE_LOW_WEI } from "../lib/config";
import { errText, shortAddr } from "../lib/format";
import { CopyBtn, KV, Sk } from "../components/ui";
import { actionsLeft, fmtHbar } from "../components/Shell";

export function Settings({ onRemoved }: { onRemoved(): void }) {
  const { config } = useApp();
  const { feePayerWei } = useData();
  const keys = useKeys();
  const { openFlow, busy } = useActions();
  const sync = useSync();
  const low = feePayerWei !== null && feePayerWei < FEE_LOW_WEI;
  return (
    <>
      <div className="ph">
        <h1>Settings</h1>
      </div>
      <section className="set">
        <div>
          <h3>Fee credit</h3>
          <p>This address comes with your wallet. It pays a small fee for each action and cannot move your funds.</p>
        </div>
        <div>
          <div className={`fee-bal num ${low ? "low" : ""}`}>{feePayerWei === null ? <Sk /> : fmtHbar(feePayerWei)}</div>
          <p className="hint" style={{ margin: "6px 0 var(--space-4)" }}>
            {feePayerWei !== null ? `Enough for about ${actionsLeft(feePayerWei)} actions.` : " "}
          </p>
          {low && (
            <div className="note note-warn" style={{ marginBottom: "var(--space-4)" }}>
              Fee credit is low. When it runs out, you cannot send or approve.
            </div>
          )}
          {keys.feePayer && (
            <div className="key" style={{ marginBottom: "var(--space-4)" }}>
              <span className="mono">{shortAddr(keys.feePayer.address)}</span>
              <CopyBtn text={keys.feePayer.address} />
            </div>
          )}
          <button className={`btn ${low ? "btn-p" : "btn-q"} btn-s`} onClick={() => openFlow({ kind: "topup" })}>
            Add fee credit
          </button>
        </div>
      </section>
      <section className="set">
        <div>
          <h3>Wallet</h3>
        </div>
        <div>
          <KV
            rows={[
              ["Name", config.ensName ?? "Not named"],
              [
                "Address",
                <span key="a" className="key" style={{ marginTop: 0 }}>
                  <span className="mono">{shortAddr(config.account)}</span>
                  <CopyBtn text={config.account} />
                </span>,
              ],
              [
                "Network",
                <span key="n">
                  Hedera testnet
                  <br />
                  <span className={`status hint ${sync.tone}`}>
                    <i />
                    {sync.text}
                  </span>
                </span>,
              ],
            ]}
          />
          <p className="store-note">
            {keys.seedPresent ? "The keys of this wallet and its fee credit are kept in this browser." : "The keys of this wallet are missing in this browser."} Your
            24 words and your passphrase open it again on any device.
          </p>
        </div>
      </section>
      <Remove account={config.account} busy={keys.outstanding || busy} onRemoved={onRemoved} />
    </>
  );
}

function Remove({ account, busy, onRemoved }: { account: Address; busy: boolean; onRemoved(): void }) {
  const [open, setOpen] = useState(false);
  const [ok, setOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setError(null);
    try {
      await removeWallet(account);
      forgetIgnored(account);
      onRemoved();
    } catch (e) {
      setError(e instanceof DeviceError ? e.message : `The wallet could not be removed. (${errText(e)})`);
    }
  };
  return (
    <section className="set">
      <div>
        <h3>This device</h3>
      </div>
      <div>
        <p className="store-note" style={{ marginTop: 0 }}>
          Removing the wallet clears its keys from this browser. The wallet and its funds stay on the network.
        </p>
        {!open ? (
          <button className="btn btn-d btn-s" style={{ marginTop: "var(--space-3)" }} onClick={() => setOpen(true)}>
            Remove wallet from this device
          </button>
        ) : (
          <div className="panel" style={{ marginTop: "var(--space-3)" }}>
            <p style={{ margin: 0 }}>Without your 24 words and your passphrase, nobody can open this wallet again.</p>
            <label className="chk">
              <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />I have my 24 words and my passphrase
            </label>
            {busy && <p className="hint">An action is still finishing. Remove the wallet once it is done.</p>}
            {error && (
              <p className="err" role="alert">
                {error}
              </p>
            )}
            <div className="onb-f" style={{ marginTop: "var(--space-4)" }}>
              <button className="btn btn-q btn-s" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button className="btn btn-d btn-s" disabled={!ok || busy} onClick={remove}>
                Remove wallet
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
