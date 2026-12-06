import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { createSigner, KeyCompromised, RevealStalled, type Action, type Receipt, type SubmitEvent } from "@rkw/core";
import { useApp } from "./app";
import { useKeys } from "./keys";
import { useData } from "./data";
import { feePayerWallet } from "../lib/clients";
import { errText } from "../lib/format";
import { actionTitle, keyNo, outcomeText } from "../lib/describe";

export class ActionBlockedError extends Error {
  override name = "ActionBlockedError";
}

export type Step = "preparing" | "signed" | "committed" | "revealing" | "done" | "error";

export type Run = {
  action: Action | null;
  resumed: boolean;
  step: Step;
  startedAt: number;
  /** Owner key index when signing started, for the copy. */
  index: bigint | null;
  c?: Hex;
  readyAt?: bigint;
  committedAt?: number;
  stalled?: boolean;
  receipt?: Receipt;
  error?: string;
};

export type BannerKind = "RevealStalled" | "KeyCompromised";
export type Banner = { kind: BannerKind; at: number; detail: string; commitTx?: Hex; revealTx?: Hex };

export type Flow =
  | { kind: "send"; token?: Address }
  | { kind: "addAgent" }
  | { kind: "review"; action: Action }
  | { kind: "progress" };

export type Toast = { id: number; text: string; bad?: boolean };

type ActionsCtx = {
  run: Run | null;
  busy: boolean;
  canSign: { ok: true } | { ok: false; reason: string };
  start(action: Action): Promise<void>;
  dismissRun(): void;
  banners: Banner[];
  clearBanner(kind: BannerKind): void;
  flow: Flow | null;
  openFlow(f: Flow): void;
  closeFlow(): void;
  toasts: Toast[];
  toast(text: string, bad?: boolean): void;
};

const Ctx = createContext<ActionsCtx | null>(null);

const bannerKey = (account: string) => `rotor:${account.toLowerCase()}:banners`;

function loadBanners(account: string): Banner[] {
  try {
    const raw = localStorage.getItem(bannerKey(account));
    return raw ? (JSON.parse(raw) as Banner[]) : [];
  } catch {
    return [];
  }
}

/** Wording of SPEC section 9 for errors thrown by submit. */
function explain(e: unknown): string {
  const hay = `${e instanceof Error ? e.name : ""} ${errText(e)}`;
  if (/BadIndex/.test(hay)) return "That key is retired. Nothing moved.";
  if (/SeedMismatch|seed_mismatch/.test(hay)) return "The owner seed in this browser does not match the owner's key on chain. Nothing was signed.";
  if (/SignerRemoved|signer_removed/.test(hay)) return "The owner signer is not active. Nothing was signed.";
  if (/OutstandingAction|outstanding_action/.test(hay)) return "Another action is still outstanding. One at a time.";
  return errText(e);
}

const STALL_TEXT =
  "The reveal has not landed within the wait. The signed action is public from this point; the wallet keeps sending it every 3 seconds.";

export function ActionProvider({ children }: { children: ReactNode }) {
  const { config, hedera } = useApp();
  const keys = useKeys();
  const data = useData();
  const [run, setRun] = useState<Run | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [banners, setBanners] = useState<Banner[]>(() => loadBanners(config.account));
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const resumeTried = useRef(false);
  const toastId = useRef(0);

  useEffect(() => {
    localStorage.setItem(bannerKey(config.account), JSON.stringify(banners));
  }, [banners, config.account]);

  const toast = useCallback((text: string, bad?: boolean) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, text, bad }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  const addBanner = useCallback((b: Omit<Banner, "at">) => {
    setBanners((bs) => [...bs.filter((x) => x.kind !== b.kind), { ...b, at: Date.now() }]);
  }, []);

  const clearBanner = useCallback((kind: BannerKind) => setBanners((bs) => bs.filter((b) => b.kind !== kind)), []);

  const onEvent = useCallback((e: SubmitEvent) => {
    setRun((r) => {
      if (!r) return r;
      if (e.state === "done") return { ...r, c: e.c };
      return {
        ...r,
        step: e.state,
        c: e.c,
        readyAt: e.readyAt ?? r.readyAt,
        committedAt: e.state === "committed" ? Date.now() : r.committedAt,
      };
    });
  }, []);

  const makeSigner = useCallback(() => {
    if (!keys.feePayer) throw new ActionBlockedError("The fee wallet is not ready yet.");
    if (!keys.seedPresent) throw new ActionBlockedError("Import the owner seed in Settings first.");
    return createSigner({
      store: keys.ownerStore,
      publicClient: hedera,
      walletClient: feePayerWallet(config.rpcUrl, keys.feePayer.key),
      account: config.account,
      signerId: 0,
      onEvent,
    });
  }, [keys.feePayer, keys.seedPresent, keys.ownerStore, hedera, config.rpcUrl, config.account, onEvent]);

  /** Follows a submit or resume to its end. A stall raises the banner and keeps waiting on the same worker. */
  const follow = useCallback(
    async (p: Promise<Receipt | null>): Promise<Receipt | null> => {
      try {
        return await p;
      } catch (e) {
        if (e instanceof RevealStalled) {
          addBanner({ kind: "RevealStalled", detail: STALL_TEXT });
          setRun((r) => (r ? { ...r, stalled: true } : r));
          return follow(e.completion);
        }
        throw e;
      }
    },
    [addBanner],
  );

  const settle = useCallback(
    async (p: Promise<Receipt | null>, action: Action | null) => {
      try {
        const receipt = await follow(p);
        setRun((r) => (r ? { ...r, step: "done", receipt: receipt ?? undefined } : r));
        if (receipt) {
          const title = action ? actionTitle(action) : "Outstanding action";
          const bad = receipt.outcome !== "executed" && receipt.outcome !== "pending";
          toast(bad ? `${title}: ${outcomeText(receipt.outcome, receipt.reason)}` : `${title}. ${keyNo(receipt.index)} retired.`, bad);
        }
      } catch (e) {
        if (e instanceof KeyCompromised) {
          const r = e.receipt;
          addBanner({
            kind: "KeyCompromised",
            detail: `Owner ${keyNo(r.index)} was used by an action this browser did not sign. Signing has stopped for good on this seed. Move the funds with a fresh deployment.`,
            commitTx: r.commitTx,
            revealTx: r.revealTx,
          });
          setRun((x) => (x ? { ...x, step: "done", receipt: r } : x));
          return;
        }
        const text = explain(e);
        setRun((r) => (r ? { ...r, step: "error", error: text } : r));
        toast(text, true);
      } finally {
        runningRef.current = false;
        setRunning(false);
        void keys.reload();
        data.refresh();
      }
    },
    [follow, addBanner, toast, keys, data],
  );

  const compromised = banners.some((b) => b.kind === "KeyCompromised");

  // Resume an action recorded before the page closed. The record belongs to the core library.
  useEffect(() => {
    if (resumeTried.current || !keys.loaded || !keys.outstanding || !keys.feePayer || !keys.seedPresent) return;
    resumeTried.current = true;
    if (runningRef.current) return;
    let signer: ReturnType<typeof makeSigner>;
    try {
      signer = makeSigner();
    } catch {
      return;
    }
    runningRef.current = true;
    setRunning(true);
    setRun({ action: null, resumed: true, step: "signed", startedAt: Date.now(), index: data.account?.owner.index ?? null });
    void settle(signer.resume(), null);
  }, [keys.loaded, keys.outstanding, keys.feePayer, keys.seedPresent, makeSigner, settle, data.account]);

  const start = useCallback(
    async (action: Action) => {
      if (runningRef.current) throw new ActionBlockedError("An owner action is in flight. The next one can start when it is revealed.");
      if (compromised) throw new ActionBlockedError("Signing has stopped: the owner's key was used by someone else.");
      if (await keys.ownerStore.get("outstanding")) throw new ActionBlockedError("An outstanding action is recorded. It must finish first.");
      const signer = makeSigner();
      runningRef.current = true;
      setRunning(true);
      setRun({ action, resumed: false, step: "preparing", startedAt: Date.now(), index: data.account?.owner.index ?? null });
      setFlow({ kind: "progress" });
      void settle(signer.submit(action), action);
    },
    [compromised, keys.ownerStore, makeSigner, settle, data.account],
  );

  const canSign: ActionsCtx["canSign"] = !keys.loaded
    ? { ok: false, reason: "Loading keys." }
    : !keys.seedPresent
      ? { ok: false, reason: "Import the owner seed in Settings to sign." }
      : !keys.feePayer || data.feePayerWei === null
        ? { ok: false, reason: "Reading the fee wallet balance." }
        : data.feePayerWei === 0n
          ? { ok: false, reason: "Fund the fee wallet in Settings to sign." }
        : compromised
          ? { ok: false, reason: "Signing has stopped: the owner's key was used by someone else." }
          : running || keys.outstanding
            ? { ok: false, reason: "An owner action is in flight. The next one can start when it is revealed." }
            : { ok: true };

  const dismissRun = useCallback(() => {
    if (!runningRef.current) setRun(null);
  }, []);

  const value: ActionsCtx = {
    run,
    busy: running,
    canSign,
    start,
    dismissRun,
    banners,
    clearBanner,
    flow,
    openFlow: setFlow,
    closeFlow: useCallback(() => setFlow(null), []),
    toasts,
    toast,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActions(): ActionsCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useActions outside ActionProvider");
  return v;
}
