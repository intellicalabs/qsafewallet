import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { PublicClient } from "viem";
import type { Config } from "../lib/config";
import { hederaClient, sepoliaClient } from "../lib/clients";

type AppCtx = { config: Config; hedera: PublicClient; sepolia: PublicClient | null };

const Ctx = createContext<AppCtx | null>(null);

export function AppProvider({ config, children }: { config: Config; children: ReactNode }) {
  const value = useMemo<AppCtx>(
    () => ({
      config,
      hedera: hederaClient(config.rpcUrl),
      sepolia: config.sepoliaRpcUrl ? sepoliaClient(config.sepoliaRpcUrl) : null,
    }),
    [config],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}
