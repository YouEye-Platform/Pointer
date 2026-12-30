import { afterEach, beforeAll, expect, test } from "bun:test";
import { exportJWK, generateKeyPair, jwtVerify, SignJWT, type JWK } from "jose";
import { createPlatformKeys } from "./auth";

type Signer = { kid: string; key: CryptoKey; jwk: JWK };
let a: Signer, b: Signer, c: Signer;
let served: Signer[] = [];
let mode: "answer" | "stall" | "refuse" = "answer";
let reads = 0;
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  [a, b, c] = await Promise.all(["a", "b", "c"].map(async kid => {
    const pair = await generateKeyPair("RS256");
    return { kid, key: pair.privateKey, jwk: { ...await exportJWK(pair.publicKey), kid, alg: "RS256", use: "sig" } };
  })) as [Signer, Signer, Signer];
});
afterEach(() => { server?.stop(true); server = undefined; });

/** Keys as after Pointer's start: read once by the warm-up, no request yet, and well inside the cooldown. */
async function warmed() {
  served = [a]; mode = "answer"; reads = 0;
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
    reads++;
    if (mode === "refuse") return new Response(null, { status: 503 });
    if (mode === "stall") await Bun.sleep(1_000);
    return Response.json({ keys: served.map(signer => signer.jwk) });
  } });
  const keys = createPlatformKeys({ jwksUrl: `http://127.0.0.1:${server.port}/jwks`, jwksCooldownSeconds: 60, jwksCacheSeconds: 600, timeoutMs: 150 });
  keys.warm();
  for (let attempt = 0; !reads && attempt < 200; attempt++) await Bun.sleep(5);
  await Bun.sleep(30);
  expect(reads).toBe(1);
  return async (signer: Signer) => {
    const token = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: signer.kid }).sign(signer.key);
    return jwtVerify(token, keys.get).then(() => "accepted", error => (error as { reason?: string }).reason ?? String(error));
  };
}

test("a key miss whose reload times out is a failed key read, not a refused signature", async () => {
  const check = await warmed();
  served = [b]; mode = "stall";
  // Requests at the same moment share the reloads and get the same answer.
  expect(await Promise.all([check(b), check(b)])).toEqual(["key_fetch_timeout", "key_fetch_timeout"]);
  expect(reads).toBe(3);
  mode = "answer";
  expect(await check(b)).toBe("accepted");
  // The keys were read: a key they do not hold is refused, without another read inside the cooldown.
  const before = reads;
  expect(await check(c)).toBe("signature");
  expect(reads).toBe(before);
});

test("a request with the old key during the failed reload does not turn the new key into a refusal", async () => {
  const check = await warmed();
  served = [a, b]; mode = "stall";
  const waiting = check(b);
  await Bun.sleep(40);
  expect(await check(a)).toBe("accepted");
  expect(await waiting).toBe("key_fetch_timeout");
  mode = "answer";
  expect(await check(b)).toBe("accepted");
});

test("a reload the endpoint refuses is a failed key read too", async () => {
  const check = await warmed();
  served = [b]; mode = "refuse";
  expect(await check(b)).toBe("key_fetch_failed");
  mode = "answer";
  expect(await check(b)).toBe("accepted");
});

test("an unknown key after a good reload stays a refused signature", async () => {
  const check = await warmed();
  expect(await check(c)).toBe("signature");
  expect(reads).toBe(2);
  expect(await check(c)).toBe("signature");
  expect(reads).toBe(2);
});
