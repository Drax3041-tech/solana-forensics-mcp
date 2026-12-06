import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/index.js";
import { DEFAULTS } from "../src/config.js";
import { decodeBase64Json, encodeBase64Json } from "../src/payments.js";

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

const PYUSD_MINT = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const USDC_MINT = DEFAULTS.usdcMint;
const USDT_MINT = DEFAULTS.usdtMint;
const WALLET = DEFAULTS.settlementWallet;
const SIG_SOL = "2".repeat(88);
const SIG_USDT = "3".repeat(88);
const SIG_USDC = "4".repeat(88);
const SIG_FAILED = "6".repeat(88);

function createMockFetch({ usdcAtaInitialized = false, settleOk = true, solPrice = 200 } = {}) {
  return async (url, init = {}) => {
    const urlStr = String(url);

    // PayAI /supported
    if (urlStr.includes("facilitator.payai.network/supported")) {
      return new Response(
        JSON.stringify({
          kinds: [
            {
              x402Version: 2,
              scheme: "exact",
              network: DEFAULTS.solanaNetworkCaip2,
              extra: { feePayer: DEFAULTS.fallbackPayAiFeePayer, recentBlockhash: "Hash123" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    // PayAI /verify
    if (urlStr.includes("facilitator.payai.network/verify")) {
      return new Response(
        JSON.stringify({ isValid: settleOk, payer: "BuyerWallet111111111111111111111111111111111", invalidReason: settleOk ? undefined : "invalid_sig" }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    // PayAI /settle
    if (urlStr.includes("facilitator.payai.network/settle")) {
      return new Response(
        JSON.stringify({
          success: settleOk,
          transaction: "7".repeat(88),
          network: DEFAULTS.solanaNetworkCaip2,
          payer: "BuyerWallet111111111111111111111111111111111",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    // Coinbase SOL price
    if (urlStr.includes("api.coinbase.com/v2/prices/SOL-USD/spot")) {
      return new Response(JSON.stringify({ data: { amount: String(solPrice) } }), { status: 200 });
    }

    // Solana RPC
    const rpc = JSON.parse(init.body || "{}");
    if (rpc.method === "getAccountInfo") {
      const addr = rpc.params[0];
      if (addr === DEFAULTS.usdcAta) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              value: usdcAtaInitialized
                ? { owner: DEFAULTS.splTokenProgram, data: { parsed: { type: "account", info: { mint: USDC_MINT, owner: WALLET } } } }
                : null,
            },
          }),
          { status: 200 }
        );
      }
      if (addr === PYUSD_MINT) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 600000 },
              value: {
                owner: DEFAULTS.token2022Program,
                lamports: 2078412094,
                space: 866,
                data: {
                  program: "spl-token-2022",
                  parsed: {
                    type: "mint",
                    info: {
                      decimals: 6,
                      isInitialized: true,
                      mintAuthority: "DRXA1H9SjZPyPCEeuAWpfwk8GqVW6dZsKFAtdfpFwApX",
                      freezeAuthority: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk",
                      supply: "712183307521149",
                      extensions: [
                        { extension: "permanentDelegate", state: { delegate: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk" } },
                        { extension: "transferHook", state: { authority: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk", programId: null } },
                        { extension: "tokenMetadata", state: { name: "PayPal USD", symbol: "PYUSD", uri: "https://paxos.com", updateAuthority: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk" } },
                      ],
                    },
                  },
                },
              },
            },
          }),
          { status: 200 }
        );
      }
      if (addr === WALLET) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { value: { executable: false, owner: DEFAULTS.systemProgram, lamports: 56025790, space: 0 } },
          }),
          { status: 200 }
        );
      }
    }

    if (rpc.method === "getTokenLargestAccounts") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: [{ address: "HolderA", amount: "100000000000000", uiAmountString: "100000000" }] },
        }),
        { status: 200 }
      );
    }
    if (rpc.method === "getSignaturesForAddress") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: [] }),
        { status: 200 }
      );
    }
    if (rpc.method === "getBalance") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 600001 }, value: 56025790 } }),
        { status: 200 }
      );
    }
    if (rpc.method === "getTokenAccountsByOwner") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [] } }), { status: 200 });
    }

    if (rpc.method === "getTransaction") {
      const sig = rpc.params[0];
      if (sig === SIG_SOL) {
        // 0.0002 SOL @ $200 = $0.04 (covers $0.02 single call)
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 600100,
              blockTime: 1796170100,
              transaction: { message: { accountKeys: [{ pubkey: "Sender1" }, { pubkey: WALLET }] } },
              meta: { err: null, preBalances: [1000000000, 56025790], postBalances: [999795000, 56225790] },
            },
          }),
          { status: 200 }
        );
      }
      if (sig === SIG_USDT) {
        // 5.00 USDT -> builder pack
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 600101,
              blockTime: 1796170101,
              transaction: { message: { accountKeys: ["Sender", DEFAULTS.usdtAta] } },
              meta: {
                err: null,
                preBalances: [1000, 1000],
                postBalances: [900, 1000],
                preTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "1000000" } }],
                postTokenBalances: [{ accountIndex: 1, mint: USDT_MINT, owner: WALLET, uiTokenAmount: { amount: "6000000" } }],
              },
            },
          }),
          { status: 200 }
        );
      }
      if (sig === SIG_USDC) {
        // 15.00 USDC with newly initialized ATA (no preTokenBalances entry!) -> pro_30d
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 600102,
              blockTime: 1796170102,
              transaction: { message: { accountKeys: ["Sender", DEFAULTS.usdcAta] } },
              meta: {
                err: null,
                preBalances: [10000000, 0],
                postBalances: [7900000, 2039280],
                preTokenBalances: [],
                postTokenBalances: [{ accountIndex: 1, mint: USDC_MINT, owner: WALLET, uiTokenAmount: { amount: "15000000" } }],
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
            result: { slot: 600103, meta: { err: { InstructionError: [0, "Custom"] } } },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
    }

    return new Response(JSON.stringify({ error: "unexpected mock fetch" }), { status: 500 });
  };
}

test("402 x402 v2 challenge dynamically gates USDC when ATA is uninitialized vs initialized", async () => {
  // Case 1: USDC ATA uninitialized -> ONLY USDT in accepts[]
  const env1 = makeEnv();
  const res1 = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`),
    env1,
    null,
    createMockFetch({ usdcAtaInitialized: false })
  );
  assert.equal(res1.status, 402);
  const hdr1 = res1.headers.get("PAYMENT-REQUIRED");
  assert.ok(hdr1);
  const decoded1 = decodeBase64Json(hdr1);
  assert.equal(decoded1.x402Version, 2);
  assert.equal(decoded1.accepts.length, 1);
  assert.equal(decoded1.accepts[0].asset, USDT_MINT);
  assert.equal(decoded1.accepts[0].amount, "10000");
  assert.equal(decoded1.accepts[0].payTo, WALLET);
  assert.equal(decoded1.accepts[0].extra.feePayer, DEFAULTS.fallbackPayAiFeePayer);
  assert.ok(decoded1.extensions.bazaar.info.input);
  assert.ok(Array.isArray(decoded1.resource.tags) && decoded1.resource.tags.length <= 5);
  assert.equal(decoded1.extensions.bazaar.routeTemplate, "/v1/audit/mint/:mint");
  assert.equal(decoded1.extensions.bazaar.info.input.pathParams.mint, PYUSD_MINT);

  // Case 2: USDC ATA initialized -> USDC (PayAI), USDC (Dexter), and USDT (PayAI) in accepts[]
  const env2 = makeEnv();
  const res2 = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`),
    env2,
    null,
    createMockFetch({ usdcAtaInitialized: true })
  );
  assert.equal(res2.status, 402);
  const decoded2 = decodeBase64Json(res2.headers.get("PAYMENT-REQUIRED"));
  assert.equal(decoded2.accepts.length, 3);
  assert.deepEqual(
    decoded2.accepts.map((a) => a.asset),
    [USDC_MINT, USDC_MINT, USDT_MINT]
  );
  assert.equal(decoded2.accepts[0].extra.feePayer, DEFAULTS.fallbackPayAiFeePayer);
  assert.equal(decoded2.accepts[1].extra.feePayer, DEFAULTS.fallbackDexterFeePayer);
  assert.equal(decoded2.accepts[2].extra.feePayer, DEFAULTS.fallbackPayAiFeePayer);
});

test("x402 v2 routes Dexter feePayer USDC payload exclusively to x402.dexter.cash/verify and /settle", async () => {
  const env = makeEnv();
  env.USDC_ATA_INITIALIZED = "true";
  const calls = [];
  const multiFetch = async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("x402.dexter.cash/supported")) {
      return new Response(
        JSON.stringify({
          kinds: [{ x402Version: 2, scheme: "exact", network: DEFAULTS.solanaNetworkCaip2, extra: { feePayer: DEFAULTS.fallbackDexterFeePayer } }],
        }),
        { status: 200 }
      );
    }
    if (u.includes("x402.dexter.cash/verify")) {
      return new Response(JSON.stringify({ isValid: true, payer: "BuyerWallet111111111111111111111111111111111" }), { status: 200 });
    }
    if (u.includes("x402.dexter.cash/settle")) {
      return new Response(
        JSON.stringify({
          success: true,
          transaction: "8".repeat(88),
          network: DEFAULTS.solanaNetworkCaip2,
          payer: "BuyerWallet111111111111111111111111111111111",
        }),
        { status: 200 }
      );
    }
    return createMockFetch({ usdcAtaInitialized: true })(url, init);
  };

  const dexterPayload = encodeBase64Json({
    x402Version: 2,
    accepted: {
      scheme: "exact",
      network: DEFAULTS.solanaNetworkCaip2,
      asset: USDC_MINT,
      payTo: WALLET,
      extra: { feePayer: DEFAULTS.fallbackDexterFeePayer },
    },
    payload: { transaction: "dexter_signed_usdc_tx" },
  });
  const res = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`, {
      headers: { "PAYMENT-SIGNATURE": dexterPayload },
    }),
    env,
    null,
    multiFetch
  );
  assert.equal(res.status, 200);
  const payResp = decodeBase64Json(res.headers.get("PAYMENT-RESPONSE"));
  assert.equal(payResp.asset, USDC_MINT);
  assert.ok(calls.includes("https://x402.dexter.cash/verify"));
  assert.ok(calls.includes("https://x402.dexter.cash/settle"));
  assert.equal(calls.includes("https://facilitator.payai.network/verify"), false);
});

test("x402 v2 PAYMENT-SIGNATURE verifies, settles, sets PAYMENT-RESPONSE, and rejects replay & unapproved asset", async () => {
  const env = makeEnv();
  const mockFetch = createMockFetch({ usdcAtaInitialized: false });

  // Attempt to force uninitialized USDC -> fail closed
  const badPayload = encodeBase64Json({
    x402Version: 2,
    accepted: { scheme: "exact", network: DEFAULTS.solanaNetworkCaip2, asset: USDC_MINT, payTo: WALLET },
    payload: { transaction: "base64tx" },
  });
  const badRes = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`, {
      headers: { "PAYMENT-SIGNATURE": badPayload },
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(badRes.status, 402);
  const badBody = await badRes.json();
  assert.equal(badBody.code, "UNSUPPORTED_PAYMENT_ASSET");

  // Valid USDT x402 payment
  const goodPayload = encodeBase64Json({
    x402Version: 2,
    accepted: { scheme: "exact", network: DEFAULTS.solanaNetworkCaip2, asset: USDT_MINT, payTo: WALLET },
    payload: { transaction: "signed_usdt_tx" },
  });
  const okRes = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`, {
      headers: { "PAYMENT-SIGNATURE": goodPayload },
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(okRes.status, 200);
  const payRespHdr = okRes.headers.get("PAYMENT-RESPONSE");
  assert.ok(payRespHdr);
  const decodedResp = decodeBase64Json(payRespHdr);
  assert.equal(decodedResp.success, true);
  assert.equal(decodedResp.asset, USDT_MINT);

  // Replay identical x402 payload -> 409
  const replayRes = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`, {
      headers: { "PAYMENT-SIGNATURE": goodPayload },
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(replayRes.status, 409);
});

test("Direct SOL tx-proof unlocks single call and blocks replay", async () => {
  const env = makeEnv();
  const mockFetch = createMockFetch();

  const res1 = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`, {
      headers: { "X-Solana-Tx": SIG_SOL },
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get("x-solana-tx-verified"), SIG_SOL);
  const body1 = await res1.json();
  assert.equal(body1.paymentRail, "solana_tx");
  assert.equal(body1.isToken2022, true);

  // Replay same tx signature -> 409 Conflict
  const res2 = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/mint/${PYUSD_MINT}`, {
      headers: { "X-Solana-Tx": SIG_SOL },
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(res2.status, 409);
});

test("POST /v1/keys/redeem issues durable API keys for USDT & USDC (ATA init), rejects replays & failed txs, and deducts credits", async () => {
  const env = makeEnv();
  const mockFetch = createMockFetch({ usdcAtaInitialized: false });

  // Invalid signature fails closed (400)
  const badSig = await handleRequest(
    new Request("https://solana-forensics-mcp.example.workers.dev/v1/keys/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txSignature: "invalid-sig" }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(badSig.status, 400);

  // Failed on-chain tx fails closed (402)
  const failedTx = await handleRequest(
    new Request("https://solana-forensics-mcp.example.workers.dev/v1/keys/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txSignature: SIG_FAILED, pack: "starter" }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(failedTx.status, 402);

  // Redeem $5 USDT -> builder pack (500 calls)
  const usdtRes = await handleRequest(
    new Request("https://solana-forensics-mcp.example.workers.dev/v1/keys/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txSignature: SIG_USDT, pack: "builder" }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(usdtRes.status, 201);
  const usdtData = await usdtRes.json();
  assert.ok(usdtData.apiKey.startsWith("sf_live_"));
  assert.equal(usdtData.pack.id, "builder");
  assert.equal(usdtData.pack.callsRemaining, 500);

  // Replay USDT tx -> 409
  const replayUsdt = await handleRequest(
    new Request("https://solana-forensics-mcp.example.workers.dev/v1/keys/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txSignature: SIG_USDT }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(replayUsdt.status, 409);

  // Use issued API key on GET /v1/audit/wallet/:address -> deducts 1 call (499 remaining)
  const walletRes = await handleRequest(
    new Request(`https://solana-forensics-mcp.example.workers.dev/v1/audit/wallet/${WALLET}`, {
      headers: { Authorization: `Bearer ${usdtData.apiKey}` },
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(walletRes.status, 200);
  assert.equal(walletRes.headers.get("x-credits-remaining"), "499");

  // Use issued API key on POST /v1/audit/batch -> deducts 3 calls (496 remaining)
  const batchRes = await handleRequest(
    new Request("https://solana-forensics-mcp.example.workers.dev/v1/audit/batch", {
      method: "POST",
      headers: { "content-type": "application/json", "X-API-Key": usdtData.apiKey },
      body: JSON.stringify({ mints: [PYUSD_MINT] }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.headers.get("x-credits-remaining"), "496");

  // Seed cached usdcAta=false, then redeem $15 USDC (newly created ATA!) -> auto-grants pro_30d & busts ATA cache
  await env.FORENSICS_RPC_CACHE_KV.put(`ata:usdc:${DEFAULTS.usdcAta}`, JSON.stringify({ initialized: false }));
  const usdcRes = await handleRequest(
    new Request("https://solana-forensics-mcp.example.workers.dev/v1/keys/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txSignature: SIG_USDC }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(usdcRes.status, 201);
  const usdcData = await usdcRes.json();
  assert.equal(usdcData.pack.id, "pro_30d");
  assert.equal(usdcData.pack.callsTotal, 5000);
  assert.ok(usdcData.pack.expiresAt);
  assert.equal(await env.FORENSICS_RPC_CACHE_KV.get(`ata:usdc:${DEFAULTS.usdcAta}`), null);
});

test("Discovery endpoints, free preview rate limit, and MCP JSON-RPC v2 x402 flows", async () => {
  const env = makeEnv();
  env.FREE_PREVIEW_DAILY_LIMIT = "2";
  const mockFetch = createMockFetch({ usdcAtaInitialized: false });
  const origin = "https://solana-forensics-mcp.example.workers.dev";

  // Health & discovery
  const health = await (await handleRequest(new Request(`${origin}/health`), env, null, mockFetch)).json();
  assert.equal(health.ok, true);
  assert.equal(health.usdc_ata_initialized, false);
  assert.equal(health.active_x402_assets.length, 1);
  assert.equal(health.active_x402_assets[0].symbol, "USDT");

  const openapi = await (await handleRequest(new Request(`${origin}/openapi.json`), env, null, mockFetch)).json();
  assert.equal(openapi.openapi, "3.1.0");
  assert.equal(openapi.servers[0].url, origin);
  assert.ok(typeof openapi.info["x-guidance"] === "string" && openapi.info["x-guidance"].includes("PayAI or Dexter"));
  assert.ok(openapi.paths["/llms.txt"]);
  assert.ok(openapi.paths["/.well-known/x402"]);
  assert.ok(openapi.paths["/v1/audit/mint/{mint}"].get["x-payment-info"]);
  assert.deepEqual(openapi.paths["/v1/audit/mint/{mint}"].get["x-payment-info"].protocols, [{ x402: {} }]);
  assert.deepEqual(openapi.paths["/v1/audit/mint/{mint}"].get["x-payment-info"].price, {
    mode: "fixed",
    currency: "USD",
    amount: "0.010000",
  });

  const wellKnownX402 = await (await handleRequest(new Request(`${origin}/.well-known/x402`), env, null, mockFetch)).json();
  assert.equal(wellKnownX402.version, 1);
  assert.ok(Array.isArray(wellKnownX402.resources) && wellKnownX402.resources.length === 6);
  assert.ok(wellKnownX402.resources.includes(`${origin}/v1/payment-receipts/fixtures?version=1`));

  const llmsRes = await handleRequest(new Request(`${origin}/llms.txt`), env, null, mockFetch);
  assert.equal(llmsRes.status, 200);
  assert.match(llmsRes.headers.get("content-type") || "", /text\/plain/i);
  const llmsTxt = await llmsRes.text();
  assert.match(llmsTxt, /\/mcp/);
  assert.match(llmsTxt, /\/openapi\.json/);
  assert.match(llmsTxt, /\/v1\/preview\/mint\//);
  assert.match(llmsTxt, /\/v1\/keys\/redeem/);

  const card = await (await handleRequest(new Request(`${origin}/.well-known/mcp/server-card.json`), env, null, mockFetch)).json();
  assert.equal(card.transport.url, `${origin}/mcp`);
  assert.equal(card.tools.length, 9);

  const x402Manifest = await (await handleRequest(new Request(`${origin}/.well-known/x402.json`), env, null, mockFetch)).json();
  assert.equal(x402Manifest.x402Version, 2);
  assert.deepEqual(x402Manifest.activeX402Assets, [USDT_MINT]);

  const landing = await handleRequest(new Request(`${origin}/`), env, null, mockFetch);
  assert.equal(landing.status, 200);
  const html = await landing.text();
  assert.ok(html.includes("solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt"));

  // Free preview rate limit (limit=2)
  const p1 = await handleRequest(new Request(`${origin}/v1/preview`, { headers: { "cf-connecting-ip": "1.2.3.4" } }), env, null, mockFetch);
  assert.equal(p1.status, 200);
  const p1Body = await p1.json();
  assert.equal(p1Body.mint, PYUSD_MINT);
  assert.equal(p1Body.isToken2022, true);

  // MCP initialize + tools/list + free preview_solana_mint (2nd call -> allowed) + 3rd call -> rate limited
  const mcpInit = await (
    await handleRequest(
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
      }),
      env,
      null,
      mockFetch
    )
  ).json();
  assert.equal(mcpInit.result.serverInfo.name, "solana-forensics-mcp");

  const mcpList = await (
    await handleRequest(
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
      env,
      null,
      mockFetch
    )
  ).json();
  assert.equal(mcpList.result.tools.length, 9);
  const auditMintTool = mcpList.result.tools.find((t) => t.name === "audit_solana_mint");
  assert.ok(Array.isArray(auditMintTool.inputSchema.properties.mint.examples));
  assert.ok(auditMintTool.inputSchema.properties.mint.examples.length >= 1);

  const mcpPreview = await (
    await handleRequest(
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "1.2.3.4" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "preview_solana_mint", arguments: { mint: PYUSD_MINT } },
        }),
      }),
      env,
      null,
      mockFetch
    )
  ).json();
  assert.equal(mcpPreview.result.isError, false);
  assert.equal(mcpPreview.result.structuredContent.token2022Extensions.permanentDelegate, "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk");

  const p3Limited = await handleRequest(new Request(`${origin}/v1/preview`, { headers: { "cf-connecting-ip": "1.2.3.4" } }), env, null, mockFetch);
  assert.equal(p3Limited.status, 429);

  // MCP unpaid audit_solana_mint -> MCP v2 x402 compliant error with structuredContent & content[0].text
  const mcpUnpaid = await (
    await handleRequest(
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "audit_solana_mint", arguments: { mint: PYUSD_MINT } },
        }),
      }),
      env,
      null,
      mockFetch
    )
  ).json();
  assert.equal(mcpUnpaid.result.isError, true);
  assert.equal(mcpUnpaid.result.structuredContent.x402Version, 2);
  assert.equal(mcpUnpaid.result.structuredContent.accepts[0].asset, USDT_MINT);
  assert.equal(JSON.parse(mcpUnpaid.result.content[0].text).x402Version, 2);
  assert.equal(mcpUnpaid.result.structuredContent.resource.url, `${origin}/mcp`);
  assert.equal(mcpUnpaid.result.structuredContent.extensions.bazaar.info.input.type, "mcp");
  assert.equal(mcpUnpaid.result.structuredContent.extensions.bazaar.info.input.toolName, "audit_solana_mint");

  // MCP paid audit_solana_mint via _meta["x402/payment"] -> succeeds with _meta["x402/payment-response"]
  const mcpPaid = await (
    await handleRequest(
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "audit_solana_mint",
            arguments: { mint: PYUSD_MINT },
            _meta: {
              "x402/payment": {
                x402Version: 2,
                accepted: { scheme: "exact", network: DEFAULTS.solanaNetworkCaip2, asset: USDT_MINT, payTo: WALLET },
                payload: { transaction: "mcp_signed_usdt_tx" },
              },
            },
          },
        }),
      }),
      env,
      null,
      mockFetch
    )
  ).json();
  assert.equal(mcpPaid.result.isError, false);
  assert.equal(mcpPaid.result.structuredContent.mode, "deep_audit");
  assert.equal(mcpPaid.result._meta["x402/payment-response"].success, true);
});

test("Expired & exhausted API keys fail closed, non-mint returns 422, batch >10 returns 400", async () => {
  const env = makeEnv();
  const mockFetch = createMockFetch();
  const origin = "https://solana-forensics-mcp.example.workers.dev";

  // Seed an exhausted API key and an expired API key
  const { sha256Hex } = await import("../src/payments.js");
  const exhaustedKey = "sf_live_11111111111111111111111111111111";
  const expiredKey = "sf_live_22222222222222222222222222222222";
  await env.FORENSICS_API_KEYS_KV.put(
    `key:${await sha256Hex(exhaustedKey)}`,
    JSON.stringify({ packId: "starter", callsTotal: 150, callsRemaining: 0, active: true, expiresAt: null })
  );
  await env.FORENSICS_API_KEYS_KV.put(
    `key:${await sha256Hex(expiredKey)}`,
    JSON.stringify({ packId: "pro_30d", callsTotal: 5000, callsRemaining: 4999, active: true, expiresAt: "2020-01-01T00:00:00.000Z" })
  );

  const r1 = await handleRequest(
    new Request(`${origin}/v1/audit/mint/${PYUSD_MINT}`, { headers: { "X-API-Key": exhaustedKey } }),
    env,
    null,
    mockFetch
  );
  assert.equal(r1.status, 402);
  assert.equal((await r1.json()).code, "API_KEY_EXHAUSTED");

  const r2 = await handleRequest(
    new Request(`${origin}/v1/audit/mint/${PYUSD_MINT}`, { headers: { "X-API-Key": expiredKey } }),
    env,
    null,
    mockFetch
  );
  assert.equal(r2.status, 402);
  assert.equal((await r2.json()).code, "API_KEY_EXPIRED");

  // Non-mint account at preview endpoint -> 422
  const r3 = await handleRequest(new Request(`${origin}/v1/preview/mint/${WALLET}`), env, null, mockFetch);
  assert.equal(r3.status, 422);
  assert.equal((await r3.json()).code, "NOT_A_TOKEN_MINT");

  // Batch > 10 mints -> 400
  const r4 = await handleRequest(
    new Request(`${origin}/v1/audit/batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mints: Array(11).fill(PYUSD_MINT) }),
    }),
    env,
    null,
    mockFetch
  );
  assert.equal(r4.status, 400);
});

test("Facilitator falls back to Dexter when PayAI /supported is unavailable", async () => {
  const env = makeEnv();
  const origin = "https://solana-forensics-mcp.example.workers.dev";
  const failoverFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("facilitator.payai.network/supported")) {
      return new Response("upstream error", { status: 503 });
    }
    if (u.includes("x402.dexter.cash/supported")) {
      return new Response(
        JSON.stringify({
          kinds: [
            {
              x402Version: 2,
              scheme: "exact",
              network: DEFAULTS.solanaNetworkCaip2,
              extra: { feePayer: DEFAULTS.fallbackDexterFeePayer },
            },
          ],
        }),
        { status: 200 }
      );
    }
    return createMockFetch({ usdcAtaInitialized: false })(url, init);
  };

  const res = await handleRequest(new Request(`${origin}/v1/audit/mint/${PYUSD_MINT}`), env, null, failoverFetch);
  assert.equal(res.status, 402);
  const decoded = decodeBase64Json(res.headers.get("PAYMENT-REQUIRED"));
  assert.equal(decoded.accepts[0].extra.feePayer, DEFAULTS.fallbackDexterFeePayer);
});

test("Discovery surfaces (/, /llms.txt, server-card, x402.json) reflect initialized USDC ATA cleanly", async () => {
  const env = makeEnv();
  const mockFetch = createMockFetch({ usdcAtaInitialized: true });
  const origin = "https://solana-forensics-mcp.example.workers.dev";

  const html = await (await handleRequest(new Request(`${origin}/`), env, null, mockFetch)).text();
  assert.ok(html.includes("Canonical USDC ATA initialized on-chain (zero extra recipient account-creation rent)."));
  assert.ok(!html.includes("0.00149 SOL"));
  assert.ok(!html.includes("x402 uses USDT until"));

  const llms = await (await handleRequest(new Request(`${origin}/llms.txt`), env, null, mockFetch)).text();
  assert.ok(llms.includes("active x402 assets: USDC, USDT"));
  assert.ok(llms.includes("Canonical USDC ATA initialized on-chain"));
  assert.ok(!llms.includes("0.00149 SOL"));
});
