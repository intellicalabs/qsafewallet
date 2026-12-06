import { useMemo } from "react";
import { useData } from "./data";
import { useNames } from "./names";
import { lines, type Line } from "../lib/words";

/** History as plain sentences. Null while it has not been read; `failing` while the history source errs. */
export function useLines(): { list: Line[] | null; failing: boolean } {
  const { history, account, errors } = useData();
  const name = useNames();
  const list = useMemo(() => (history ? lines(history, account, name) : null), [history, account, name]);
  return { list, failing: !!errors.history };
}

/** One answer to "is the wallet up to date", used wherever a connection status shows. */
export function useSync(): { tone: "ok" | "warn" | "bad"; text: string } {
  const { errors, updatedAt } = useData();
  if (errors.account) return { tone: "bad", text: "Cannot reach the network. Balances may be out of date." };
  if (errors.history) return { tone: "warn", text: "Connected. Activity cannot load right now." };
  if (!updatedAt) return { tone: "warn", text: "Connecting" };
  return { tone: "ok", text: "Up to date" };
}
