import { createContext, useCallback, useContext, type ReactNode } from "react";
import { useApp } from "./app";
import { useData } from "./data";
import { useEns } from "./ens";
import { signerName } from "../lib/describe";
import type { Names } from "../lib/words";

const Ctx = createContext<Names | null>(null);

/** Display names: an agent's ENS description when it has one, else "Agent 1". One ENS poll for the whole app. */
export function NamesProvider({ children }: { children: ReactNode }) {
  const { config } = useApp();
  const { account } = useData();
  const ids = (account?.agents ?? []).filter((a) => a.active).map((a) => a.id);
  const ens = useEns(config.ensName ? ids.map((id) => signerName(id, config.ensName)) : [], ["description"]);
  const name = useCallback<Names>(
    (id) => {
      if (id === 0) return "You";
      const d = config.ensName ? ens[signerName(id, config.ensName)]?.texts.description?.trim() : null;
      return d ? d : `Agent ${id}`;
    },
    [ens, config.ensName],
  );
  return <Ctx.Provider value={name}>{children}</Ctx.Provider>;
}

export function useNames(): Names {
  const v = useContext(Ctx);
  if (!v) throw new Error("useNames outside NamesProvider");
  return v;
}
