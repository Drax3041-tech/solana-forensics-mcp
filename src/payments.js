import { CREDIT_PACKS, DEFAULTS, getConfig } from "./config.js";
import { isValidSolanaSignature, solanaRpcCall } from "./solana.js";

export function encodeBase64Json(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64Json(b64) {
  if (typeof b64 !== "string" || !b64.trim()) {
    return null;
  }
  try {
    const normalized = b64.trim().replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomHex(byteLength = 16) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function checkUsdcAtaInitialized(env = {}, fetchImpl = fetch) {
  const config = getConfig(env);
  if (config.usdcAtaInitializedMode === "true") {
    return {
      initialized: true,
      cached: false,
      source: "env_override",
      checkedAt: new Date().toISOString(),
      usdcAta: config.usdcAta,
    };
  }
  if (config.usdcAtaInitializedMode === "false") {
    return {
      initialized: false,
      cached: false,
      source: "env_override",
      checkedAt: new Date().toISOString(),
      usdcAta: config.usdcAta,
    };
  }

  const kv = env.FORENSICS_RPC_CACHE_KV;
  const cacheKey = `ata:usdc:${config.usdcAta}`;

  if (kv && typeof kv.get === "function") {
    try {
      const raw = await kv.get(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed.initialized === "boolean") {
          return {
            initialized: parsed.initialized,
            cached: true,
            checkedAt: parsed.checkedAt,
            usdcAta: config.usdcAta,
          };
        }
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  let initialized = false;
  try {
    const resp = await solanaRpcCall(
      "getAccountInfo",
      [config.usdcAta, { encoding: "jsonParsed", commitment: "confirmed" }],
      { env, fetchImpl, bypassCache: true }
    );
    const val = resp.result?.value;
    initialized = Boolean(
      val &&
        (val.owner === config.splTokenProgram || val.owner === config.token2022Program) &&
        val?.data?.parsed?.type === "account"
    );
  } catch {
    // Fail safe: never advertise USDC if RPC probe failed
    initialized = false;
  }

  const record = {
    initialized,
    checkedAt: new Date().toISOString(),
  };

  if (kv && typeof kv.put === "function") {
    try {
      const ttl = initialized ? 86_400 : Math.max(60, config.usdcAtaCacheTtlSeconds);
      await kv.put(cacheKey, JSON.stringify(record), {
        expirationTtl: ttl,
      });
    } catch {
      // Non-fatal
    }
  }

  return {
    initialized,
    cached: false,
    checkedAt: record.checkedAt,
    usdcAta: config.usdcAta,
  };
}

export async function getFacilitatorInfo(env = {}, fetchImpl = fetch) {
  const config = getConfig(env);
  const kv = env.FORENSICS_RPC_CACHE_KV;
  const cacheKey = `facilitator:supported:${config.solanaNetworkCaip2}`;

  if (kv && typeof kv.get === "function") {
    try {
      const raw = await kv.get(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.url && parsed.feePayer && parsed.name === "payai") {
          return { ...parsed, cached: true };
        }
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  const candidates = [
    { url: config.primaryFacilitatorUrl, name: "payai", fallbackFeePayer: DEFAULTS.fallbackPayAiFeePayer },
    { url: config.fallbackFacilitatorUrl, name: "dexter", fallbackFeePayer: DEFAULTS.fallbackDexterFeePayer },
  ];

  for (const cand of candidates) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      let res;
      try {
        res = await fetchImpl(`${cand.url.replace(/\/+$/, "")}/supported`, {
          method: "GET",
          headers: { accept: "application/json", "user-agent": "Octopus-SolanaForensicsMCP/1.1" },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) continue;
      const body = await res.json();
      const kinds = Array.isArray(body?.kinds) ? body.kinds : [];
      const match = kinds.find(
        (k) =>
          Number(k.x402Version) === 2 &&
          k.scheme === "exact" &&
          k.network === config.solanaNetworkCaip2 &&
          k.extra?.feePayer
      );

      if (match) {
        const info = {
          name: cand.name,
          url: cand.url.replace(/\/+$/, ""),
          feePayer: match.extra.feePayer,
          recentBlockhash: match.extra.recentBlockhash || null,
          checkedAt: new Date().toISOString(),
        };
        if (cand.name === "payai" && kv && typeof kv.put === "function") {
          try {
            await kv.put(cacheKey, JSON.stringify(info), {
              expirationTtl: Math.max(60, config.facilitatorCacheTtlSeconds),
            });
          } catch {
            // Non-fatal
          }
        }
        return { ...info, cached: false };
      }
    } catch {
      // Try fallback facilitator
    }
  }

  return {
    name: "payai",
    url: config.primaryFacilitatorUrl.replace(/\/+$/, ""),
    feePayer: DEFAULTS.fallbackPayAiFeePayer,
    recentBlockhash: null,
    checkedAt: new Date().toISOString(),
    cached: false,
    fallback: true,
  };
}

export async function getSecondaryFacilitatorInfo(env = {}, fetchImpl = fetch) {
  const config = getConfig(env);
  const base = config.fallbackFacilitatorUrl ? config.fallbackFacilitatorUrl.replace(/\/+$/, "") : "";
  const primaryBase = config.primaryFacilitatorUrl ? config.primaryFacilitatorUrl.replace(/\/+$/, "") : "";
  if (!base || base === primaryBase) {
    return {
      configured: false,
      name: null,
      url: null,
      feePayer: null,
      cached: false,
    };
  }

  const kv = env.FORENSICS_RPC_CACHE_KV;
  const cacheKey = `facilitator:supported:secondary:${base}:${config.solanaNetworkCaip2}`;
  if (kv && typeof kv.get === "function") {
    try {
      const raw = await kv.get(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.url && parsed.feePayer) {
          return { ...parsed, configured: true, cached: true };
        }
      }
    } catch {
      // Ignore corrupt cache
    }
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let res;
    try {
      res = await fetchImpl(`${base}/supported`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      const body = await res.json();
      const kinds = Array.isArray(body?.kinds) ? body.kinds : [];
      const match = kinds.find(
        (k) =>
          Number(k.x402Version) === 2 &&
          k.scheme === "exact" &&
          k.network === config.solanaNetworkCaip2 &&
          k.extra?.feePayer
      );
      if (match) {
        const info = {
          configured: true,
          name: base.includes("dexter.cash") ? "dexter" : "secondary",
          url: base,
          feePayer: match.extra.feePayer,
          recentBlockhash: match.extra.recentBlockhash || null,
          checkedAt: new Date().toISOString(),
        };
        if (kv && typeof kv.put === "function") {
          try {
            await kv.put(cacheKey, JSON.stringify(info), {
              expirationTtl: Math.max(60, config.facilitatorCacheTtlSeconds),
            });
          } catch {
            // Non-fatal
          }
        }
        return { ...info, cached: false };
      }
    }
  } catch {
    // Fall through to static Dexter fallback when configured for Dexter
  }

  if (base.includes("dexter.cash")) {
    return {
      configured: true,
      name: "dexter",
      url: base,
      feePayer: DEFAULTS.fallbackDexterFeePayer,
      recentBlockhash: null,
      checkedAt: new Date().toISOString(),
      cached: false,
      fallback: true,
    };
  }

  return {
    configured: false,
    name: null,
    url: base,
    feePayer: null,
    cached: false,
  };
}

export async function getSolPriceUsd(env = {}, fetchImpl = fetch) {
  const config = getConfig(env);
  const kv = env.FORENSICS_RPC_CACHE_KV;
  const cacheKey = "price:sol_usd";

  if (kv && typeof kv.get === "function") {
    try {
      const raw = await kv.get(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed.priceUsd) && parsed.priceUsd > 0) {
          return { ...parsed, cached: true };
        }
      }
    } catch {
      // Ignore
    }
  }

  const sources = [
    {
      name: "coinbase",
      url: "https://api.coinbase.com/v2/prices/SOL-USD/spot",
      extract: (d) => Number.parseFloat(d?.data?.amount),
    },
    {
      name: "binance",
      url: "https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT",
      extract: (d) => Number.parseFloat(d?.price),
    },
  ];

  for (const src of sources) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      let res;
      try {
        res = await fetchImpl(src.url, {
          headers: { accept: "application/json" },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) continue;
      const data = await res.json();
      const priceUsd = src.extract(data);
      if (Number.isFinite(priceUsd) && priceUsd > 1 && priceUsd < 100000) {
        const record = {
          priceUsd: Math.round(priceUsd * 100) / 100,
          source: src.name,
          checkedAt: new Date().toISOString(),
        };
        if (kv && typeof kv.put === "function") {
          try {
            await kv.put(cacheKey, JSON.stringify(record), {
              expirationTtl: Math.max(60, config.solPriceCacheTtlSeconds),
            });
          } catch {
            // Non-fatal
          }
        }
        return { ...record, cached: false };
      }
    } catch {
      // Try next price source
    }
  }

  return {
    priceUsd: config.fallbackSolPriceUsd,
    source: "fallback",
    checkedAt: new Date().toISOString(),
    cached: false,
  };
}

export function buildBazaarExtension({
  type = "http",
  method = "GET",
  queryParams = null,
  queryParamsSchema = null,
  pathParams = null,
  pathParamsSchema = null,
  routeTemplate = null,
  bodyType = "json",
  body = null,
  bodySchema = null,
  toolName = null,
  description = null,
  transport = "streamable-http",
  inputSchema = null,
  example = null,
  outputExample = {},
} = {}) {
  if (type === "mcp" && toolName) {
    const mcpSchema = inputSchema || { type: "object", properties: {} };
    return {
      info: {
        input: {
          type: "mcp",
          toolName,
          ...(description ? { description } : {}),
          transport,
          inputSchema: mcpSchema,
          ...(example !== undefined && example !== null ? { example } : {}),
        },
        output: {
          type: "json",
          example: outputExample,
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input"],
        properties: {
          input: {
            type: "object",
            required: ["type", "toolName", "inputSchema"],
            additionalProperties: false,
            properties: {
              type: { type: "string", const: "mcp" },
              toolName: { type: "string" },
              ...(description ? { description: { type: "string" } } : {}),
              transport: { type: "string", enum: ["streamable-http", "sse"] },
              inputSchema: { type: "object" },
              ...(example !== undefined && example !== null ? { example: { type: "object" } } : {}),
            },
          },
          output: {
            type: "object",
            required: ["type"],
            properties: {
              type: { type: "string" },
              example: { type: "object" },
            },
          },
        },
      },
    };
  }

  const upperMethod = String(method || "GET").toUpperCase();
  const isBodyMethod = upperMethod === "POST" || upperMethod === "PUT" || upperMethod === "PATCH";
  const input = isBodyMethod
    ? {
        type: "http",
        method: upperMethod,
        bodyType: bodyType || "json",
        body: body || {},
        ...(pathParams ? { pathParams } : {}),
      }
    : {
        type: "http",
        method: upperMethod,
        ...(queryParams ? { queryParams } : {}),
        ...(pathParams ? { pathParams } : {}),
      };

  const inputProps = {
    type: { type: "string", const: "http" },
    method: { type: "string", enum: [upperMethod] },
    ...(isBodyMethod
      ? {
          bodyType: { type: "string", enum: [bodyType || "json"] },
          body: {
            type: "object",
            ...(bodySchema && typeof bodySchema === "object" ? bodySchema : {}),
          },
        }
      : {}),
    ...(!isBodyMethod && (queryParams || queryParamsSchema)
      ? {
          queryParams: {
            type: "object",
            ...(queryParamsSchema && typeof queryParamsSchema === "object" ? queryParamsSchema : {}),
          },
        }
      : {}),
    ...(pathParams || pathParamsSchema
      ? {
          pathParams: {
            type: "object",
            ...(pathParamsSchema && typeof pathParamsSchema === "object" ? pathParamsSchema : {}),
          },
        }
      : {}),
  };

  return {
    ...(routeTemplate ? { routeTemplate } : {}),
    info: {
      input,
      output: {
        type: "json",
        example: outputExample,
      },
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["input"],
      properties: {
        input: {
          type: "object",
          required: isBodyMethod ? ["type", "method", "bodyType", "body"] : ["type", "method"],
          additionalProperties: false,
          properties: inputProps,
        },
        output: {
          type: "object",
          required: ["type"],
          properties: {
            type: { type: "string" },
            example: { type: "object" },
          },
        },
      },
    },
  };
}

export function buildX402PaymentRequired({
  resourceUrl,
  description,
  amountAtomic,
  method = "GET",
  inputSchema = {},
  outputExample = {},
  bazaarExtension = null,
  feePayer,
  secondaryFeePayer = null,
  usdcAtaInitialized = false,
  env = {},
}) {
  const config = getConfig(env);
  const usdcOption = {
    scheme: "exact",
    network: config.solanaNetworkCaip2,
    amount: String(amountAtomic),
    asset: config.usdcMint,
    payTo: config.settlementWallet,
    maxTimeoutSeconds: 60,
    extra: {
      feePayer,
    },
  };
  const usdcSecondaryOption =
    usdcAtaInitialized && secondaryFeePayer && secondaryFeePayer !== feePayer
      ? {
          ...usdcOption,
          extra: {
            feePayer: secondaryFeePayer,
          },
        }
      : null;
  const usdtOption = {
    scheme: "exact",
    network: config.solanaNetworkCaip2,
    amount: String(amountAtomic),
    asset: config.usdtMint,
    payTo: config.settlementWallet,
    maxTimeoutSeconds: 60,
    extra: {
      feePayer,
    },
  };

  const accepts = usdcAtaInitialized
    ? [usdcOption, ...(usdcSecondaryOption ? [usdcSecondaryOption] : []), usdtOption]
    : [usdtOption];

  return {
    x402Version: 2,
    error: "PAYMENT-SIGNATURE header (x402 v2), X-API-Key, or X-Solana-Tx proof is required",
    resource: {
      url: resourceUrl,
      description,
      mimeType: "application/json",
      serviceName: config.serviceName,
      tags: ["solana", "token-2022", "security", "payment-receipts", "mcp"],
    },
    accepts,
    extensions: {
      bazaar:
        bazaarExtension ||
        buildBazaarExtension({
          type: "http",
          method,
          queryParams: inputSchema?.queryParams || null,
          pathParams: inputSchema?.pathParams || null,
          bodyType: inputSchema?.bodyType || "json",
          body: inputSchema?.body || inputSchema?.bodyFields || null,
          outputExample,
        }),
    },
  };
}

export function extractVerifiedSolanaPayment(tx, config, solPriceUsd) {
  if (!tx || !tx.meta) {
    return null;
  }

  const wallet = config.settlementWallet;
  const accountKeys = tx?.transaction?.message?.accountKeys || [];
  const keyStrings = accountKeys.map((k) => (typeof k === "string" ? k : k?.pubkey || ""));

  // 1. Native SOL delta to settlement wallet
  let solDeltaLamports = 0n;
  const walletIdx = keyStrings.indexOf(wallet);
  if (
    walletIdx >= 0 &&
    Array.isArray(tx.meta.preBalances) &&
    Array.isArray(tx.meta.postBalances) &&
    tx.meta.preBalances[walletIdx] !== undefined &&
    tx.meta.postBalances[walletIdx] !== undefined
  ) {
    const pre = BigInt(tx.meta.preBalances[walletIdx]);
    const post = BigInt(tx.meta.postBalances[walletIdx]);
    if (post > pre) {
      solDeltaLamports = post - pre;
    }
  }

  // 2. SPL Token balance deltas (USDT and USDC) where owner === settlementWallet
  const computeTokenDelta = (mintAddress) => {
    const preMap = new Map();
    for (const entry of tx.meta.preTokenBalances || []) {
      if (entry.mint === mintAddress && entry.owner === wallet) {
        const key = String(entry.accountIndex);
        preMap.set(key, BigInt(entry?.uiTokenAmount?.amount || "0"));
      }
    }
    let delta = 0n;
    const seenPost = new Set();
    for (const entry of tx.meta.postTokenBalances || []) {
      if (entry.mint === mintAddress && entry.owner === wallet) {
        const key = String(entry.accountIndex);
        seenPost.add(key);
        const postAmt = BigInt(entry?.uiTokenAmount?.amount || "0");
        const preAmt = preMap.get(key) ?? 0n;
        if (postAmt > preAmt) {
          delta += postAmt - preAmt;
        }
      }
    }
    return delta;
  };

  const usdtDeltaAtomic = computeTokenDelta(config.usdtMint);
  const usdcDeltaAtomic = computeTokenDelta(config.usdcMint);

  const candidates = [];
  if (usdtDeltaAtomic > 0n) {
    candidates.push({
      asset: "USDT",
      mint: config.usdtMint,
      amountAtomic: usdtDeltaAtomic.toString(),
      amountUi: Number(usdtDeltaAtomic) / 1e6,
      usdValue: Number(usdtDeltaAtomic) / 1e6,
    });
  }
  if (usdcDeltaAtomic > 0n) {
    candidates.push({
      asset: "USDC",
      mint: config.usdcMint,
      amountAtomic: usdcDeltaAtomic.toString(),
      amountUi: Number(usdcDeltaAtomic) / 1e6,
      usdValue: Number(usdcDeltaAtomic) / 1e6,
    });
  }
  if (solDeltaLamports > 0n) {
    const solUi = Number(solDeltaLamports) / 1e9;
    candidates.push({
      asset: "SOL",
      mint: "native",
      amountAtomic: solDeltaLamports.toString(),
      amountUi: Number(solUi.toFixed(9)),
      usdValue: Math.round(solUi * solPriceUsd * 10000) / 10000,
      solPriceUsd,
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => b.usdValue - a.usdValue);
  return candidates[0];
}

export async function verifyDirectSolanaTx({
  txSignature,
  requiredUsd,
  purpose = "single_call",
  env = {},
  fetchImpl = fetch,
}) {
  const config = getConfig(env);
  const sig = typeof txSignature === "string" ? txSignature.trim() : "";

  if (!isValidSolanaSignature(sig)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_TX_SIGNATURE",
      error: "Invalid Solana base58 transaction signature format",
    };
  }

  const replayKv = env.FORENSICS_PAYMENT_REPLAY_KV;
  if (!replayKv || typeof replayKv.get !== "function" || typeof replayKv.put !== "function") {
    return {
      ok: false,
      status: 503,
      code: "REPLAY_STORE_UNAVAILABLE",
      error: "Payment replay protection KV store is unavailable",
    };
  }

  const replayKey = `tx:${sig}`;
  const existing = await replayKv.get(replayKey);
  if (existing) {
    return {
      ok: false,
      status: 409,
      code: "TX_ALREADY_REDEEMED",
      error: "This Solana transaction signature has already been redeemed",
    };
  }

  let txResp;
  try {
    txResp = await solanaRpcCall(
      "getTransaction",
      [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
      { env, fetchImpl, bypassCache: true }
    );
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: "SOLANA_RPC_UNAVAILABLE",
      error: `Could not verify transaction via Solana RPC: ${err?.message || String(err)}`,
    };
  }

  const tx = txResp.result;
  if (!tx) {
    return {
      ok: false,
      status: 402,
      code: "TX_NOT_FOUND",
      error: "Transaction not found or not yet confirmed on Solana mainnet",
    };
  }

  if (!tx.meta || tx.meta.err !== null) {
    return {
      ok: false,
      status: 402,
      code: "TX_FAILED_ON_CHAIN",
      error: "Solana transaction failed on-chain (meta.err is non-null)",
    };
  }

  const priceInfo = await getSolPriceUsd(env, fetchImpl);
  const payment = extractVerifiedSolanaPayment(tx, config, priceInfo.priceUsd);
  if (!payment) {
    return {
      ok: false,
      status: 402,
      code: "NO_ELIGIBLE_TRANSFER",
      error: `No verified SOL, USDT, or USDC credit to ${config.settlementWallet} found in transaction`,
    };
  }

  const minAcceptedUsd =
    payment.asset === "SOL"
      ? requiredUsd * (1 - config.solSlippageTolerance)
      : requiredUsd - 1e-6;

  if (payment.usdValue < minAcceptedUsd) {
    return {
      ok: false,
      status: 402,
      code: "INSUFFICIENT_PAYMENT_AMOUNT",
      error: `Verified ${payment.asset} payment ($${payment.usdValue.toFixed(4)}) is below required $${requiredUsd.toFixed(2)} USD`,
      verifiedPayment: payment,
    };
  }

  // Re-check replay immediately before write (best-effort atomicity on KV)
  const raceCheck = await replayKv.get(replayKey);
  if (raceCheck) {
    return {
      ok: false,
      status: 409,
      code: "TX_ALREADY_REDEEMED",
      error: "This Solana transaction signature has already been redeemed",
    };
  }

  await replayKv.put(
    replayKey,
    JSON.stringify({
      status: "redeemed",
      purpose,
      txSignature: sig,
      slot: tx.slot ?? null,
      blockTime: tx.blockTime ?? null,
      asset: payment.asset,
      mint: payment.mint,
      amountAtomic: payment.amountAtomic,
      usdValue: payment.usdValue,
      redeemedAt: new Date().toISOString(),
    })
  );

  // If a buyer just sent USDC directly, our canonical USDC ATA is now initialized!
  if (payment.asset === "USDC" && env.FORENSICS_RPC_CACHE_KV?.delete) {
    try {
      await env.FORENSICS_RPC_CACHE_KV.delete(`ata:usdc:${config.usdcAta}`);
    } catch {
      // Non-fatal
    }
  }

  return {
    ok: true,
    txSignature: sig,
    slot: tx.slot ?? null,
    blockTime: tx.blockTime ?? null,
    payment,
    priceSource: priceInfo.source,
  };
}

export async function redeemApiKeyFromTx({ txSignature, packId = null, env = {}, fetchImpl = fetch }) {
  const keysKv = env.FORENSICS_API_KEYS_KV;
  if (!keysKv || typeof keysKv.put !== "function") {
    return {
      ok: false,
      status: 503,
      code: "API_KEY_STORE_UNAVAILABLE",
      error: "API key KV store is unavailable",
    };
  }

  let requestedPack = null;
  if (packId !== null && packId !== undefined && String(packId).trim() !== "") {
    const normalizedPack = String(packId).trim() === "starter_2" ? "receipt_kit" : String(packId).trim();
    requestedPack = CREDIT_PACKS[normalizedPack] || null;
    if (!requestedPack) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_PACK",
        error: `Unknown pack '${packId}'. Valid packs: ${Object.keys(CREDIT_PACKS).join(", ")}`,
      };
    }
  }

  const requiredUsd = requestedPack ? requestedPack.usd : CREDIT_PACKS.receipt_kit.usd;
  const verification = await verifyDirectSolanaTx({
    txSignature,
    requiredUsd,
    purpose: requestedPack ? `pack:${requestedPack.id}` : "pack:auto",
    env,
    fetchImpl,
  });

  if (!verification.ok) {
    return verification;
  }

  let grantedPack = requestedPack;
  if (!grantedPack) {
    const usd = verification.payment.usdValue;
    const tol = verification.payment.asset === "SOL" ? 1 - DEFAULTS.solSlippageTolerance : 0.999999;
    if (usd >= CREDIT_PACKS.pro_30d.usd * tol) {
      grantedPack = CREDIT_PACKS.pro_30d;
    } else if (usd >= CREDIT_PACKS.builder.usd * tol) {
      grantedPack = CREDIT_PACKS.builder;
    } else {
      grantedPack = CREDIT_PACKS.receipt_kit;
    }
  }

  const apiKey = `sf_live_${randomHex(16)}`;
  const keyHash = await sha256Hex(apiKey);
  const nowMs = Date.now();
  const expiresAt = grantedPack.ttlDays
    ? new Date(nowMs + grantedPack.ttlDays * 86400 * 1000).toISOString()
    : null;

  const keyRecord = {
    packId: grantedPack.id,
    packName: grantedPack.name,
    callsTotal: grantedPack.calls,
    callsRemaining: grantedPack.calls,
    includesFixturePack: Boolean(grantedPack.includesFixturePack),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt,
    txSignature: verification.txSignature,
    payment: verification.payment,
    active: true,
  };

  const putOpts = grantedPack.ttlDays
    ? { expirationTtl: Math.max(60, grantedPack.ttlDays * 86400) }
    : undefined;

  await keysKv.put(`key:${keyHash}`, JSON.stringify(keyRecord), putOpts);

  return {
    ok: true,
    status: 201,
    apiKey,
    pack: {
      id: grantedPack.id,
      name: grantedPack.name,
      usd: grantedPack.usd,
      callsTotal: grantedPack.calls,
      callsRemaining: grantedPack.calls,
      includesFixturePack: Boolean(grantedPack.includesFixturePack),
      expiresAt,
    },
    verification: {
      txSignature: verification.txSignature,
      slot: verification.slot,
      payment: verification.payment,
    },
    usage: {
      httpHeader: "X-API-Key: <apiKey> or Authorization: Bearer <apiKey>",
      mcpHeader: "Pass X-API-Key or Authorization: Bearer on POST /mcp",
      fixturePackEndpoint: "/v1/payment-receipts/fixtures?version=1",
    },
  };
}

export async function authenticateApiKey(rawKey, costCalls = 1, env = {}, options = {}) {
  const key = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!key || !key.startsWith("sf_live_")) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_API_KEY",
      error: "Invalid API key format",
    };
  }

  const keysKv = env.FORENSICS_API_KEYS_KV;
  if (!keysKv || typeof keysKv.get !== "function" || typeof keysKv.put !== "function") {
    return {
      ok: false,
      status: 503,
      code: "API_KEY_STORE_UNAVAILABLE",
      error: "API key store unavailable",
    };
  }

  const keyHash = await sha256Hex(key);
  const storageKey = `key:${keyHash}`;
  const rawRecord = await keysKv.get(storageKey);
  if (!rawRecord) {
    return {
      ok: false,
      status: 401,
      code: "API_KEY_NOT_FOUND",
      error: "API key not found or expired",
    };
  }

  let record;
  try {
    record = JSON.parse(rawRecord);
  } catch {
    return {
      ok: false,
      status: 500,
      code: "API_KEY_CORRUPT",
      error: "Stored API key record could not be parsed",
    };
  }

  if (!record.active) {
    return {
      ok: false,
      status: 403,
      code: "API_KEY_INACTIVE",
      error: "API key is inactive",
    };
  }

  if (record.expiresAt && Date.now() > Date.parse(record.expiresAt)) {
    return {
      ok: false,
      status: 402,
      code: "API_KEY_EXPIRED",
      error: "API key has expired; redeem a new Solana transaction at POST /v1/keys/redeem",
    };
  }

  const grantedFixtureEntitlement =
    Boolean(options.fixturePackAccess) && Boolean(record.includesFixturePack);
  const effectiveCost = grantedFixtureEntitlement ? 0 : costCalls;

  if (Number(record.callsRemaining || 0) < effectiveCost) {
    return {
      ok: false,
      status: 402,
      code: "API_KEY_EXHAUSTED",
      error: `Insufficient API credits remaining (${record.callsRemaining || 0} < ${effectiveCost})`,
    };
  }

  const updated = {
    ...record,
    callsRemaining: Number(record.callsRemaining || 0) - effectiveCost,
    ...(grantedFixtureEntitlement
      ? { fixturePackDownloads: Number(record.fixturePackDownloads || 0) + 1 }
      : {}),
    lastUsedAt: new Date().toISOString(),
  };

  let putOpts;
  if (record.expiresAt) {
    const remainingSec = Math.ceil((Date.parse(record.expiresAt) - Date.now()) / 1000);
    if (remainingSec > 0) {
      putOpts = { expirationTtl: Math.max(60, remainingSec) };
    }
  }
  await keysKv.put(storageKey, JSON.stringify(updated), putOpts);

  return {
    ok: true,
    packId: updated.packId,
    callsRemaining: updated.callsRemaining,
    includesFixturePack: Boolean(updated.includesFixturePack),
    expiresAt: updated.expiresAt,
  };
}

function resolveFacilitatorUrlForRequirement(requirement, config, facilitatorInfo, secondaryFacilitatorInfo = null) {
  const feePayer = requirement?.extra?.feePayer;
  if (feePayer && secondaryFacilitatorInfo?.feePayer === feePayer && secondaryFacilitatorInfo?.url) {
    return secondaryFacilitatorInfo.url.replace(/\/+$/, "");
  }
  if (feePayer && facilitatorInfo?.feePayer === feePayer && facilitatorInfo?.url) {
    return facilitatorInfo.url.replace(/\/+$/, "");
  }
  if (feePayer === DEFAULTS.fallbackDexterFeePayer) {
    return config.fallbackFacilitatorUrl.replace(/\/+$/, "");
  }
  return (facilitatorInfo?.url || config.primaryFacilitatorUrl).replace(/\/+$/, "");
}

export async function verifyAndSettleX402({
  paymentInput,
  paymentRequired,
  facilitatorInfo,
  secondaryFacilitatorInfo = null,
  env = {},
  fetchImpl = fetch,
}) {
  const config = getConfig(env);
  const paymentPayload =
    typeof paymentInput === "string" ? decodeBase64Json(paymentInput) : paymentInput;

  if (!paymentPayload || typeof paymentPayload !== "object") {
    return {
      ok: false,
      status: 402,
      code: "INVALID_X402_PAYLOAD",
      error: "Could not decode PAYMENT-SIGNATURE x402 payload",
    };
  }

  const submittedAccepted = paymentPayload.accepted || {};
  const matchedReq = (paymentRequired.accepts || []).find(
    (req) =>
      req.scheme === (submittedAccepted.scheme || "exact") &&
      req.network === (submittedAccepted.network || config.solanaNetworkCaip2) &&
      (!submittedAccepted.asset || req.asset === submittedAccepted.asset) &&
      (!submittedAccepted.payTo || req.payTo === submittedAccepted.payTo) &&
      (!submittedAccepted.extra?.feePayer || req.extra?.feePayer === submittedAccepted.extra.feePayer)
  );

  if (!matchedReq) {
    return {
      ok: false,
      status: 402,
      code: "UNSUPPORTED_PAYMENT_ASSET",
      error: "Submitted x402 payment asset/network does not match an active accepted requirement",
    };
  }

  const payloadHash = await sha256Hex(JSON.stringify(paymentPayload));
  const replayKv = env.FORENSICS_PAYMENT_REPLAY_KV;
  if (replayKv && typeof replayKv.get === "function") {
    const existing = await replayKv.get(`x402:${payloadHash}`);
    if (existing) {
      return {
        ok: false,
        status: 409,
        code: "X402_REPLAY_DETECTED",
        error: "x402 payment payload has already been settled",
      };
    }
  }

  const facilitatorUrl = resolveFacilitatorUrlForRequirement(
    matchedReq,
    config,
    facilitatorInfo,
    secondaryFacilitatorInfo
  );
  const body = JSON.stringify({
    x402Version: 2,
    paymentPayload,
    paymentRequirements: matchedReq,
  });

  // Step 1: /verify
  let verifyRes;
  try {
    verifyRes = await fetchImpl(`${facilitatorUrl}/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: "FACILITATOR_UNAVAILABLE",
      error: `x402 facilitator /verify failed: ${err?.message || String(err)}`,
    };
  }

  const verifyJson = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok || !verifyJson.isValid) {
    return {
      ok: false,
      status: 402,
      code: "X402_VERIFY_FAILED",
      error: verifyJson.invalidReason || verifyJson.error || `Facilitator rejected payment (HTTP ${verifyRes.status})`,
      details: verifyJson,
    };
  }

  // Step 2: /settle
  let settleRes;
  try {
    settleRes = await fetchImpl(`${facilitatorUrl}/settle`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      code: "FACILITATOR_SETTLE_UNAVAILABLE",
      error: `x402 facilitator /settle failed: ${err?.message || String(err)}`,
    };
  }

  const settleJson = await settleRes.json().catch(() => ({}));
  if (!settleRes.ok || !settleJson.success) {
    return {
      ok: false,
      status: 402,
      code: "X402_SETTLE_FAILED",
      error: settleJson.errorReason || settleJson.error || `Facilitator settlement failed (HTTP ${settleRes.status})`,
      details: settleJson,
    };
  }

  if (replayKv && typeof replayKv.put === "function") {
    try {
      await replayKv.put(
        `x402:${payloadHash}`,
        JSON.stringify({
          settledAt: new Date().toISOString(),
          transaction: settleJson.transaction || null,
          network: matchedReq.network,
          asset: matchedReq.asset,
          amount: matchedReq.amount,
        }),
        { expirationTtl: 86400 * 7 }
      );
    } catch {
      // Non-fatal
    }
  }

  const settlementResponse = {
    success: true,
    transaction: settleJson.transaction || "",
    network: settleJson.network || matchedReq.network,
    payer: settleJson.payer || verifyJson.payer || "",
    asset: matchedReq.asset,
    amount: matchedReq.amount,
  };

  return {
    ok: true,
    settlementResponse,
    paymentResponseHeader: encodeBase64Json(settlementResponse),
    facilitatorUrl,
  };
}

export function extractAuthFromRequest(request) {
  const apiKeyHeader = request.headers.get("x-api-key");
  const authHeader = request.headers.get("authorization");
  let apiKey = apiKeyHeader ? apiKeyHeader.trim() : null;
  if (!apiKey && authHeader && /^bearer\s+/i.test(authHeader)) {
    apiKey = authHeader.replace(/^bearer\s+/i, "").trim();
  }

  const solanaTx =
    request.headers.get("x-solana-tx")?.trim() ||
    request.headers.get("x-solana-tx-signature")?.trim() ||
    null;

  const paymentSignature =
    request.headers.get("payment-signature")?.trim() ||
    request.headers.get("x-payment")?.trim() ||
    null;

  return { apiKey, solanaTx, paymentSignature };
}

export async function authorizePaidRequest({
  request,
  mcpPaymentPayload = null,
  pricing,
  resourceUrl,
  method = "GET",
  inputSchema = {},
  outputExample = {},
  bazaarExtension = null,
  env = {},
  fetchImpl = fetch,
}) {
  const { apiKey, solanaTx, paymentSignature } = extractAuthFromRequest(request);

  // 1. API Key (Credit Pack)
  if (apiKey) {
    const res = await authenticateApiKey(apiKey, pricing.apiKeyCalls, env, {
      fixturePackAccess: Boolean(pricing.fixturePackAccess),
    });
    if (res.ok) {
      return {
        authorized: true,
        rail: "api_key",
        meta: {
          packId: res.packId,
          callsRemaining: res.callsRemaining,
          includesFixturePack: res.includesFixturePack,
          expiresAt: res.expiresAt,
        },
        responseHeaders: {
          "x-credits-remaining": String(res.callsRemaining),
        },
      };
    }
    return {
      authorized: false,
      status: res.status,
      errorBody: { ok: false, error: res.error, code: res.code },
    };
  }

  // 2. Direct single-call Solana Tx-Proof
  if (solanaTx) {
    const res = await verifyDirectSolanaTx({
      txSignature: solanaTx,
      requiredUsd: pricing.usd,
      purpose: `single:${pricing.id}`,
      env,
      fetchImpl,
    });
    if (res.ok) {
      return {
        authorized: true,
        rail: "solana_tx",
        meta: {
          txSignature: res.txSignature,
          asset: res.payment.asset,
          usdValue: res.payment.usdValue,
        },
        responseHeaders: {
          "x-solana-tx-verified": res.txSignature,
        },
      };
    }
    return {
      authorized: false,
      status: res.status,
      errorBody: { ok: false, error: res.error, code: res.code },
    };
  }

  // Build dynamic x402 v2 requirements (PayAI + Dexter feePayers + dynamic USDC ATA gate)
  const [facilitatorInfo, secondaryFacilitatorInfo, usdcAtaStatus] = await Promise.all([
    getFacilitatorInfo(env, fetchImpl),
    getSecondaryFacilitatorInfo(env, fetchImpl),
    checkUsdcAtaInitialized(env, fetchImpl),
  ]);

  const paymentRequired = buildX402PaymentRequired({
    resourceUrl,
    description: pricing.description,
    amountAtomic: pricing.atomicStable,
    method,
    inputSchema,
    outputExample,
    bazaarExtension,
    feePayer: facilitatorInfo.feePayer,
    secondaryFeePayer: secondaryFacilitatorInfo?.feePayer || null,
    usdcAtaInitialized: usdcAtaStatus.initialized,
    env,
  });

  // 3. x402 v2 PAYMENT-SIGNATURE header or MCP _meta["x402/payment"]
  const x402Input = mcpPaymentPayload || paymentSignature;
  if (x402Input) {
    const settled = await verifyAndSettleX402({
      paymentInput: x402Input,
      paymentRequired,
      facilitatorInfo,
      secondaryFacilitatorInfo,
      env,
      fetchImpl,
    });
    if (settled.ok) {
      return {
        authorized: true,
        rail: "x402",
        meta: {
          settlement: settled.settlementResponse,
          facilitatorUrl: settled.facilitatorUrl,
        },
        settlementResponse: settled.settlementResponse,
        responseHeaders: {
          "PAYMENT-RESPONSE": settled.paymentResponseHeader,
        },
      };
    }
    return {
      authorized: false,
      status: settled.status,
      paymentRequired,
      paymentRequiredHeader: encodeBase64Json(paymentRequired),
      errorBody: {
        ...paymentRequired,
        error: settled.error,
        code: settled.code,
      },
    };
  }

  // 4. Unpaid -> Return 402 Payment Required challenge
  const config = getConfig(env);
  return {
    authorized: false,
    status: 402,
    paymentRequired,
    paymentRequiredHeader: encodeBase64Json(paymentRequired),
    facilitatorInfo,
    secondaryFacilitatorInfo,
    usdcAtaInitialized: usdcAtaStatus.initialized,
    errorBody: {
      ...paymentRequired,
      alternatives: {
        directSolanaPay: {
          wallet: config.settlementWallet,
          acceptedAssets: ["SOL", "USDT", "USDC"],
          usdtMint: config.usdtMint,
          usdcMint: config.usdcMint,
          singleCallHeader: "X-Solana-Tx: <confirmed_mainnet_signature>",
          redeemPackEndpoint: "/v1/keys/redeem",
          packs: Object.values(CREDIT_PACKS),
        },
      },
    },
  };
}

export async function checkFreePreviewRateLimit(request, env = {}) {
  const config = getConfig(env);
  const limit = config.freePreviewDailyLimit;
  const kv = env.FORENSICS_RPC_CACHE_KV;

  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    return { allowed: true, limit, remaining: limit, used: 0 };
  }

  const rawIp =
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const ipHash = (await sha256Hex(rawIp)).slice(0, 24);
  const key = `rl:preview:${day}:${ipHash}`;

  let used = 0;
  try {
    const raw = await kv.get(key);
    if (raw) used = Number.parseInt(raw, 10) || 0;
  } catch {
    used = 0;
  }

  if (used >= limit) {
    return {
      allowed: false,
      limit,
      remaining: 0,
      used,
      resetDateUtc: `${day}T23:59:59Z`,
    };
  }

  const nextUsed = used + 1;
  try {
    await kv.put(key, String(nextUsed), { expirationTtl: 90000 });
  } catch {
    // Non-fatal
  }

  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - nextUsed),
    used: nextUsed,
    resetDateUtc: `${day}T23:59:59Z`,
  };
}
