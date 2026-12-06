import {
  encodeDeployData,
  isAddressEqual,
  keccak256,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveKey, hederaTestnet as net, rotatingAccountAbi, rotatingAccountBytecode, ZERO_ACCOUNT } from "@rkw/core";
import { findWallet, SEARCH_NONCES } from "./recovery";
import { CHAIN_ID, CREATE_GAS, CREATE_MIN_WEI, CREATE_WAIT } from "./config";
import {
  adopt,
  clearDeploy,
  DeviceError,
  dropPendingFor,
  readDeploy,
  readDevice,
  readPending,
  writeDeploy,
  type DeployRecord,
  type PendingKeys,
} from "./device";

export type CreateFailure = "funds" | "failed" | "slow" | "mismatch";

export class CreateError extends Error {
  override name = "CreateError";
  constructor(
    readonly code: CreateFailure,
    message: string,
  ) {
    super(message);
  }
}

export type CreateStage = "sending" | "confirming" | "checking";

const constructorAbi = [
  {
    type: "constructor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "ownerFirstKey", type: "address" },
      { name: "wait_", type: "uint64" },
      { name: "router_", type: "address" },
      { name: "whbar_", type: "address" },
    ],
  },
] as const;

const RECEIPT_TIMEOUT_MS = 120_000;

/** Owner key 0 is derived with the zero account, so it is known before the wallet exists. */
export function firstOwnerKey(seed: Uint8Array): Address {
  return deriveKey(seed, CHAIN_ID, ZERO_ACCOUNT, 0, 0n).address;
}

async function receiptOf(hedera: PublicClient, hash: DeployRecord["hash"]): Promise<TransactionReceipt | null> {
  try {
    return await hedera.getTransactionReceipt({ hash });
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return null;
    throw e;
  }
}

async function waitReceipt(hedera: PublicClient, hash: DeployRecord["hash"]): Promise<TransactionReceipt> {
  try {
    return await hedera.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
  } catch (e) {
    if (e instanceof WaitForTransactionReceiptTimeoutError)
      throw new CreateError("slow", "The network has not confirmed your wallet yet. Try again in a minute.");
    throw e;
  }
}

/** Checks on chain that the wallet exists and that its owner key is the one this seed gives. */
export async function verifyCreated(hedera: PublicClient, account: Address, seed: Uint8Array): Promise<void> {
  const code = await hedera.getCode({ address: account });
  if (!code || code === "0x") throw new CreateError("mismatch", "The new wallet was not found on the network.");
  const [key] = await hedera.readContract({ address: account, abi: rotatingAccountAbi, functionName: "signers", args: [0] });
  if (!isAddressEqual(key, firstOwnerKey(seed))) throw new CreateError("mismatch", "The new wallet does not answer to the key on this device.");
}

async function signDeploy(hedera: PublicClient, keys: PendingKeys, nonce: number): Promise<DeployRecord> {
  const payer = privateKeyToAccount(keys.feeKey);
  const data = encodeDeployData({
    abi: constructorAbi,
    bytecode: rotatingAccountBytecode,
    args: [firstOwnerKey(keys.seed), CREATE_WAIT, net.router, net.whbar],
  });
  // The relay requires the payer to cover gas limit times the offered price, so offer exactly the network price.
  const raw = await payer.signTransaction({
    chainId: CHAIN_ID,
    type: "eip1559",
    nonce,
    gas: CREATE_GAS,
    maxFeePerGas: await hedera.getGasPrice(),
    maxPriorityFeePerGas: 0n,
    data,
    value: 0n,
  });
  return { raw, hash: keccak256(raw), nonce, from: payer.address };
}

/**
 * Deploys the wallet once. Every attempt first looks for a wallet at the addresses the fee wallet's
 * first nonces create. The deploy is signed with a fixed nonce and saved before it is sent, so a
 * retry or a reload then looks for its receipt, and only then sends the very same transaction again.
 * A new deploy is signed only when the saved one reverted, or never used its nonce; two deploys that
 * could both land would need two unused nonces, so at most one can land.
 */
export async function createWallet(hedera: PublicClient, keys: PendingKeys, stage: (s: CreateStage) => void): Promise<Address> {
  const locks = globalThis.navigator?.locks;
  if (!locks) throw new DeviceError("This page is not served securely. Open the wallet over https or on localhost.");
  return locks.request("qsafewallet:create", async () => {
    // Another tab may have finished while this one waited for the lock.
    const done = readDevice().account;
    if (done) return done;
    const held = await readPending();
    if (!held || held.feeKey !== keys.feeKey) throw new DeviceError("The keys of the wallet being created changed in another tab. Reload this page.");
    const account = await land(hedera, keys, stage);
    // Held under the wallet, read back, address set, then the pending slot is cleared: no key is lost on the way.
    await adopt(account, keys, false);
    await dropPendingFor(account);
    return account;
  });
}

async function land(hedera: PublicClient, keys: PendingKeys, stage: (s: CreateStage) => void): Promise<Address> {
  const payer = privateKeyToAccount(keys.feeKey).address;
  // A wallet already deployed by this fee wallet sits at one of its first predicted addresses.
  stage("checking");
  const found = await findWallet(hedera, keys);
  if (found) return found;
  let rec = await readDeploy();
  if (rec && !isAddressEqual(rec.from, payer)) throw new DeviceError("The saved create transaction belongs to other keys.");

  let receipt: TransactionReceipt | null = null;
  if (rec) {
    stage("confirming");
    receipt = await receiptOf(hedera, rec.hash);
    if (!receipt) {
      const used = await hedera.getTransactionCount({ address: payer, blockTag: "latest" });
      // The nonce is spent but the receipt is not visible yet: wait for it.
      if (used > rec.nonce) receipt = await waitReceipt(hedera, rec.hash);
    }
    if (receipt && receipt.status !== "success") {
      await clearDeploy();
      throw new CreateError("failed", "Creating your wallet did not go through. No wallet was made.");
    }
  }

  if (!receipt) {
    // Either nothing was signed yet, or the saved deploy never used its nonce: sign for that same nonce.
    const balance = await hedera.getBalance({ address: payer });
    if (balance < CREATE_MIN_WEI) throw new CreateError("funds", "Add at least 12 HBAR of fee credit first.");
    const nonce = rec ? rec.nonce : await hedera.getTransactionCount({ address: payer, blockTag: "pending" });
    // Import looks for the wallet at the fee wallet's first nonces only.
    if (nonce >= SEARCH_NONCES)
      throw new CreateError("failed", "This fee credit address was used too many times. Start again with new words to create a wallet.");
    if (!rec) {
      rec = await signDeploy(hedera, keys, nonce);
      await writeDeploy(rec);
    }
    stage("sending");
    try {
      await hedera.sendRawTransaction({ serializedTransaction: rec.raw });
    } catch (e) {
      // Already known, or already mined: the receipt decides. Anything else means it was refused.
      const again = await receiptOf(hedera, rec.hash);
      const used = await hedera.getTransactionCount({ address: payer, blockTag: "pending" });
      if (!again && used <= rec.nonce) {
        // Refused before it used its nonce: the next attempt signs afresh, with current fees, for the same nonce.
        await clearDeploy();
        throw e;
      }
    }
    stage("confirming");
    receipt = await waitReceipt(hedera, rec.hash);
    if (receipt.status !== "success") {
      await clearDeploy();
      throw new CreateError("failed", "Creating your wallet did not go through. No wallet was made.");
    }
  }

  const account = receipt.contractAddress;
  if (!account) throw new CreateError("failed", "The network did not report the new wallet's address.");
  stage("checking");
  await verifyCreated(hedera, account, keys.seed);
  return account;
}
