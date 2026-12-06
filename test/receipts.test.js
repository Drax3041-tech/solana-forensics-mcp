import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleRequest } from "../src/index.js";
import { DEFAULTS, USDC_ATA_RENT_DISCLOSURE } from "../src/config.js";
import { decodeBase64Json, encodeBase64Json, sha256Hex } from "../src/payments.js";
import { buildPaymentFixturePack, evaluatePaymentReceipt } from "../src/receipts.js";
import { isValidSolanaAddress, isValidSolanaSignature } from "../src/solana.js";

function createMockKv() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, opts = {}) {
      if (opts.expirationTtl !== undefined && opts.expirationTtl < 60) {
        throw new Error(`KV expirationTtl must be >= 60, got ${opts.expirationTtl}`);
      }
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeEnv() {
  return {
    FORENSICS_PAYMENT_REPLAY_KV: createMockKv(),
    FORENSICS_API_KEYS_KV: createMockKv(),
    FORENSICS_RPC_CACHE_KV: createMockKv(),
  };
}

const ORIGIN = "https://solana-forensics-mcp.example.workers.dev";
const WALLET = DEFAULTS.settlementWallet;
const USDT_MINT = DEFAULTS.usdtMint;
const USDC_MINT = DEFAULTS.usdcMint;
const REF_KEY = "DeXterR2kQm8AvRHnNPatWkE46TfAcMeBDjb6FySoAb8";
const OTHER_WALLET = "DRXA1H9SjZPyPCEeuAWpfwk8GqVW6dZsKFAtdfpFwApX";
const SENDER = "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk";

const SIG_REDEEM_2USD = "2" + "3".repeat(87);
const SIG_VALID_SOL = "2" + "2".repeat(87);
const SIG_VALID_USDT = "2" + "4".repeat(87);
const SIG_UNDERPAY = "2" + "5".repeat(87);
const SIG_WRONG_RECIPIENT = "2" + "6".repeat(87);
const SIG_WRONG_MINT = "2" + "7".repeat(87);
const SIG_FAILED = "2" + "8".repeat(87);
const SIG_UNFINALIZED = "2" + "9".repeat(87);
const SIG_MISSING_REF = "2" + "A".repeat(87);
const SIG_RPC_DOWN = "2" + "B".repeat(87);

function createReceiptMockFetch({ usdcAtaInitialized = false, rpcDown = false } = {}) {
  return async (url, init = {}) => {
    const urlStr = String(url);

    if (urlStr.includes("facilitator.payai.network/supported")) {
      return new Response(
        JSON.stringify({
          kinds: [
            {
              x402Version: 2,
              scheme: "exact",
              network: DEFAULTS.solanaNetworkCaip2,
              extra: { feePayer: DEFAULTS.fallbackPayAiFeePayer },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (urlStr.includes("facilitator.payai.network/verify")) {
      return new Response(JSON.stringify({ isValid: true, payer: SENDER }), { status: 200 });
    }

    if (urlStr.includes("facilitator.payai.network/settle")) {
      return new Response(
        JSON.stringify({
          success: true,
          transaction: "C".repeat(88),
          network: DEFAULTS.solanaNetworkCaip2,
          payer: SENDER,
        }),
        { status: 200 }
      );
    }

    if (urlStr.includes("api.coinbase.com/v2/prices/SOL-USD/spot")) {
      return new Response(JSON.stringify({ data: { amount: "200" } }), { status: 200 });
    }

    const rpc = JSON.parse(init.body || "{}");
    if (rpc.method === "getAccountInfo" && rpc.params[0] === DEFAULTS.usdcAta) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            value: usdcAtaInitialized
              ? { owner: DEFAULTS.splTokenProgram, data: { parsed: { type: "account" } } }
              : null,
          },
        }),
        { status: 200 }
      );
    }

    if (rpc.method === "getTransaction") {
      const sig = rpc.params[0];
      if (rpcDown || sig === SIG_RPC_DOWN) {
        return new Response("upstream rpc down", { status: 503 });
      }

      if (sig === SIG_REDEEM_2USD) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476574100,
              blockTime: 1796213100,
              transaction: {
                message: {
                  accountKeys: [{ pubkey: SENDER }, { pubkey: DEFAULTS.usdtAta }],
                  instructions: [],
                },
              },
              meta: {
                err: null,
                preBalances: [50000000, 2039280],
                postBalances: [49995000, 2039280],
                preTokenBalances: [
                  { accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "1000000", decimals: 6 } },
                ],
                postTokenBalances: [
                  { accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "3000000", decimals: 6 } },
                ],
              },
            },
          }),
          { status: 200 }
        );
      }

      if (sig === SIG_VALID_SOL) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476574101,
              blockTime: 1796213101,
              transaction: {
                message: {
                  accountKeys: [
                    { pubkey: SENDER },
                    { pubkey: WALLET },
                    { pubkey: REF_KEY },
                    { pubkey: DEFAULTS.systemProgram },
                  ],
                  instructions: [
                    {
                      program: "system",
                      programId: DEFAULTS.systemProgram,
                      parsed: { type: "transfer", info: { source: SENDER, destination: WALLET, lamports: 15000000 } },
                    },
                  ],
                },
              },
              meta: {
                err: null,
                preBalances: [500000000, 56025790, 0, 1],
                postBalances: [484995000, 71025790, 0, 1],
                preTokenBalances: [],
                postTokenBalances: [],
              },
            },
          }),
          { status: 200 }
        );
      }

      if (sig === SIG_VALID_USDT) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476574102,
              blockTime: 1796213102,
              transaction: {
                message: {
                  accountKeys: [
                    { pubkey: SENDER },
                    { pubkey: DEFAULTS.usdtAta },
                    { pubkey: REF_KEY },
                    { pubkey: DEFAULTS.splTokenProgram },
                  ],
                  instructions: [
                    {
                      program: "spl-token",
                      programId: DEFAULTS.splTokenProgram,
                      parsed: {
                        type: "transferChecked",
                        info: { destination: DEFAULTS.usdtAta, mint: USDT_MINT, tokenAmount: { amount: "2000000", decimals: 6 } },
                      },
                    },
                  ],
                },
              },
              meta: {
                err: null,
                preBalances: [50000000, 2039280, 0, 1],
                postBalances: [49995000, 2039280, 0, 1],
                preTokenBalances: [
                  { accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "0", decimals: 6 } },
                ],
                postTokenBalances: [
                  { accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "2000000", decimals: 6 } },
                ],
              },
            },
          }),
          { status: 200 }
        );
      }

      if (sig === SIG_UNDERPAY) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476574103,
              blockTime: 1796213103,
              transaction: {
                message: {
                  accountKeys: [{ pubkey: SENDER }, { pubkey: DEFAULTS.usdtAta }, { pubkey: REF_KEY }, { pubkey: DEFAULTS.splTokenProgram }],
                  instructions: [{ program: "spl-token", programId: DEFAULTS.splTokenProgram, parsed: { type: "transferChecked", info: { destination: DEFAULTS.usdtAta, mint: USDT_MINT } } }],
                },
              },
              meta: {
                err: null,
                preBalances: [50000000, 2039280, 0, 1],
                postBalances: [49995000, 2039280, 0, 1],
                preTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "0", decimals: 6 } }],
                postTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "1500000", decimals: 6 } }],
              },
            },
          }),
          { status: 200 }
        );
      }

      if (sig === SIG_WRONG_RECIPIENT) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476574104,
              blockTime: 1796213104,
              transaction: {
                message: {
                  accountKeys: [{ pubkey: SENDER }, { pubkey: DEFAULTS.defaultPreviewMint }, { pubkey: REF_KEY }, { pubkey: DEFAULTS.splTokenProgram }],
                  instructions: [{ program: "spl-token", programId: DEFAULTS.splTokenProgram, parsed: { type: "transferChecked", info: { destination: DEFAULTS.defaultPreviewMint, mint: USDT_MINT } } }],
                },
              },
              meta: {
                err: null,
                preBalances: [50000000, 2039280, 0, 1],
                postBalances: [49995000, 2039280, 0, 1],
                preTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: OTHER_WALLET, uiTokenAmount: { amount: "0", decimals: 6 } }],
                postTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: OTHER_WALLET, uiTokenAmount: { amount: "2000000", decimals: 6 } }],
              },
            },
          }),
          { status: 200 }
        );
      }

      if (sig === SIG_WRONG_MINT) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476574105,
              blockTime: 1796213105,
              transaction: {
                message: {
                  accountKeys: [{ pubkey: SENDER }, { pubkey: DEFAULTS.usdcAta }, { pubkey: REF_KEY }, { pubkey: DEFAULTS.splTokenProgram }],
                  instructions: [{ program: "spl-token", programId: DEFAULTS.splTokenProgram, parsed: { type: "transferChecked", info: { destination: DEFAULTS.usdcAta, mint: USDC_MINT } } }],
                },
              },
              meta: {
                err: null,
                preBalances: [50000000, 1488440, 0, 1],
                postBalances: [49995000, 1488440, 0, 1],
                preTokenBalances: [],
                postTokenBalances: [{ accountIndex: 1, mint: USDC_MINT, owner: WALLET, uiTokenAmount: { amount: "2000000", decimals: 6 } }],
              },
            },
          }),
          { status: 200 }
        );
      }

      if (sig === SIG_FAILED) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { slot: 476574106, blockTime: 1796213106, transaction: { message: { accountKeys: [] } }, meta: { err: { InstructionError: [0, "Custom"] } } },
          }),
          { status: 200 }
        );
      }

      if (sig === SIG_UNFINALIZED) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
      }

      if (sig === SIG_MISSING_REF) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476574107,
              blockTime: 1796213107,
              transaction: {
                message: {
                  accountKeys: [{ pubkey: SENDER }, { pubkey: DEFAULTS.usdtAta }, { pubkey: DEFAULTS.splTokenProgram }],
                  instructions: [{ program: "spl-token", programId: DEFAULTS.splTokenProgram, parsed: { type: "transferChecked", info: { destination: DEFAULTS.usdtAta, mint: USDT_MINT } } }],
                },
              },
              meta: {
                err: null,
                preBalances: [50000000, 2039280, 1],
                postBalances: [49995000, 2039280, 1],
                preTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "0", decimals: 6 } }],
                postTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "2000000", decimals: 6 } }],
              },
            },
          }),
          { status: 200 }
        );
      }
    }

    return new Response(JSON.stringify({ error: "unexpected mock fetch" }), { status: 500 });
  };
}

test("GET /v1/payment-receipts/sample returns schema + reconciliation snippet without leaking paid fixtures", async () => {
  const env = makeEnv();
  const res = await handleRequest(new Request(`${ORIGIN}/v1/payment-receipts/sample`), env, null, createReceiptMockFetch());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mode, "payment_receipt_sample");
  assert.equal(body.service_version, "1.2.0");
  assert.equal(body.sample_receipt.status, "verified");
  assert.equal(body.sample_receipt.attestation_grade, true);
  assert.equal(isValidSolanaSignature(body.sample_receipt.signature), true);
  assert.ok(body.schema && Array.isArray(body.schema.required));
  assert.ok(body.reconciliation_snippet_js.includes("/v1/payment-receipts/check"));
  assert.equal(body.usdc_ata_disclosure, USDC_ATA_RENT_DISCLOSURE);
  // Fail-closed: zero fixture cases or verifier harness leaked on free sample
  assert.equal(body.cases, undefined);
  assert.equal(body.jsonl, undefined);
  assert.equal(body.verifier_harness_js, undefined);
  assert.ok(!JSON.stringify(body).includes("case_01_valid_sol_with_reference"));
});

test("GET /v1/payment-receipts/check enforces 402 unpaid and accurately classifies all outcomes including 503 rpc_unavailable", async () => {
  const env = makeEnv();
  const mockFetch = createReceiptMockFetch();

  // 1. Unpaid request (including short probe signature) -> HTTP 402 with USDT-only x402 header
  const unpaid = await handleRequest(
    new Request(`${ORIGIN}/v1/payment-receipts/check?signature=5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp&recipient=${WALLET}`),
    env,
    null,
    mockFetch
  );
  assert.equal(unpaid.status, 402);
  const decoded = decodeBase64Json(unpaid.headers.get("PAYMENT-REQUIRED"));
  assert.equal(decoded.x402Version, 2);
  assert.equal(decoded.accepts.length, 1);
  assert.equal(decoded.accepts[0].asset, USDT_MINT);
  assert.equal(decoded.accepts[0].amount, "10000");

  // Redeem $2 receipt_kit pack -> 100 calls + fixture pack access
  const redeemRes = await handleRequest(
    new Request(`${ORIGIN}/v1/keys/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txSignature: SIG_REDEEM_2USD, pack: "receipt_kit" }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(redeemRes.status, 201);
  const redeemData = await redeemRes.json();
  assert.equal(redeemData.pack.id, "receipt_kit");
  assert.equal(redeemData.pack.callsTotal, 100);
  assert.equal(redeemData.pack.includesFixturePack, true);
  const apiKey = redeemData.apiKey;

  const check = (qs) =>
    handleRequest(
      new Request(`${ORIGIN}/v1/payment-receipts/check?${new URLSearchParams(qs)}`, {
        headers: { "X-API-Key": apiKey },
      }),
      env,
      null,
      mockFetch
    );

  // 2. Verified WITH reference -> attestation_grade: true
  const rWithRef = await check({ signature: SIG_VALID_SOL, recipient: WALLET, amount_atomic: "15000000", reference: REF_KEY });
  assert.equal(rWithRef.status, 200);
  const bWithRef = await rWithRef.json();
  assert.equal(bWithRef.status, "verified");
  assert.equal(bWithRef.attestation_grade, true);
  assert.equal(bWithRef.reference_verified, true);
  assert.deepEqual(bWithRef.mismatch_reasons, []);

  // 3. Verified WITHOUT reference -> attestation_grade: false
  const rNoRef = await check({ signature: SIG_VALID_SOL, recipient: WALLET, amount_atomic: "15000000" });
  assert.equal(rNoRef.status, 200);
  const bNoRef = await rNoRef.json();
  assert.equal(bNoRef.status, "verified");
  assert.equal(bNoRef.attestation_grade, false);
  assert.equal(bNoRef.reference_verified, null);

  // 4. Mismatch: underpayment
  const rUnder = await check({ signature: SIG_UNDERPAY, recipient: WALLET, mint: USDT_MINT, amount_atomic: "2000000", reference: REF_KEY });
  assert.equal(rUnder.status, 200);
  const bUnder = await rUnder.json();
  assert.equal(bUnder.status, "mismatch");
  assert.equal(bUnder.attestation_grade, false);
  assert.deepEqual(bUnder.mismatch_reasons, ["underpayment"]);

  // 5. Mismatch: wrong_recipient
  const rWrongRec = await check({ signature: SIG_WRONG_RECIPIENT, recipient: WALLET, mint: USDT_MINT, amount_atomic: "2000000", reference: REF_KEY });
  assert.equal(rWrongRec.status, 200);
  const bWrongRec = await rWrongRec.json();
  assert.equal(bWrongRec.status, "mismatch");
  assert.deepEqual(bWrongRec.mismatch_reasons, ["wrong_recipient"]);

  // 6. Mismatch: wrong_mint
  const rWrongMint = await check({ signature: SIG_WRONG_MINT, recipient: WALLET, mint: USDT_MINT, amount_atomic: "2000000", reference: REF_KEY });
  assert.equal(rWrongMint.status, 200);
  const bWrongMint = await rWrongMint.json();
  assert.equal(bWrongMint.status, "mismatch");
  assert.deepEqual(bWrongMint.mismatch_reasons, ["wrong_mint"]);

  // 7. Mismatch: missing_reference
  const rMissRef = await check({ signature: SIG_MISSING_REF, recipient: WALLET, mint: USDT_MINT, amount_atomic: "2000000", reference: REF_KEY });
  assert.equal(rMissRef.status, 200);
  const bMissRef = await rMissRef.json();
  assert.equal(bMissRef.status, "mismatch");
  assert.equal(bMissRef.attestation_grade, false);
  assert.deepEqual(bMissRef.mismatch_reasons, ["missing_reference"]);

  // 8. failed_on_chain
  const rFailed = await check({ signature: SIG_FAILED, recipient: WALLET, mint: USDT_MINT });
  assert.equal(rFailed.status, 200);
  assert.equal((await rFailed.json()).status, "failed_on_chain");

  // 9. not_found_or_unfinalized
  const rUnfin = await check({ signature: SIG_UNFINALIZED, recipient: WALLET, mint: USDT_MINT });
  assert.equal(rUnfin.status, 200);
  assert.equal((await rUnfin.json()).status, "not_found_or_unfinalized");

  // 10. rpc_unavailable -> HTTP 503 (NEVER false mismatch!)
  const rRpcDown = await check({ signature: SIG_RPC_DOWN, recipient: WALLET, mint: USDT_MINT });
  assert.equal(rRpcDown.status, 503);
  const bRpcDown = await rRpcDown.json();
  assert.equal(bRpcDown.status, "rpc_unavailable");
  assert.equal(bRpcDown.attestation_grade, false);
  assert.deepEqual(bRpcDown.mismatch_reasons, []);
});

test("GET /v1/payment-receipts/fixtures is fail-closed when unpaid, unlocks with $2 receipt_kit key, has valid SHA-256 manifest, and verifier harness passes all 12 cases", async () => {
  const env = makeEnv();
  const mockFetch = createReceiptMockFetch();

  // 1. Unpaid -> 402 with ZERO fixture cases leaked
  const unpaid = await handleRequest(new Request(`${ORIGIN}/v1/payment-receipts/fixtures?version=1`), env, null, mockFetch);
  assert.equal(unpaid.status, 402);
  const unpaidText = await unpaid.text();
  assert.ok(!unpaidText.includes("case_01_valid_sol_with_reference"));
  assert.ok(!unpaidText.includes("verifyFixtureCase"));
  const decoded = decodeBase64Json(unpaid.headers.get("PAYMENT-REQUIRED"));
  assert.equal(decoded.accepts.length, 1);
  assert.equal(decoded.accepts[0].asset, USDT_MINT);
  assert.equal(decoded.accepts[0].amount, "2000000");

  // 2. Redeem $2 receipt_kit pack and unlock fixtures
  const redeemRes = await handleRequest(
    new Request(`${ORIGIN}/v1/keys/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txSignature: SIG_REDEEM_2USD, pack: "receipt_kit" }),
    }),
    env,
    null,
    mockFetch
  );
  const { apiKey } = await redeemRes.json();

  const paid = await handleRequest(
    new Request(`${ORIGIN}/v1/payment-receipts/fixtures?version=1`, { headers: { "X-API-Key": apiKey } }),
    env,
    null,
    mockFetch
  );
  assert.equal(paid.status, 200);
  // Fixture pack download included in receipt_kit preserves the 100 live API credits!
  assert.equal(paid.headers.get("x-credits-remaining"), "100");
  const pack = await paid.json();
  assert.equal(pack.case_count, 12);
  assert.equal(pack.cases.length, 12);
  assert.equal(pack.manifest.cases.length, 12);

  // Verify every fixture signature and recipient/reference is valid base58
  for (const c of pack.cases) {
    assert.equal(isValidSolanaSignature(c.expected.signature), true, `${c.id} signature`);
    assert.equal(isValidSolanaAddress(c.expected.recipient), true, `${c.id} recipient`);
    if (c.expected.mint) assert.equal(isValidSolanaAddress(c.expected.mint), true, `${c.id} mint`);
    if (c.expected.reference) assert.equal(isValidSolanaAddress(c.expected.reference), true, `${c.id} reference`);
  }

  // Verify SHA-256 manifest digests match exact payload bytes
  assert.equal(await sha256Hex(pack.jsonl), pack.manifest.jsonl_sha256);
  assert.equal(await sha256Hex(pack.verifier_harness_js), pack.manifest.verifier_sha256);
  const lines = pack.jsonl.trim().split("\n");
  assert.equal(lines.length, 12);
  for (let i = 0; i < 12; i += 1) {
    assert.equal(await sha256Hex(lines[i]), pack.manifest.cases[i].sha256);
  }

  // Verify evaluator matches all 11 non-replay cases directly
  for (const fx of pack.cases) {
    if (fx.prior_redeemed_signatures.length > 0) continue;
    const res = evaluatePaymentReceipt({ tx: fx.rpc_response, expected: fx.expected });
    assert.equal(res.status, fx.expected_outcome.status, fx.id);
    assert.equal(res.attestation_grade, fx.expected_outcome.attestation_grade, fx.id);
    assert.deepEqual(res.mismatch_reasons, fx.expected_outcome.mismatch_reasons, fx.id);
    if (fx.expected_outcome.transfer_count !== undefined) {
      assert.equal(res.observed.transfer_count, fx.expected_outcome.transfer_count, fx.id);
    }
    if (fx.expected_outcome.ata_created !== undefined) {
      assert.equal(res.observed.ata_created, fx.expected_outcome.ata_created, fx.id);
    }
  }

  // Execute the embedded verifier_harness_js directly in Node against the JSONL!
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-fixtures-"));
  try {
    const jsonlPath = path.join(tmpDir, "fixtures.jsonl");
    const verifierPath = path.join(tmpDir, "verify_fixtures.mjs");
    fs.writeFileSync(jsonlPath, pack.jsonl, "utf8");
    fs.writeFileSync(verifierPath, pack.verifier_harness_js, "utf8");
    const stdout = execFileSync(process.execPath, [verifierPath, jsonlPath], { encoding: "utf8" });
    assert.match(stdout, /PASS 12\/12/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MCP tools/list exposes all 9 tools and tools/call handles payment_receipt_sample, check_solana_payment_receipt, and get_payment_fixture_pack", async () => {
  const env = makeEnv();
  const mockFetch = createReceiptMockFetch();
  const callMcp = (body, headers = {}) =>
    handleRequest(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      env,
      null,
      mockFetch
    );

  // 1. tools/list -> 7 tools
  const listJson = await (await callMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
  const toolNames = listJson.result.tools.map((t) => t.name);
  assert.equal(toolNames.length, 9);
  assert.ok(toolNames.includes("payment_receipt_sample"));
  assert.ok(toolNames.includes("check_solana_payment_receipt"));
  assert.ok(toolNames.includes("get_payment_fixture_pack"));

  // 2. payment_receipt_sample (free)
  const sampleJson = await (
    await callMcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "payment_receipt_sample", arguments: {} } })
  ).json();
  assert.equal(sampleJson.result.isError, false);
  assert.equal(sampleJson.result.structuredContent.mode, "payment_receipt_sample");

  // 3. get_payment_fixture_pack unpaid -> x402 challenge, zero leaked fixtures
  const unpaidFxJson = await (
    await callMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_payment_fixture_pack", arguments: { version: "1" } } })
  ).json();
  assert.equal(unpaidFxJson.result.isError, true);
  assert.equal(unpaidFxJson.result.structuredContent.x402Version, 2);
  assert.equal(unpaidFxJson.result.structuredContent.accepts[0].amount, "2000000");
  assert.ok(!JSON.stringify(unpaidFxJson).includes("case_01_valid_sol_with_reference"));

  // 4. Paid check_solana_payment_receipt via x402 _meta
  const paidCheckJson = await (
    await callMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "check_solana_payment_receipt",
        arguments: { signature: SIG_VALID_USDT, recipient: WALLET, mint: USDT_MINT, amount_atomic: "2000000", reference: REF_KEY },
        _meta: {
          "x402/payment": {
            x402Version: 2,
            accepted: { scheme: "exact", network: DEFAULTS.solanaNetworkCaip2, asset: USDT_MINT, payTo: WALLET },
            payload: { transaction: "mcp_signed_check_usdt" },
          },
        },
      },
    })
  ).json();
  assert.equal(paidCheckJson.result.isError, false);
  assert.equal(paidCheckJson.result.structuredContent.status, "verified");
  assert.equal(paidCheckJson.result.structuredContent.attestation_grade, true);
  assert.equal(paidCheckJson.result._meta["x402/payment-response"].success, true);

  // 5. Paid get_payment_fixture_pack via x402 _meta -> returns all 12 cases
  const paidFxJson = await (
    await callMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "get_payment_fixture_pack",
        arguments: { version: "1" },
        _meta: {
          "x402/payment": {
            x402Version: 2,
            accepted: { scheme: "exact", network: DEFAULTS.solanaNetworkCaip2, asset: USDT_MINT, payTo: WALLET },
            payload: { transaction: "mcp_signed_fixtures_usdt" },
          },
        },
      },
    })
  ).json();
  assert.equal(paidFxJson.result.isError, false);
  assert.equal(paidFxJson.result.structuredContent.case_count, 12);

  // 6. Discovery surfaces reflect v1.2.0, OpenAPI 3.1.0, Bazaar metadata, and honest disclosure
  const openapi = await (await handleRequest(new Request(`${ORIGIN}/openapi.json`), env, null, mockFetch)).json();
  assert.equal(openapi.info.version, "1.2.0");
  assert.ok(openapi.paths["/v1/payment-receipts/sample"]);
  assert.ok(openapi.paths["/v1/payment-receipts/check"].get["x-payment-info"]);
  assert.ok(openapi.paths["/v1/payment-receipts/fixtures"].get["x-payment-info"]);

  const x402 = await (await handleRequest(new Request(`${ORIGIN}/.well-known/x402.json`), env, null, mockFetch)).json();
  assert.equal(x402.version, "1.2.0");
  const checkRes = x402.resources.find((r) => r.url.endsWith("/v1/payment-receipts/check"));
  const fxRes = x402.resources.find((r) => r.url.endsWith("/v1/payment-receipts/fixtures"));
  assert.ok(checkRes?.extensions?.bazaar?.info?.input?.queryParams?.signature);
  assert.ok(fxRes?.extensions?.bazaar?.info?.input?.queryParams?.version === "1");
  assert.deepEqual(checkRes.assets, [USDT_MINT]);

  const llmsTxt = await (await handleRequest(new Request(`${ORIGIN}/llms.txt`), env, null, mockFetch)).text();
  assert.ok(llmsTxt.includes("v1.2.0"));
  assert.ok(llmsTxt.includes("payment_receipt_sample"));
  assert.ok(llmsTxt.includes("check_solana_payment_receipt"));
  assert.ok(llmsTxt.includes("get_payment_fixture_pack"));
  assert.ok(llmsTxt.includes("0.00149 SOL"));
});


test("finalized receipt falls back when the primary RPC has pruned the transaction", async () => {
  const { checkPaymentReceipt } = await import("../src/receipts.js");
  const calls = [];
  const mock = createReceiptMockFetch();
  const urls = DEFAULTS.solanaRpcUrls;
  const result = await checkPaymentReceipt({
    signature: SIG_VALID_USDT, recipient: WALLET, mint: USDT_MINT, amount_atomic: "2000000",
  }, {
    fetchImpl: async (url, options) => {
      calls.push(url);
      if (url === urls[0]) return Response.json({ jsonrpc: "2.0", id: 1, result: null });
      return mock(url, options);
    },
  });
  assert.deepEqual(calls, urls);
  assert.equal(result.receipt.status, "verified");
  assert.equal(result.receipt.attestation_grade, false);
});
