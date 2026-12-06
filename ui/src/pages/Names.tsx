import { useEffect, useRef, useState, type FormEvent } from "react";
import { normalize } from "viem/ens";
import { useApp } from "../state/app";
import { useData, useNow } from "../state/data";
import { useEns, type EnsRecord } from "../state/ens";
import { keyNo, signerName } from "../lib/describe";
import { sameAddr } from "../lib/tokens";
import { errText, fmtAgo } from "../lib/format";
import { Avatar, Empty, Sk } from "../components/ui";
import { Ic } from "../components/Icons";

type Entry = { name: string; sub: string; expected: string | null };
const TEXTS = ["description", "key.retired", "signer.id", "key.index", "policy", "spent"];

export function Names() {
  const { config, sepolia } = useApp();
  const { account } = useData();

  if (!config.ensName || !sepolia) {
    return (
      <>
        <div className="ph">
          <div>
            <h2>Names</h2>
          </div>
        </div>
        <Empty card icon="names" title="Names are not configured">
          Set VITE_ENS_NAME and VITE_SEPOLIA_RPC_URL to resolve the wallet's names on Sepolia.
        </Empty>
      </>
    );
  }

  const entries: Entry[] = [
    { name: config.ensName, sub: "Account address", expected: config.account },
    { name: signerName(0, config.ensName), sub: account ? `Owner, ${keyNo(account.owner.index)}` : "Owner", expected: account?.owner.key ?? null },
    ...(account?.agents ?? []).map((a) => ({
      name: signerName(a.id, config.ensName),
      sub: a.active ? `Agent ${a.id}, ${keyNo(a.index)}` : `Agent ${a.id}, removed`,
      expected: a.active ? a.key : null,
    })),
  ];
  return <NamesView wallet={config.ensName} entries={entries} />;
}

function NamesView({ wallet, entries }: { wallet: string; entries: Entry[] }) {
  const recs = useEns(
    entries.map((e) => e.name),
    TEXTS,
  );
  const rotations = useRef<Record<string, { old: string; t: number }>>({});
  const last = useRef<Record<string, string | null>>({});
  for (const e of entries) {
    const r = recs[e.name];
    if (!r || r.error) continue;
    const prev = last.current[e.name];
    if (prev !== undefined && prev !== null && r.address && !sameAddr(prev, r.address)) rotations.current[e.name] = { old: prev, t: r.checkedAt };
    last.current[e.name] = r.address;
  }
  return (
    <>
      <div className="ph">
        <div>
          <h2>Names</h2>
          <p>Every signer has an ENS name that resolves to its current key. When a key rotates, the name follows; apps that use the name never change.</p>
        </div>
      </div>
      <Lookup wallet={wallet} />
      <div className="card">
        {entries.map((e) => (
          <NameRow key={e.name} e={e} rec={recs[e.name]} rot={rotations.current[e.name]} />
        ))}
      </div>
    </>
  );
}

function NameRow({ e, rec, rot }: { e: Entry; rec?: EnsRecord; rot?: { old: string; t: number } }) {
  const now = useNow(1000);
  const records = rec ? TEXTS.map((k) => [k, rec.texts[k]] as const).filter(([, v]) => v) : [];
  const mismatch = rec && !rec.error && (e.expected ? !sameAddr(rec.address, e.expected) : rec.address !== null);
  return (
    <div className={`nm ${rot && now - rot.t < 3000 ? "flash" : ""}`}>
      <Avatar seed={rec?.address ?? e.name} size={40} />
      <div style={{ minWidth: 0 }}>
        <b style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>{e.name}</b>
        <span className="li-s">{e.sub}</span>
      </div>
      <div className="nm-a">
        {!rec ? (
          <Sk w="90%" />
        ) : rec.error ? (
          <span className="err" title={rec.error}>
            Lookup failed. {rec.error.slice(0, 80)}
          </span>
        ) : rec.address ? (
          <>
            <span className="num">{rec.address}</span>
            {rot && (
              <>
                <span className="old">{rot.old}</span>
                <span className="li-s" style={{ color: "var(--acc)" }}>
                  Rotated {fmtAgo(rot.t / 1000, now)}
                </span>
              </>
            )}
            {mismatch && (
              <span className="li-s" style={{ color: "var(--warn)", display: "block" }}>
                The chain holds {e.expected ?? "no key"}. The name answer lags or is wrong.
              </span>
            )}
          </>
        ) : (
          <span className="mut">{e.expected ? "No address. The resolver gave an empty answer." : "No address. This signer was removed."}</span>
        )}
      </div>
      <div className="recs">
        {!rec ? (
          <Sk w={80} />
        ) : (
          records.map(([k, v]) => (
            <span className="rec" key={k}>
              {k} <b>{v}</b>
            </span>
          ))
        )}
      </div>
    </div>
  );
}

function Lookup({ wallet }: { wallet: string }) {
  const { sepolia } = useApp();
  const [q, setQ] = useState("");
  const [out, setOut] = useState<{ kind: "idle" | "busy" | "ok" | "err"; text: string; addr?: string }>({ kind: "idle", text: "" });
  const reqId = useRef(0);
  useEffect(() => () => void reqId.current++, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = q.trim().toLowerCase();
    if (!name) return setOut({ kind: "err", text: `Type a name, such as owner.${wallet}.` });
    if (!sepolia) return;
    const id = ++reqId.current;
    setOut({ kind: "busy", text: "Resolving" });
    try {
      const a = await sepolia.getEnsAddress({ name: normalize(name) });
      if (id !== reqId.current) return;
      setOut(a ? { kind: "ok", text: name, addr: a } : { kind: "err", text: `No address. Nothing resolves under ${name}.` });
    } catch (err) {
      if (id === reqId.current) setOut({ kind: "err", text: errText(err) });
    }
  };

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <form className="card-b lookup" onSubmit={submit}>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="lk">Resolve a name</label>
          <input className="inp" id="lk" placeholder={`agent1.${wallet}`} autoComplete="off" spellCheck={false} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button className="btn btn-s" style={{ height: 48 }}>
          Resolve
        </button>
        <div style={{ gridColumn: "1/-1" }} className="hint">
          {out.kind === "idle" && "Resolved on Sepolia through CCIP-Read. Answers expire after 30 seconds."}
          {out.kind === "busy" && (
            <>
              <span className="spin" /> Resolving
            </>
          )}
          {out.kind === "ok" && (
            <>
              <span style={{ color: "var(--acc)" }}>
                <Ic name="check" size={14} />
              </span>{" "}
              <b>{out.text}</b> resolves to <span className="num">{out.addr}</span>
            </>
          )}
          {out.kind === "err" && <span className="err">{out.text}</span>}
        </div>
      </form>
    </div>
  );
}
