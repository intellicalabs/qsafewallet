import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { createSigner, KeyCompromised, RevealStalled, type Action, type Receipt, type SubmitEvent } from "@rkw/core";
import { useApp } from "./app";
import { useKeys } from "./keys";
import { useData } from "./data";
import { feePayerWallet } from "../lib/clients";
import { errText } from "../lib/format";
import { keyNo } from "../lib/describe";
import { actionDone, defaultName, plainReason } from "../lib/words";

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
  | { kind: "progress" }
  | { kind: "receive" }
  | { kind: "topup" }
  | { kind: "qs" }
  | { kind: "item"; id: string };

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

const bannerKey = (account: string) => `qsafewallet:${account.toLowerCase()}:banners`;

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
  if (/BadIndex/.test(hay)) return "That key was already used. Nothing moved.";
  if (/SeedMismatch|seed_mismatch/.test(hay)) return "The seed on this device does not match this wallet. Nothing was signed.";
  if (/SignerRemoved|signer_removed/.test(hay)) return "This wallet cannot sign right now. Nothing was signed.";
  if (/OutstandingAction|outstanding_action/.test(hay)) return "Your last action is still finishing. Try again in a few seconds.";
  if (/insufficient funds|gas/i.test(hay)) return "Fee credit cannot pay for this. Add fee credit first.";
  return `Something went wrong: ${errText(e)}`;
}

const STALL_TEXT = "It was signed and qsafewallet keeps sending it. Nothing else can start until it finishes.";

const NO_LOCKS = "Signing is off because this page is not served securely. Open the wallet over https or on localhost.";
const MISSING = "The keys of this wallet are missing on this device. Remove it in Settings, then import it again with your 24 words and passphrase.";
const BUSY = "Your last action is finishing. You can act again in a few seconds.";
const STOPPED = "Signing has stopped because your key was used outside qsafewallet.";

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
  const flowRef = useRef<Flow | null>(null);
  flowRef.current = flow;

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
    if (!keys.feePayer) throw new ActionBlockedError("Fee credit is not ready yet.");
    if (!keys.seedPresent) throw new ActionBlockedError(MISSING);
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
        // The progress sheet says the result itself; a toast covers the case where it was closed.
        if (receipt && flowRef.current?.kind !== "progress") {
          const bad = receipt.outcome !== "executed" && receipt.outcome !== "pending";
          toast(bad ? `It did not go through. ${plainReason(receipt.reason, "You")}` : actionDone(action, defaultName), bad);
        }
      } catch (e) {
        if (e instanceof KeyCompromised) {
          const r = e.receipt;
          addBanner({
            kind: "KeyCompromised",
            detail: `Your ${keyNo(r.index).toLowerCase()} was used by an action this device did not sign. Signing has stopped for good on this seed. Move the funds to a new wallet.`,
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
    // After a reload the calm progress comes back for the resumed action, not only a quiet chip.
    setFlow({ kind: "progress" });
    void settle(signer.resume(), null);
  }, [keys.loaded, keys.outstanding, keys.feePayer, keys.seedPresent, makeSigner, settle, data.account]);

  const start = useCallback(
    async (action: Action) => {
      if (!globalThis.navigator?.locks) throw new ActionBlockedError(NO_LOCKS);
      if (runningRef.current) throw new ActionBlockedError(BUSY);
      if (compromised) throw new ActionBlockedError(STOPPED);
      if (await keys.ownerStore.get("outstanding")) throw new ActionBlockedError(BUSY);
      const signer = makeSigner();
      runningRef.current = true;
      setRunning(true);
      setRun({ action, resumed: false, step: "preparing", startedAt: Date.now(), index: data.account?.owner.index ?? null });
      setFlow({ kind: "progress" });
      void settle(signer.submit(action), action);
    },
    [compromised, keys.ownerStore, makeSigner, settle, data.account],
  );

  const canSign: ActionsCtx["canSign"] = !globalThis.navigator?.locks
    ? { ok: false, reason: NO_LOCKS }
    : !keys.loaded
      ? { ok: false, reason: "Getting ready." }
      : !keys.seedPresent || keys.error
        ? { ok: false, reason: keys.error ?? MISSING }
        : !keys.feePayer || data.feePayerWei === null
          ? { ok: false, reason: "Checking fee credit." }
          : data.feePayerWei === 0n
            ? { ok: false, reason: "Fee credit is empty. Add fee credit first." }
            : compromised
              ? { ok: false, reason: STOPPED }
              : running || keys.outstanding
                ? { ok: false, reason: BUSY }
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

/** The toast of the wallet screens, or null on setup screens, which have no actions. */
export function useToast(): ActionsCtx["toast"] | null {
  return useContext(Ctx)?.toast ?? null;
}

export function useActions(): ActionsCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useActions outside ActionProvider");
  return v;
}
