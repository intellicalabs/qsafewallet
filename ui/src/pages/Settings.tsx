import { useApp } from "../state/app";
import { useData } from "../state/data";
import { useKeys } from "../state/keys";
import { useActions } from "../state/actions";
import { useSync } from "../state/lines";
import { FEE_LOW_WEI } from "../lib/config";
import { shortAddr } from "../lib/format";
import { CopyBtn, KV, Sk } from "../components/ui";
import { actionsLeft, fmtHbar } from "../components/Shell";

export function Settings({ onSetup }: { onSetup(): void }) {
  const { config } = useApp();
  const { feePayerWei } = useData();
  const keys = useKeys();
  const { openFlow } = useActions();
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
          <p>qsafewallet made this account on this device. It pays a small fee for each action and cannot move your funds.</p>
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
            {keys.seedPresent ? "Your owner seed and the fee credit key are kept in this browser." : "This device cannot sign yet."} Clearing this
            site's browser data removes the seed and the fee credit key.
          </p>
          {!keys.seedPresent && (
            <button className="btn btn-q btn-s" style={{ marginTop: "var(--space-3)" }} onClick={onSetup}>
              Set up this device
            </button>
          )}
        </div>
      </section>
    </>
  );
}
