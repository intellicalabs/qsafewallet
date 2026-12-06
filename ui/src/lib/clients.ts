import { createPublicClient, createWalletClient, http, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";

export function hederaClient(rpcUrl: string): PublicClient {
  return createPublicClient({ chain: hederaTestnet, transport: http(rpcUrl) }) as PublicClient;
}

export function sepoliaClient(rpcUrl: string): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(rpcUrl) }) as PublicClient;
}

export function feePayerWallet(rpcUrl: string, key: Hex): WalletClient {
  return createWalletClient({ account: privateKeyToAccount(key), chain: hederaTestnet, transport: http(rpcUrl) });
}
