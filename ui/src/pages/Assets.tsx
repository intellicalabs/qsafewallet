import { useApp } from "../state/app";
import { balanceOf, useData, valueOf } from "../state/data";
import { useActions } from "../state/actions";
import { BALANCE_TOKENS, fmtToken, isHbar, tokenMeta } from "../lib/tokens";
import { fmtAmount, fmtUsd, shortAddr } from "../lib/format";
import { keyNo } from "../lib/describe";
import { Note, Sk, TokIcon } from "../components/ui";
import { Ic } from "../components/Icons";

export function Assets() {
  const { config } = useApp();
  const { account, hbarPrice, errors } = useData();
  const { openFlow, canSign } = useActions();
  const wallet = config.ensName ?? shortAddr(config.account);
  return (
    <>
      <div className="ph">
        <div>
          <h2>Assets</h2>
          <p>Tokens held by {wallet}. Agents can swap only between HBAR and the token their rules name; any other token is refused.</p>
        </div>
        <button className="btn btn-p" disabled={!canSign.ok} title={canSign.ok ? undefined : canSign.reason} onClick={() => openFlow({ kind: "send" })}>
          <Ic name="send" size={16} />
          Send
        </button>
      </div>
      {errors.account && (
        <div style={{ marginBottom: 16 }}>
          <Note tone="err">Balances may be stale: {errors.account}</Note>
        </div>
      )}
      <div className="card">
        <div style={{ overflowX: "auto" }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Asset</th>
                <th className="r">Balance</th>
                <th className="r hide-s">Price</th>
                <th className="r">Value</th>
                <th className="r">
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {BALANCE_TOKENS.map((t) => {
                const m = tokenMeta(t);
                const b = balanceOf(account, t);
                const v = b === null ? null : valueOf(t, b, hbarPrice);
                const price = isHbar(t) ? (hbarPrice === null ? null : `$${fmtAmount(hbarPrice, 6)}`) : "$1.00";
                return (
                  <tr key={t}>
                    <td>
                      <div className="cell-tok">
                        <TokIcon symbol={m.symbol} />
                        <div>
                          <b>{m.name}</b>
                          <div className="li-s">
                            {m.symbol}
                            {!isHbar(t) && `, ${shortAddr(t)}`}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="r num">{b === null ? <Sk w={90} /> : fmtToken(b, t, m.decimals)}</td>
                    <td className="r num hide-s">{price ?? <Sk w={50} />}</td>
                    <td className="r num">
                      <b>{v === null ? <Sk w={60} /> : fmtUsd(v)}</b>
                    </td>
                    <td className="r">
                      <button
                        className="btn btn-s btn-sm"
                        disabled={!canSign.ok || !b}
                        title={canSign.ok ? undefined : canSign.reason}
                        onClick={() => openFlow({ kind: "send", token: t })}
                      >
                        Send
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <p className="hint" style={{ marginTop: 14 }}>
        Prices are the testnet pool's, which bear no relation to the market. Sending is an owner action
        {account ? `: it signs with ${keyNo(account.owner.index)} and rotates to ${keyNo(account.owner.index + 1n)}.` : "."}
      </p>
    </>
  );
}
