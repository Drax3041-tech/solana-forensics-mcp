import { getConfig } from "./config.js";
import { auditMint, ForensicsError, isValidSolanaAddress, parseMintAccountValue, solanaRpcCall } from "./solana.js";

export const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
export const MINT_INPUT = {
  type: "string", pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$", examples: [BONK_MINT],
  description: "Solana SPL or Token-2022 mint public key",
};
export const LIMIT_INPUT = { type: "integer", minimum: 1, maximum: 10, default: 5, examples: [5] };
export function parseTrendingLimit(value) {
  if (value == null) return 5;
  if ((typeof value === "number" || typeof value === "string") && /^(?:[1-9]|10)$/.test(String(value))) {
    return Number(value);
  }
  throw new ForensicsError("limit must be an integer from 1 to 10", 400, "INVALID_LIMIT");
}

const DEX = "https://api.dexscreener.com";
const DEADLINE_MS = 4500;
const KV_MIN_TTL = 60;

function num(value) {
  const n = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function str(value) {
  return typeof value === "string" ? value : null;
}

// The deadline also covers response-body reads, and cancels in-flight requests.
async function source(run) {
  const controller = new AbortController();
  let timer;
  try {
    const value = await Promise.race([
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("deadline exceeded"));
        }, DEADLINE_MS);
      }),
      Promise.resolve().then(() => run(controller.signal)),
    ]);
    return { status: value == null ? "no_data" : "ok", value: value ?? null };
  } catch {
    return { status: "unavailable", value: null };
  } finally {
    clearTimeout(timer);
  }
}

async function publicJson(url, fetchImpl, signal) {
  const response = await fetchImpl(url, { signal, headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Upstream HTTP " + response.status);
  return response.json();
}

function bestPair(pairs, mint, now) {
  if (!Array.isArray(pairs)) throw new Error("Unexpected pair list");
  const pair = pairs.filter((p) => p?.chainId === "solana" && p.baseToken?.address === mint)
    .sort((a, b) => (num(b.liquidity?.usd) ?? -1) - (num(a.liquidity?.usd) ?? -1)
      || String(a.pairAddress ?? "").localeCompare(String(b.pairAddress ?? "")))[0];
  if (!pair) return null;
  const pairCreatedAt = num(pair.pairCreatedAt);
  return {
    symbol: str(pair.baseToken.symbol), name: str(pair.baseToken.name), dexId: str(pair.dexId),
    pairAddress: str(pair.pairAddress), url: str(pair.url), priceUsd: num(pair.priceUsd),
    liquidityUsd: num(pair.liquidity?.usd), fdv: num(pair.fdv), marketCap: num(pair.marketCap),
    volume24hUsd: num(pair.volume?.h24), volume1hUsd: num(pair.volume?.h1),
    priceChange1h: num(pair.priceChange?.h1), priceChange24h: num(pair.priceChange?.h24),
    buys24h: num(pair.txns?.h24?.buys), sells24h: num(pair.txns?.h24?.sells), pairCreatedAt,
    pairAgeHours: pairCreatedAt > 0 ? Math.max(0, (now - pairCreatedAt) / 3600000) : null,
    isPumpFun: [pair.dexId, ...(Array.isArray(pair.labels) ? pair.labels : [])]
      .some((label) => /^pump[. _-]?fun$/i.test(label)),
  };
}

function dexScreener(mint, fetchImpl, now) {
  return source(async (signal) => bestPair(
    await publicJson(DEX + "/tokens/v1/solana/" + mint, fetchImpl, signal), mint, now,
  ));
}

function jupiter(mint, fetchImpl) {
  return source(async (signal) => {
    const payload = await publicJson("https://lite-api.jup.ag/price/v3?ids=" + mint, fetchImpl, signal);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Unexpected price response");
    const price = payload[mint];
    if (!price || num(price.usdPrice) === null) return null;
    return {
      usdPrice: num(price.usdPrice), liquidity: num(price.liquidity),
      priceChange24h: num(price.priceChange24h), createdAt: str(price.createdAt),
    };
  });
}

function rugCheck(mint, fetchImpl) {
  return source(async (signal) => {
    const data = await publicJson("https://api.rugcheck.xyz/v1/tokens/" + mint + "/report/summary", fetchImpl, signal);
    if (!Array.isArray(data?.risks) && num(data?.score_normalised) === null && num(data?.score) === null) {
      throw new Error("Unexpected risk report");
    }
    return {
      score: num(data.score), score_normalised: num(data.score_normalised),
      risks: Array.isArray(data.risks) ? data.risks.filter((r) => r && typeof r === "object").map((r) => ({
        name: str(r.name), description: str(r.description), level: str(r.level), score: num(r.score), value: str(r.value),
      })) : [],
    };
  });
}

// A missing, untrusted, or incomplete source must not produce LOW_RISK on its own.
export function compositeRisk(onChain, pair, report) {
  const clamp = (n) => Math.min(100, Math.max(0, n));
  const chainScore = num(onChain?.riskScore);
  const liquidity = num(pair?.liquidityUsd);
  const age = num(pair?.pairAgeHours);
  const levels = (report?.risks ?? []).map((r) => r.level?.toLowerCase());
  const riskFloor = levels.includes("danger") || levels.includes("critical") ? 85
    : levels.includes("warn") || levels.includes("warning") ? 50 : 0;
  const rug = num(report?.score_normalised);
  const external = Math.max(riskFloor, rug == null ? 30 : clamp(rug));
  const riskFactors = {
    onChain: chainScore == null ? 25 : clamp(chainScore) * 0.55,
    liquidity: liquidity == null ? 12 : liquidity < 10000 ? 20 : liquidity < 50000 ? 12 : liquidity < 250000 ? 5 : 0,
    pairAge: age == null ? 5 : age < 6 ? 10 : age < 24 ? 7 : age < 168 ? 3 : 0,
    rugCheck: external * 0.15,
  };
  const incomplete = chainScore == null || !onChain?.holderConcentration || liquidity == null || age == null || report == null;
  const compositeRiskScore = Math.round(clamp(Math.max(
    incomplete ? 30 : 0, chainScore != null && chainScore >= 80 ? 80 : 0,
    riskFloor === 85 ? 60 : 0, Object.values(riskFactors).reduce((sum, value) => sum + value, 0),
  )));
  const verdict = compositeRiskScore >= 80 ? "CRITICAL" : compositeRiskScore >= 55 ? "HIGH_RISK"
    : compositeRiskScore >= 30 ? "CAUTION" : "LOW_RISK";
  return { compositeRiskScore, verdict, riskFactors, riskModelVersion: 1 };
}

async function cached(kv, key, seconds, run) {
  try {
    const entry = JSON.parse(await kv?.get(key, { cacheTtl: KV_MIN_TTL }) ?? "null");
    if (entry?.value && entry.freshUntil > Date.now()) return entry.value;
  } catch { /* Refresh if cache is unavailable or malformed. */ }
  const value = await run();
  try {
    await kv?.put(key, JSON.stringify({ value, freshUntil: Date.now() + seconds * 1000 }), {
      expirationTtl: KV_MIN_TTL,
    });
  } catch { /* A cache write failure does not invalidate the report. */ }
  return value;
}

export async function tokenIntel(mint, { env = {}, fetchImpl = fetch } = {}) {
  return cached(env.FORENSICS_RPC_CACHE_KV, "intel:mint:" + mint, 30, async () => {
    const now = Date.now();
    const [chain, dex, jup, rug] = await Promise.all([
      source((signal) => auditMint(mint, { env, fetchImpl, signal })),
      dexScreener(mint, fetchImpl, now), jupiter(mint, fetchImpl), rugCheck(mint, fetchImpl),
    ]);
    return {
      mode: "token_intel", mint, network: getConfig(env).solanaNetworkCaip2, checkedAt: new Date(now).toISOString(),
      onChain: chain.value, dexScreener: dex.value, jupiter: jup.value, rugCheck: rug.value,
      sourceStatus: { onChain: chain.status, dexScreener: dex.status, jupiter: jup.status, rugCheck: rug.status },
      ...compositeRisk(chain.value, dex.value, rug.value),
    };
  });
}

export async function trendingTrenches(limit, { env = {}, fetchImpl = fetch } = {}) {
  return cached(env.FORENSICS_RPC_CACHE_KV, "trenches:trending:" + limit, 45, async () => {
    const config = getConfig(env);
    const boosts = await source(async (signal) => {
      const data = await publicJson(DEX + "/token-boosts/top/v1", fetchImpl, signal);
      if (!Array.isArray(data)) throw new Error("Unexpected boost list");
      return data;
    });
    const tokens = new Map();
    for (const boost of boosts.value ?? []) {
      if (boost?.chainId !== "solana" || !isValidSolanaAddress(boost.tokenAddress) || tokens.has(boost.tokenAddress)) continue;
      tokens.set(boost.tokenAddress, { amount: num(boost.amount), totalAmount: num(boost.totalAmount) });
      if (tokens.size === limit) break;
    }
    const mints = [...tokens.keys()];
    const now = Date.now();
    // One RPC request for the page; public pair/risk requests run alongside it.
    const accounts = mints.length ? source(async (signal) => {
      const result = await solanaRpcCall("getMultipleAccounts", [mints, { encoding: "jsonParsed", commitment: "confirmed" }],
        { env, fetchImpl, signal });
      if (!Array.isArray(result.result?.value) || result.result.value.length !== mints.length) {
        throw new Error("Missing RPC accounts");
      }
      return result.result.value;
    }) : Promise.resolve({ status: "no_data", value: null });
    const items = await Promise.all(mints.map(async (mint, index) => {
      const [dex, rug, chain] = await Promise.all([dexScreener(mint, fetchImpl, now), rugCheck(mint, fetchImpl), accounts]);
      let onChain = null;
      if (chain.value?.[index]) {
        try {
          const { mintAuthority, freezeAuthority, program, programId, isToken2022 } = parseMintAccountValue(mint, chain.value[index], config);
          onChain = { mintAuthority, freezeAuthority, program, programId, isToken2022 };
        } catch { /* Not a parsed SPL mint. */ }
      }
      return {
        mint, boost: tokens.get(mint), dexScreener: dex.value, rugCheck: rug.value, onChain,
        sourceStatus: {
          dexScreener: dex.status, rugCheck: rug.status,
          onChain: onChain ? "ok" : chain.status === "ok" ? "no_data" : chain.status,
        },
      };
    }));
    return { mode: "trenches_trending", network: config.solanaNetworkCaip2, checkedAt: new Date(now).toISOString(),
      limit, count: items.length, source: "dexscreener_token_boosts", sourceStatus: { boosts: boosts.status }, items };
  });
}
