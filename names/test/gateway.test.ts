import { describe, expect, test } from "bun:test";
import {
  type Address,
  type Hex,
  bytesToHex,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAddress,
  keccak256,
  namehash,
  recoverAddress,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  type AccountReader,
  type Rule,
  type SignerRecord,
  EXPIRY_SECONDS,
  createHandler,
  recordsAbi,
  resolverServiceAbi,
} from "../src/gateway.ts";

const ENS_NAME = "rkwallet.eth";
const ACCOUNT = getAddress("0x00000000000000000000000000000000004a1b2c");
const RESOLVER = getAddress("0x1111111111111111111111111111111111111111");
const OWNER_KEY = getAddress("0x2222222222222222222222222222222222222222");
const AGENT_KEY = getAddress("0x3333333333333333333333333333333333333333");
const USDC = getAddress("0x0000000000000000000000000000000000001549");
const NOW = 1_800_000_000n;

const signerKey = generatePrivateKey();
const gatewaySigner = privateKeyToAccount(signerKey).address;

function stubReader(): AccountReader & { calls: string[] } {
  const calls: string[] = [];
  const signers: Record<number, SignerRecord> = {
    0: { key: OWNER_KEY, index: 7n, active: true, everExisted: true },
    1: { key: AGENT_KEY, index: 3n, active: true, everExisted: true },
    2: { key: zeroAddress, index: 5n, active: false, everExisted: true },
  };
  const rule: Rule = { token: USDC, perAction: 10n, perDay: 100n };
  return {
    calls,
    async signers(id) {
      calls.push(`signers(${id})`);
      return signers[id] ?? { key: zeroAddress, index: 0n, active: false, everExisted: false };
    },
    async policyOf(id) {
      calls.push(`policyOf(${id})`);
      return [rule, { token: zeroAddress, perAction: 1n, perDay: 2n }];
    },
    async spentOf(id, token) {
      calls.push(`spentOf(${id},${token})`);
      return token === USDC ? { amount: 40n, windowStart: NOW - 100n } : { amount: 9n, windowStart: NOW - 90000n };
    },
    async retired() {
      calls.push("retired()");
      return 42n;
    },
  };
}

function dnsEncode(name: string): Hex {
  const parts = name.split(".").map((l) => new TextEncoder().encode(l));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 1));
  let i = 0;
  for (const p of parts) {
    out[i++] = p.length;
    out.set(p, i);
    i += p.length;
  }
  return bytesToHex(out);
}

function resolveCall(name: string, inner: Hex): Hex {
  return encodeFunctionData({ abi: resolverServiceAbi, functionName: "resolve", args: [dnsEncode(name), inner] });
}

const addrCall = (name: string) => encodeFunctionData({ abi: recordsAbi, functionName: "addr", args: [namehash(name)] });
const addrCoinCall = (name: string, coin: bigint) =>
  encodeFunctionData({ abi: recordsAbi, functionName: "addr", args: [namehash(name), coin] });
const textCall = (name: string, key: string) =>
  encodeFunctionData({ abi: recordsAbi, functionName: "text", args: [namehash(name), key] });

const handler = createHandler({
  account: ACCOUNT,
  ensName: ENS_NAME,
  resolver: RESOLVER,
  signerKey,
  reader: stubReader(),
  now: () => NOW,
});

async function post(callData: Hex, sender: Address = RESOLVER): Promise<Response> {
  return handler(
    new Request("http://gateway.test/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: sender.toLowerCase(), data: callData }),
    }),
  );
}

/** Decodes the gateway response, checks expiry and signer, returns the record result. */
async function verified(res: Response, callData: Hex): Promise<Hex> {
  expect(res.status).toBe(200);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  const { data } = (await res.json()) as { data: Hex };
  const [result, expires, signature] = decodeAbiParameters(
    [{ type: "bytes" }, { type: "uint64" }, { type: "bytes" }],
    data,
  );
  expect(expires).toBe(NOW + EXPIRY_SECONDS);
  // Recomputed independently of the gateway: keccak256(hex"1900", resolver, expires, keccak256(callData), keccak256(result)).
  const hash = keccak256(
    encodePacked(
      ["bytes2", "address", "uint64", "bytes32", "bytes32"],
      ["0x1900", RESOLVER, expires, keccak256(callData), keccak256(result)],
    ),
  );
  expect(await recoverAddress({ hash, signature })).toBe(gatewaySigner);
  return result;
}

describe("gateway", () => {
  test("owner name resolves to the current owner key with a valid signature (POST)", async () => {
    const callData = resolveCall(`owner.${ENS_NAME}`, addrCall(`owner.${ENS_NAME}`));
    const result = await verified(await post(callData), callData);
    const [addr] = decodeAbiParameters([{ type: "address" }], result);
    expect(addr).toBe(OWNER_KEY);
  });

  test("GET form returns the same answer", async () => {
    const callData = resolveCall(`owner.${ENS_NAME}`, addrCall(`owner.${ENS_NAME}`));
    const res = await handler(new Request(`http://gateway.test/${RESOLVER.toLowerCase()}/${callData}.json`));
    const [addr] = decodeAbiParameters([{ type: "address" }], await verified(res, callData));
    expect(addr).toBe(OWNER_KEY);
  });

  test("bare name resolves to the account", async () => {
    const callData = resolveCall(ENS_NAME, addrCall(ENS_NAME));
    const result = await verified(await post(callData), callData);
    const [addr] = decodeAbiParameters([{ type: "address" }], result);
    expect(addr).toBe(ACCOUNT);
  });

  test("coin type 0x80000128 and 60 serve the agent key, other coins are empty", async () => {
    const name = `agent1.${ENS_NAME}`;
    for (const coin of [60n, 0x80000128n]) {
      const callData = resolveCall(name, addrCoinCall(name, coin));
      const [bytes] = decodeAbiParameters([{ type: "bytes" }], await verified(await post(callData), callData));
      expect(getAddress(bytes)).toBe(AGENT_KEY);
    }
    const callData = resolveCall(name, addrCoinCall(name, 0n));
    const [bytes] = decodeAbiParameters([{ type: "bytes" }], await verified(await post(callData), callData));
    expect(bytes).toBe("0x");
  });

  test("removed and unknown agents get an empty answer", async () => {
    for (const label of ["agent2", "agent9", "agent01", "bob"]) {
      const name = `${label}.${ENS_NAME}`;
      const callData = resolveCall(name, addrCall(name));
      const [addr] = decodeAbiParameters([{ type: "address" }], await verified(await post(callData), callData));
      expect(addr).toBe(zeroAddress);
      const textData = resolveCall(name, textCall(name, "key.index"));
      const [text] = decodeAbiParameters([{ type: "string" }], await verified(await post(textData), textData));
      expect(text).toBe("");
    }
  });

  test("text records", async () => {
    const cases: [string, string, string][] = [
      [`owner.${ENS_NAME}`, "key.index", "7"],
      [`owner.${ENS_NAME}`, "signer.id", "0"],
      [`agent1.${ENS_NAME}`, "signer.id", "1"],
      [`agent1.${ENS_NAME}`, "key.index", "3"],
      [`agent1.${ENS_NAME}`, "description", `Agent 1 of ${ENS_NAME}`],
      [
        `agent1.${ENS_NAME}`,
        "policy",
        `[{"token":"${USDC}","perAction":"10","perDay":"100"},{"token":"${zeroAddress}","perAction":"1","perDay":"2"}]`,
      ],
      [
        `agent1.${ENS_NAME}`,
        "spent",
        `[{"token":"${USDC}","amount":"40","windowStart":"${NOW - 100n}"},{"token":"${zeroAddress}","amount":"0","windowStart":"${NOW - 90000n}"}]`,
      ],
      [ENS_NAME, "key.retired", "42"],
      [ENS_NAME, "url", `https://hashscan.io/testnet/contract/${ACCOUNT}`],
    ];
    for (const [name, key, want] of cases) {
      const callData = resolveCall(name, textCall(name, key));
      const [text] = decodeAbiParameters([{ type: "string" }], await verified(await post(callData), callData));
      expect(text).toBe(want);
    }
  });

  test("rejects a sender that is not the configured resolver with 404 and a JSON message", async () => {
    // ERC-3668: "404 if the `sender` address is not supported by this gateway".
    const callData = resolveCall(`owner.${ENS_NAME}`, addrCall(`owner.${ENS_NAME}`));
    const other = getAddress("0x4444444444444444444444444444444444444444");
    for (const res of [
      await post(callData, other),
      await handler(new Request(`http://gateway.test/${other.toLowerCase()}/${callData}.json`)),
    ]) {
      expect(res.status).toBe(404);
      expect(res.headers.get("Content-Type")).toBe("application/json");
      const body = (await res.json()) as { message: unknown };
      expect(typeof body.message).toBe("string");
    }
  });

  test("answers what OffchainResolver.resolveWithProof verifies", async () => {
    // OffchainResolver.resolve: callData = abi.encodeWithSelector(IResolverService.resolve.selector, name, data),
    // extraData = abi.encode(callData, address(this)).
    const name = `agent1.${ENS_NAME}`;
    const callData = resolveCall(name, textCall(name, "key.index"));
    expect(callData.slice(0, 10)).toBe("0x9061b923");
    const extraData = encodeAbiParameters([{ type: "bytes" }, { type: "address" }], [callData, RESOLVER]);
    // GET under a path prefix, as a template "https://host/gateway/{sender}/{data}.json" produces.
    const res = await handler(new Request(`http://gateway.test/gateway/${RESOLVER.toLowerCase()}/${callData}.json`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    const { data } = (await res.json()) as { data: Hex };
    // SignatureVerifier.verify: abi.decode(response, (bytes, uint64, bytes)) and abi.decode(extraData, (bytes, address)).
    const [result, expires, sig] = decodeAbiParameters([{ type: "bytes" }, { type: "uint64" }, { type: "bytes" }], data);
    const [request, sender] = decodeAbiParameters([{ type: "bytes" }, { type: "address" }], extraData);
    const hash = keccak256(
      encodePacked(
        ["bytes2", "address", "uint64", "bytes32", "bytes32"],
        ["0x1900", sender, expires, keccak256(request), keccak256(result)],
      ),
    );
    // OpenZeppelin 5 ECDSA.recover takes only a 65 byte (r, s, v) signature.
    expect((sig.length - 2) / 2).toBe(65);
    expect(await recoverAddress({ hash, signature: sig })).toBe(gatewaySigner);
    const [text] = decodeAbiParameters([{ type: "string" }], result);
    expect(text).toBe("3");
  });

  test("rejects a malformed DNS encoded name", async () => {
    const inner = addrCall(ENS_NAME);
    for (const bad of ["0x0561" as Hex, "0x03616263" as Hex]) {
      const callData = encodeFunctionData({ abi: resolverServiceAbi, functionName: "resolve", args: [bad, inner] });
      expect((await post(callData)).status).toBe(400);
    }
  });

  test("rejects an unsupported record selector", async () => {
    const callData = resolveCall(ENS_NAME, "0xbc1c58d1" as Hex);
    expect((await post(callData)).status).toBe(400);
  });

  test("answers CORS preflight", async () => {
    const res = await handler(new Request("http://gateway.test/", { method: "OPTIONS" }));
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});
