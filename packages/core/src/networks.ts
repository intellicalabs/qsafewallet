import { zeroAddress, type Address } from "viem"

export const HBAR: Address = zeroAddress
export const hederaTestnet = {
  chainId: 296,
  rpcUrl: "https://testnet.hashio.io/api",
  mirrorUrl: "https://testnet.mirrornode.hedera.com",
  router: "0x0000000000000000000000000000000000004b40",
  whbar: "0x0000000000000000000000000000000000003ad2",
  usdc: "0x0000000000000000000000000000000000001549",
  sauce: "0x0000000000000000000000000000000000120f46",
  chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
} as const

const weiPerTinybar = 10n ** 10n

export function tinybarToWei(t: bigint): bigint {
  return t * weiPerTinybar
}

export function weiToTinybar(w: bigint): bigint {
  return w / weiPerTinybar
}
