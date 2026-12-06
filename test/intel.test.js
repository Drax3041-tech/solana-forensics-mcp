import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, SAMPLE_RECEIPT_SIGNATURE } from "../src/config.js";
import { handleRequest } from "../src/index.js";
import { BONK_MINT, compositeRisk, tokenIntel, trendingTrenches } from "../src/intel.js";

const origin = "https://worker.example";
const OTHER = DEFAULTS.defaultPreviewMint;
const envBase = { USDC_ATA_INITIALIZED: "true", SOLANA_RPC_URLS: "https://rpc.example" };

function mockSources() {
  const calls = [];
  const cache = new Map();
  const env = { ...envBase, FORENSICS_RPC_CACHE_KV: {
    async get(key) { return cache.get(key) ?? null; },
    async put(key, value, options) {
      assert.ok(options.expirationTtl >= 60);
      cache.set(key, value);
    },
  } };
  const account = {
    owner: DEFAULTS.token2022Program,
    data: { parsed: { type: "mint", info: {
      isInitialized: true, decimals: 6, supply: "1000000", mintAuthority: OTHER, freezeAuthority: null,
      extensions: [{ extension: "permanentDelegate", state: { delegate: OTHER } }],
    } } },
  };
  const fetchImpl = async (input, options) => {
    const url = new URL(input);
    calls.push(url.href);
    if (url.hostname === "rpc.example") {
      const { method, params } = JSON.parse(options.body);
      const results = {
        getAccountInfo: { value: account },
        getMultipleAccounts: { value: (Array.isArray(params[0]) ? params[0] : []).map((mint) => mint === OTHER ? null : account) },
        getTokenLargestAccounts: { value: [{ address: OTHER, amount: "800000" }] },
        getSignaturesForAddress: [],
      };
      return Response.json({ result: results[method] });
    }
    if (url.pathname === "/token-boosts/top/v1") {
      return Response.json([
        { chainId: "ethereum", tokenAddress: OTHER },
        { chainId: "solana", tokenAddress: BONK_MINT, amount: 50, totalAmount: 100 },
        { chainId: "solana", tokenAddress: BONK_MINT, amount: 20, totalAmount: 200 },
        { chainId: "solana", tokenAddress: OTHER },
      ]);
    }
    if (url.hostname === "api.dexscreener.com") {
      if (!url.pathname.endsWith(BONK_MINT)) return new Response(null, { status: 503 });
      const pair = {
        chainId: "solana", baseToken: { address: BONK_MINT, symbol: "BONK", name: "Bonk" }, dexId: "pumpfun",
        pairAddress: "best", url: "https://example.test/pair", priceUsd: "0.001", liquidity: { usd: 10000 },
        fdv: 70000, marketCap: 60000, volume: { h24: 1000, h1: 300 }, priceChange: { h1: -4, h24: 5 },
        txns: { h24: { buys: 100, sells: 80 } }, pairCreatedAt: Date.now() - 7200000,
      };
      return Response.json([
        { ...pair, chainId: "ethereum", liquidity: { usd: 50000 } },
        { ...pair, pairAddress: "smaller", liquidity: { usd: 50 } },
        pair,
      ]);
    }
    if (url.hostname === "lite-api.jup.ag") return Response.json({ [BONK_MINT]: {
      usdPrice: 0.0011, liquidity: 11000, priceChange24h: 12, createdAt: "2026-12-01T00:00:00Z",
    } });
    if (url.hostname === "api.rugcheck.xyz") return Response.json({ score: 930, score_normalised: 92,
      risks: [{ name: "Concentration", level: "danger", score: 930 }],
    });
    return new Response(null, { status: 503 });
  };
  return { env, fetchImpl, calls, cache };
}

test("unpaid HTTP probes challenge before report work; invalid paths and authenticated limits fail cleanly", async () => {
  const allowed = [];
  const fetchImpl = async (input) => {
    allowed.push(new URL(input).hostname);
    return new Response(null, { status: 503 });
  };
  for (const [path, atomic] of [
    ["/v1/token/intel/" + BONK_MINT, "5000"],
    ["/v1/trenches/trending", "5000"],
    ["/v1/trenches/trending?limit=0", "5000"],
    ["/v1/payment-receipts/check", "10000"],
  ]) {
    const res = await handleRequest(new Request(origin + path), envBase, null, fetchImpl);
    assert.equal(res.status, 402, path);
    const payment = JSON.parse(atob(res.headers.get("PAYMENT-REQUIRED")));
    assert.equal(payment.x402Version, 2);
    assert.equal(new Set(payment.accepts.map((a) => a.asset)).size, 2);
    assert.ok(payment.accepts.every((a) => a.amount === atomic && a.network === DEFAULTS.solanaNetworkCaip2 && a.payTo === DEFAULTS.settlementWallet));
  }
  assert.ok(allowed.every((host) => ["facilitator.payai.network", "x402.dexter.cash"].includes(host)), JSON.stringify(allowed));
  for (const path of ["/v1/token/intel/%zz", "/v1/token/intel/123", "/v1/trenches/trending?limit=1.2"]) {
    const res = await handleRequest(new Request(origin + path, { headers: { "X-API-Key": "mock-only" } }), envBase, null, fetchImpl);
    assert.equal(res.status, 400, path);
  }
});

test("token intel joins RPC, largest Solana pair, Jupiter and RugCheck; refreshes stale KV", async () => {
  const m = mockSources();
  const result = await tokenIntel(BONK_MINT, m);
  assert.equal(result.onChain.isToken2022, true);
  assert.equal(result.onChain.token2022Extensions.count, 1);
  assert.equal(result.onChain.authorities.mintAuthority, OTHER);
  assert.equal(result.onChain.holderConcentration.top1Pct, 80);
  assert.equal(result.dexScreener.pairAddress, "best");
  assert.equal(result.dexScreener.isPumpFun, true);
  assert.equal(result.dexScreener.priceUsd, 0.001);
  assert.equal(result.dexScreener.sells24h, 80);
  assert.ok(result.dexScreener.pairAgeHours > 1.99);
  assert.equal(result.jupiter.priceChange24h, 12);
  assert.equal(result.rugCheck.score_normalised, 92);
  assert.ok(result.compositeRiskScore >= 60 && result.compositeRiskScore <= 100);
  assert.deepEqual(
    compositeRisk(result.onChain, result.dexScreener, result.rugCheck),
    compositeRisk(result.onChain, result.dexScreener, result.rugCheck),
  );
  assert.equal(compositeRisk({ riskScore: 0, holderConcentration: {} }, { liquidityUsd: 500000, pairAgeHours: 200 },
    { score_normalised: 0, risks: [] }).verdict, "LOW_RISK");
  assert.equal(compositeRisk(null, null, null).verdict, "CAUTION");
  const key = "intel:mint:" + BONK_MINT;
  const entry = JSON.parse(m.cache.get(key));
  assert.ok(entry.freshUntil - Date.now() > 28000 && entry.freshUntil - Date.now() <= 30000);
  const count = m.calls.length;
  assert.deepEqual(await tokenIntel(BONK_MINT, m), result);
  assert.equal(m.calls.length, count);
  m.cache.set(key, JSON.stringify({ ...entry, freshUntil: Date.now() - 1 }));
  await tokenIntel(BONK_MINT, m);
  assert.ok(m.calls.length > count);
});

test("single source deadline aborts a stuck body without discarding successful results", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = mockSources();
  let signal;
  let started;
  const bodyStarted = new Promise((resolve) => { started = resolve; });
  const result = tokenIntel(BONK_MINT, { ...m, fetchImpl: (url, options) => {
    if (String(url).includes("lite-api.jup.ag")) {
      signal = options.signal;
      return { ok: true, json: () => { started(); return new Promise(() => {}); } };
    }
    return m.fetchImpl(url, options);
  } });
  await bodyStarted;
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(4500);
  const data = await result;
  assert.equal(signal.aborted, true);
  assert.equal(data.jupiter, null);
  assert.equal(data.sourceStatus.jupiter, "unavailable");
  assert.equal(data.sourceStatus.dexScreener, "ok");
});

test("trending deduplicates Solana boosts, batches mint reads, honors limit and caches partial rows", async () => {
  const m = mockSources();
  const out = await trendingTrenches(2, m);
  assert.deepEqual(out.items.map((item) => item.mint), [BONK_MINT, OTHER]);
  assert.equal(out.items[0].boost.amount, 50);
  assert.equal(out.items[0].onChain.isToken2022, true);
  assert.equal(out.items[1].sourceStatus.onChain, "no_data");
  assert.equal(out.items[1].sourceStatus.dexScreener, "unavailable");
  assert.equal(out.items[1].sourceStatus.rugCheck, "ok");
  assert.equal(m.calls.filter((url) => url.includes("rpc.example")).length, 1);
  const entry = JSON.parse(m.cache.get("trenches:trending:2"));
  assert.ok(entry.freshUntil - Date.now() > 43000 && entry.freshUntil - Date.now() <= 45000);
  const count = m.calls.length;
  assert.deepEqual(await trendingTrenches(2, m), out);
  assert.equal(m.calls.length, count);
  assert.deepEqual((await trendingTrenches(1, m)).items.map((item) => item.mint), [BONK_MINT]);
});

test("new MCP tools emit native x402 challenges and discovery lists matching REST examples", async () => {
  const m = mockSources();
  for (const [name, args] of [["token_intel_solana", { mint: BONK_MINT }], ["solana_trending_trenches", {}]]) {
    const res = await handleRequest(new Request(origin + "/mcp", { method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }), envBase, null, m.fetchImpl);
    assert.equal(res.status, 200);
    const { result } = await res.json();
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.accepts[0].amount, "5000");
    assert.equal(result.structuredContent.extensions.bazaar.info.input.type, "mcp");
  }
  for (const path of ["/.well-known/x402", "/.well-known/x402.json"]) {
    const { resources } = await (await handleRequest(new Request(origin + path), envBase, null, m.fetchImpl)).json();
    const urls = resources.map((r) => typeof r === "string" ? r : r.url);
    assert.ok(urls.includes(origin + "/v1/token/intel/" + BONK_MINT));
    assert.ok(urls.includes(origin + "/v1/trenches/trending?limit=5"));
    if (path.endsWith("/x402")) {
      const receipt = new URL(urls.find((url) => url.includes("receipts/check")));
      assert.equal(receipt.searchParams.get("signature"), SAMPLE_RECEIPT_SIGNATURE);
      assert.equal(receipt.searchParams.get("amount_atomic"), "5989590");
      assert.equal(receipt.searchParams.has("reference"), false);
    }
  }
});
