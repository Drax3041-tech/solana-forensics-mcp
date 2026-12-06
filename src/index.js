import { LIMIT_INPUT, MINT_INPUT, parseTrendingLimit, tokenIntel, trendingTrenches } from "./intel.js";
import { CREDIT_PACKS, getConfig, PRICING, SAMPLE_RECEIPT_SIGNATURE, SAMPLE_RECEIPT_AMOUNT_ATOMIC } from "./config.js";
import {
  buildLlmsTxt,
  buildMcpServerCard,
  buildOpenApiSpec,
  buildWellKnownX402,
  buildX402Discovery,
  renderLandingPage,
} from "./discovery.js";
import { handleMcpRequest } from "./mcp.js";
import {
  authorizePaidRequest,
  buildBazaarExtension,
  checkFreePreviewRateLimit,
  checkUsdcAtaInitialized,
  extractAuthFromRequest,
  getFacilitatorInfo,
  getSecondaryFacilitatorInfo,
  getSolPriceUsd,
  redeemApiKeyFromTx,
} from "./payments.js";
import {
  buildPaymentFixturePack,
  buildPaymentReceiptSample,
  checkPaymentReceipt,
  validateReceiptCheckParams,
} from "./receipts.js";
import {
  auditMint,
  auditWallet,
  batchAuditMints,
  ForensicsError,
  isValidSolanaAddress,
  previewMint,
} from "./solana.js";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Authorization, X-API-Key, X-Solana-Tx, X-Solana-Tx-Signature, PAYMENT-SIGNATURE, X-PAYMENT, Mcp-Session-Id",
  "access-control-expose-headers":
    "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Credits-Remaining, X-Solana-Tx-Verified, X-RateLimit-Limit, X-RateLimit-Remaining",
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function paymentFailureResponse(auth) {
  const headers = {};
  if (auth.paymentRequiredHeader) {
    headers["PAYMENT-REQUIRED"] = auth.paymentRequiredHeader;
  }
  return jsonResponse(auth.errorBody, auth.status || 402, headers);
}

export async function handleRequest(request, env = {}, ctx = null, fetchImpl = fetch) {
  const url = new URL(request.url);
  const { pathname, origin } = url;
  const method = request.method.toUpperCase();
  const config = getConfig(env);

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  try {
    // 1. Landing Page
    if (method === "GET" && (pathname === "/" || pathname === "")) {
      const [facilitatorInfo, secondaryFacilitatorInfo, usdcAta] = await Promise.all([
        getFacilitatorInfo(env, fetchImpl),
        getSecondaryFacilitatorInfo(env, fetchImpl),
        checkUsdcAtaInitialized(env, fetchImpl),
      ]);
      const quote = await getSolPriceUsd(env, fetchImpl);
      return htmlResponse(
        renderLandingPage(origin, {
          solPriceUsd: quote.source === "fallback" ? null : quote.priceUsd,
          config,
          facilitatorInfo,
          secondaryFacilitatorInfo,
          usdcAtaInitialized: usdcAta.initialized,
        })
      );
    }

    // 2. Health
    if (method === "GET" && pathname === "/health") {
      const [facilitatorInfo, secondaryFacilitatorInfo, usdcAta] = await Promise.all([
        getFacilitatorInfo(env, fetchImpl),
        getSecondaryFacilitatorInfo(env, fetchImpl),
        checkUsdcAtaInitialized(env, fetchImpl),
      ]);
      const activeX402Assets = usdcAta.initialized
        ? [
            { symbol: "USDC", mint: config.usdcMint },
            { symbol: "USDT", mint: config.usdtMint },
          ]
        : [{ symbol: "USDT", mint: config.usdtMint }];
      const secondaryFeePayer = secondaryFacilitatorInfo?.feePayer || null;
      const hasDistinctSecondary = Boolean(
        secondaryFeePayer && secondaryFeePayer !== facilitatorInfo.feePayer && secondaryFacilitatorInfo?.url
      );

      return jsonResponse({
        ok: true,
        service: config.serviceName,
        version: config.serviceVersion,
        timestamp: new Date().toISOString(),
        network: config.solanaNetworkCaip2,
        settlementWallet: config.settlementWallet,
        kvBindings: {
          FORENSICS_PAYMENT_REPLAY_KV: Boolean(env.FORENSICS_PAYMENT_REPLAY_KV),
          FORENSICS_API_KEYS_KV: Boolean(env.FORENSICS_API_KEYS_KV),
          FORENSICS_RPC_CACHE_KV: Boolean(env.FORENSICS_RPC_CACHE_KV),
        },
        usdc_ata_initialized: usdcAta.initialized,
        usdc_ata_source: usdcAta.source || (usdcAta.cached ? "kv_cache" : "solana_rpc"),
        usdcAta: config.usdcAta,
        usdtAta: config.usdtAta,
        active_x402_assets: activeX402Assets,
        facilitator: {
          name: facilitatorInfo.name,
          url: facilitatorInfo.url,
          feePayer: facilitatorInfo.feePayer,
          ...(hasDistinctSecondary
            ? { secondaryUrl: secondaryFacilitatorInfo.url, secondaryFeePayer }
            : {}),
          cached: facilitatorInfo.cached,
        },
      });
    }

    // 3. Machine Discovery Surfaces
    if (method === "GET" && pathname === "/openapi.json") {
      const [facilitatorInfo, secondaryFacilitatorInfo, usdcAta] = await Promise.all([
        getFacilitatorInfo(env, fetchImpl),
        getSecondaryFacilitatorInfo(env, fetchImpl),
        checkUsdcAtaInitialized(env, fetchImpl),
      ]);
      return jsonResponse(
        buildOpenApiSpec(origin, {
          config,
          facilitatorInfo,
          secondaryFacilitatorInfo,
          usdcAtaInitialized: usdcAta.initialized,
        })
      );
    }

    if (method === "GET" && pathname === "/.well-known/mcp/server-card.json") {
      const [facilitatorInfo, secondaryFacilitatorInfo, usdcAta] = await Promise.all([
        getFacilitatorInfo(env, fetchImpl),
        getSecondaryFacilitatorInfo(env, fetchImpl),
        checkUsdcAtaInitialized(env, fetchImpl),
      ]);
      return jsonResponse(
        buildMcpServerCard(origin, {
          config,
          facilitatorInfo,
          secondaryFacilitatorInfo,
          usdcAtaInitialized: usdcAta.initialized,
        })
      );
    }

    if (method === "GET" && pathname === "/.well-known/x402.json") {
      const [facilitatorInfo, secondaryFacilitatorInfo, usdcAta] = await Promise.all([
        getFacilitatorInfo(env, fetchImpl),
        getSecondaryFacilitatorInfo(env, fetchImpl),
        checkUsdcAtaInitialized(env, fetchImpl),
      ]);
      return jsonResponse(
        buildX402Discovery(origin, {
          config,
          facilitatorInfo,
          secondaryFacilitatorInfo,
          usdcAtaInitialized: usdcAta.initialized,
        })
      );
    }

    if (method === "GET" && pathname === "/.well-known/x402") {
      return jsonResponse(buildWellKnownX402(origin, { config }), 200, {
        "cache-control": "public, max-age=120",
      });
    }

    if (method === "GET" && pathname === "/.well-known/paycheck.json") {
      return jsonResponse(
        {
          payTo: [config.settlementWallet],
          requests: {
            "/v1/payment-receipts/check": {
              method: "GET",
              query: {
                signature: "SXjHQQy8cdGttRdEyGuAQzmbr9ubF7CHzXrdHNoDdCRGmRmiDdZQVRYZsT1F6KLxxdS71hGMhppMQeD292psVn1",
                recipient: config.settlementWallet,
                asset: "USDT",
                min_amount: "5.98",
              },
            },
            "/v1/trenches/trending": {
              method: "GET",
              query: { limit: "5" },
            },
            "/v1/token/intel/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": {
              method: "GET",
            },
            "/v1/audit/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": {
              method: "GET",
            },
          },
        },
        200,
        { "cache-control": "public, max-age=300" }
      );
    }

    if (method === "GET" && pathname === "/llms.txt") {
      const [facilitatorInfo, secondaryFacilitatorInfo, usdcAta] = await Promise.all([
        getFacilitatorInfo(env, fetchImpl),
        getSecondaryFacilitatorInfo(env, fetchImpl),
        checkUsdcAtaInitialized(env, fetchImpl),
      ]);
      return new Response(
        buildLlmsTxt(origin, {
          config,
          facilitatorInfo,
          secondaryFacilitatorInfo,
          usdcAtaInitialized: usdcAta.initialized,
        }),
        {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "public, max-age=120",
            ...CORS_HEADERS,
          },
        }
      );
    }

    // 4. Free Preview Endpoint: GET /v1/preview or GET /v1/preview/mint/:mint
    if (method === "GET" && (pathname === "/v1/preview" || pathname.startsWith("/v1/preview/mint/"))) {
      const mintParam =
        pathname === "/v1/preview"
          ? (url.searchParams.get("mint") || config.defaultPreviewMint).trim()
          : decodeURIComponent(pathname.slice("/v1/preview/mint/".length)).trim();

      if (!isValidSolanaAddress(mintParam)) {
        return jsonResponse(
          {
            ok: false,
            code: "INVALID_ADDRESS",
            error: `Invalid Solana base58 mint address: ${mintParam}`,
          },
          400
        );
      }

      const rl = await checkFreePreviewRateLimit(request, env);
      const rlHeaders = {
        "x-ratelimit-limit": String(rl.limit),
        "x-ratelimit-remaining": String(rl.remaining),
      };

      if (!rl.allowed) {
        return jsonResponse(
          {
            ok: false,
            code: "RATE_LIMIT_EXCEEDED",
            error: `Free preview daily limit (${rl.limit}/day/IP) reached. Upgrade via /v1/audit/mint/${mintParam} ($0.01) or credit packs at /v1/keys/redeem`,
            limit: rl.limit,
            resetDateUtc: rl.resetDateUtc,
          },
          429,
          rlHeaders
        );
      }

      const result = await previewMint(mintParam, { env, fetchImpl });
      return jsonResponse(result, 200, rlHeaders);
    }

    // Paid token intel and trending: challenge before any market/audit/cache work.
    const intelPrefix = "/v1/token/intel/";
    const isIntel = pathname.startsWith(intelPrefix);
    if (method === "GET" && (isIntel || pathname === "/v1/trenches/trending")) {
      // Base58 needs no URL escaping; reject malformed/extra path segments without decoding.
      const mint = isIntel ? pathname.slice(intelPrefix.length) : null;
      if (isIntel && !isValidSolanaAddress(mint)) {
        return jsonResponse({ ok: false, code: "INVALID_ADDRESS", error: "Expected a Solana base58 mint address" }, 400);
      }
      let limit = LIMIT_INPUT.default;
      if (!isIntel && Object.values(extractAuthFromRequest(request)).some(Boolean)) {
        limit = parseTrendingLimit(url.searchParams.get("limit"));
      }
      const input = isIntel ? { pathParams: { mint } } : { queryParams: { limit: String(limit) } };
      const pricing = isIntel ? PRICING.tokenIntel : PRICING.trenchesTrending;
      const outputExample = isIntel
        ? { mode: "token_intel", mint, compositeRiskScore: 30, verdict: "CAUTION" }
        : { mode: "trenches_trending", limit, count: 0, items: [] };
      const auth = await authorizePaidRequest({
        request, pricing, resourceUrl: origin + pathname + (isIntel ? "" : url.search),
        method: "GET", inputSchema: input, outputExample, env, fetchImpl,
        bazaarExtension: buildBazaarExtension({
          type: "http", method: "GET", ...input, outputExample,
          ...(isIntel ? {
            routeTemplate: intelPrefix + ":mint",
            pathParamsSchema: { properties: { mint: MINT_INPUT }, required: ["mint"] },
          } : {
            queryParamsSchema: { properties: { limit: { type: "string", pattern: "^(?:[1-9]|10)$", default: "5", examples: ["5"] } } },
          }),
        }),
      });
      if (!auth.authorized) return paymentFailureResponse(auth);
      const result = isIntel ? await tokenIntel(mint, { env, fetchImpl }) : await trendingTrenches(limit, { env, fetchImpl });
      return jsonResponse({ ...result, paymentRail: auth.rail }, 200, auth.responseHeaders || {});
    }

    // 5. Paid Deep Mint Audit: GET /v1/audit/mint/:mint
    if (method === "GET" && pathname.startsWith("/v1/audit/mint/")) {
      const mint = decodeURIComponent(pathname.slice("/v1/audit/mint/".length)).trim();
      if (!isValidSolanaAddress(mint)) {
        return jsonResponse(
          { ok: false, code: "INVALID_ADDRESS", error: `Invalid Solana base58 mint address: ${mint}` },
          400
        );
      }

      const auth = await authorizePaidRequest({
        request,
        pricing: PRICING.auditMint,
        resourceUrl: `${origin}/v1/audit/mint/${mint}`,
        method: "GET",
        inputSchema: { pathParams: { mint } },
        outputExample: {
          mode: "deep_audit",
          mint,
          program: "spl-token-2022",
          riskScore: 85,
          riskLevel: "critical",
          findings: [],
        },
        bazaarExtension: buildBazaarExtension({
          type: "http",
          method: "GET",
          routeTemplate: "/v1/audit/mint/:mint",
          pathParams: { mint },
          pathParamsSchema: {
            properties: {
              mint: {
                type: "string",
                description: "Solana base58 SPL or Token-2022 mint address",
                examples: [config.defaultPreviewMint],
              },
            },
            required: ["mint"],
          },
          outputExample: {
            mode: "deep_audit",
            mint,
            program: "spl-token-2022",
            riskScore: 85,
            riskLevel: "critical",
            findings: [],
          },
        }),
        env,
        fetchImpl,
      });

      if (!auth.authorized) {
        return paymentFailureResponse(auth);
      }

      const result = await auditMint(mint, { env, fetchImpl });
      return jsonResponse({ ...result, paymentRail: auth.rail }, 200, auth.responseHeaders || {});
    }

    // 6. Paid Wallet Audit: GET /v1/audit/wallet/:address
    if (method === "GET" && pathname.startsWith("/v1/audit/wallet/")) {
      const address = decodeURIComponent(pathname.slice("/v1/audit/wallet/".length)).trim();
      if (!isValidSolanaAddress(address)) {
        return jsonResponse(
          { ok: false, code: "INVALID_ADDRESS", error: `Invalid Solana base58 wallet address: ${address}` },
          400
        );
      }

      const auth = await authorizePaidRequest({
        request,
        pricing: PRICING.auditWallet,
        resourceUrl: `${origin}/v1/audit/wallet/${address}`,
        method: "GET",
        inputSchema: { pathParams: { address } },
        outputExample: {
          mode: "wallet_audit",
          address,
          solBalance: { lamports: 56025790, sol: 0.05602579 },
          tokenSummary: {},
          flags: [],
        },
        bazaarExtension: buildBazaarExtension({
          type: "http",
          method: "GET",
          routeTemplate: "/v1/audit/wallet/:address",
          pathParams: { address },
          pathParamsSchema: {
            properties: {
              address: {
                type: "string",
                description: "Solana base58 wallet address",
                examples: [config.settlementWallet],
              },
            },
            required: ["address"],
          },
          outputExample: {
            mode: "wallet_audit",
            address,
            solBalance: { lamports: 56025790, sol: 0.05602579 },
            tokenSummary: {},
            flags: [],
          },
        }),
        env,
        fetchImpl,
      });

      if (!auth.authorized) {
        return paymentFailureResponse(auth);
      }

      const result = await auditWallet(address, { env, fetchImpl });
      return jsonResponse({ ...result, paymentRail: auth.rail }, 200, auth.responseHeaders || {});
    }

    // 7. Paid Batch Mint Audit: POST /v1/audit/batch
    if (method === "POST" && pathname === "/v1/audit/batch") {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, code: "INVALID_JSON", error: "Expected JSON body { mints: string[] }" }, 400);
      }

      const mints = body?.mints;
      if (!Array.isArray(mints) || mints.length === 0 || mints.length > 10) {
        return jsonResponse(
          { ok: false, code: "INVALID_BATCH_INPUT", error: "Body must include 'mints' array with 1 to 10 Solana addresses" },
          400
        );
      }
      for (const m of mints) {
        if (!isValidSolanaAddress(typeof m === "string" ? m.trim() : "")) {
          return jsonResponse(
            { ok: false, code: "INVALID_ADDRESS", error: `Invalid Solana base58 mint address: ${String(m)}` },
            400
          );
        }
      }

      const auth = await authorizePaidRequest({
        request,
        pricing: PRICING.auditBatch,
        resourceUrl: `${origin}/v1/audit/batch`,
        method: "POST",
        inputSchema: { bodyType: "json", bodyFields: { mints: "string[] (1..10)" } },
        outputExample: { mode: "batch_mint_audit", requestedCount: 2, results: [] },
        bazaarExtension: buildBazaarExtension({
          type: "http",
          method: "POST",
          bodyType: "json",
          body: { mints },
          bodySchema: {
            properties: {
              mints: {
                type: "array",
                items: { type: "string" },
                minItems: 1,
                maxItems: 10,
                examples: [[config.defaultPreviewMint]],
              },
            },
            required: ["mints"],
          },
          outputExample: { mode: "batch_mint_audit", requestedCount: 2, results: [] },
        }),
        env,
        fetchImpl,
      });

      if (!auth.authorized) {
        return paymentFailureResponse(auth);
      }

      const result = await batchAuditMints(mints, { env, fetchImpl });
      return jsonResponse({ ...result, paymentRail: auth.rail }, 200, auth.responseHeaders || {});
    }

    // 7b. Free Payment Receipt Sample & Schema: GET /v1/payment-receipts/sample
    if (method === "GET" && pathname === "/v1/payment-receipts/sample") {
      const sample = buildPaymentReceiptSample(origin, env);
      return jsonResponse(sample, 200, { "cache-control": "public, max-age=300" });
    }

    // 7c. Paid Solana Payment Receipt Check ($0.01): GET /v1/payment-receipts/check
    if (method === "GET" && pathname === "/v1/payment-receipts/check") {
      const rawParams = {
        signature: url.searchParams.get("signature") ?? "",
        recipient: url.searchParams.get("recipient") ?? "",
        mint: url.searchParams.get("mint") ?? "",
        amount_atomic: url.searchParams.get("amount_atomic") ?? "",
        reference: url.searchParams.get("reference") ?? "",
      };

      // Validate before charging when credentials are present; return 402 first on unauthenticated probes
      const { apiKey, solanaTx, paymentSignature } = extractAuthFromRequest(request);
      if (apiKey || solanaTx || paymentSignature) {
        validateReceiptCheckParams(rawParams);
      }

      const sampleQueryParams = {
        signature: rawParams.signature || SAMPLE_RECEIPT_SIGNATURE,
        recipient: rawParams.recipient || config.settlementWallet,
        ...(rawParams.mint ? { mint: rawParams.mint } : { mint: config.usdtMint }),
        amount_atomic: rawParams.amount_atomic || SAMPLE_RECEIPT_AMOUNT_ATOMIC,
        ...(rawParams.reference ? { reference: rawParams.reference } : {}),
      };
      const receiptCheckOutputExample = {
        schema_version: "1.0",
        mode: "payment_receipt_check",
        status: "verified",
        attestation_grade: Boolean(sampleQueryParams.reference),
        commitment: "finalized",
        mismatch_reasons: [],
      };
      const auth = await authorizePaidRequest({
        request,
        pricing: PRICING.receiptCheck,
        resourceUrl: `${origin}/v1/payment-receipts/check${url.search}`,
        method: "GET",
        inputSchema: { queryParams: sampleQueryParams },
        outputExample: receiptCheckOutputExample,
        bazaarExtension: buildBazaarExtension({
          type: "http",
          method: "GET",
          queryParams: sampleQueryParams,
          queryParamsSchema: {
            properties: {
              signature: { type: "string", description: "Solana base58 tx signature" },
              recipient: { type: "string", description: "Expected recipient Solana address" },
              mint: { type: "string", description: "Optional SPL mint or 'SOL'" },
              amount_atomic: { type: "string", description: "Optional minimum atomic amount" },
              reference: { type: "string", description: "Optional reference pubkey" },
            },
            required: ["signature", "recipient"],
          },
          outputExample: receiptCheckOutputExample,
        }),
        env,
        fetchImpl,
      });

      if (!auth.authorized) {
        return paymentFailureResponse(auth);
      }

      const result = await checkPaymentReceipt(rawParams, { env, fetchImpl });
      return jsonResponse(
        { ...result.receipt, paymentRail: auth.rail },
        result.httpStatus,
        auth.responseHeaders || {}
      );
    }

    // 7d. Paid 12-Case Payment Receipt Fixture Pack ($2.00): GET /v1/payment-receipts/fixtures
    if (method === "GET" && pathname === "/v1/payment-receipts/fixtures") {
      const version = (url.searchParams.get("version") || "1").trim();
      const { apiKey, solanaTx, paymentSignature } = extractAuthFromRequest(request);
      if ((apiKey || solanaTx || paymentSignature) && version !== "1") {
        return jsonResponse(
          {
            ok: false,
            code: "UNSUPPORTED_FIXTURE_VERSION",
            error: `Unsupported fixture pack version '${version}'. Supported versions: 1`,
          },
          400
        );
      }

      const auth = await authorizePaidRequest({
        request,
        pricing: PRICING.receiptFixtures,
        resourceUrl: `${origin}/v1/payment-receipts/fixtures?version=${encodeURIComponent(version)}`,
        method: "GET",
        inputSchema: { queryParams: { version: "1" } },
        outputExample: {
          mode: "payment_fixture_pack",
          pack_id: "solana-payment-receipt-fixtures-v1",
          version: "1",
          case_count: 12,
        },
        bazaarExtension: buildBazaarExtension({
          type: "http",
          method: "GET",
          queryParams: { version },
          queryParamsSchema: {
            properties: {
              version: { type: "string", enum: ["1"], default: "1" },
            },
          },
          outputExample: {
            mode: "payment_fixture_pack",
            pack_id: "solana-payment-receipt-fixtures-v1",
            version: "1",
            case_count: 12,
          },
        }),
        env,
        fetchImpl,
      });

      if (!auth.authorized) {
        return paymentFailureResponse(auth);
      }

      const pack = await buildPaymentFixturePack(version, env);
      return jsonResponse({ ...pack, paymentRail: auth.rail }, 200, auth.responseHeaders || {});
    }

    // 8. Permissionless Solana Tx -> API Key Redemption: POST /v1/keys/redeem
    if (method === "POST" && pathname === "/v1/keys/redeem") {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse(
          { ok: false, code: "INVALID_JSON", error: "Expected JSON body { txSignature, pack? }" },
          400
        );
      }

      const txSignature = body?.txSignature ?? body?.signature ?? body?.tx;
      const packId = body?.pack ?? body?.packId ?? null;
      const result = await redeemApiKeyFromTx({ txSignature, packId, env, fetchImpl });
      return jsonResponse(result, result.status || (result.ok ? 201 : 400));
    }

    // 9. Remote MCP Server: POST /mcp
    if (pathname === "/mcp") {
      if (method === "GET") {
        return jsonResponse(
          {
            name: "solana-forensics-mcp",
            transport: "streamable-http",
            message: "Send JSON-RPC 2.0 POST requests to /mcp (initialize, tools/list, tools/call).",
            serverCard: `${origin}/.well-known/mcp/server-card.json`,
          },
          200
        );
      }
      if (method === "POST") {
        const mcpRes = await handleMcpRequest(request, env, fetchImpl);
        if (mcpRes.body === null) {
          return new Response(null, { status: mcpRes.status, headers: { ...CORS_HEADERS, ...mcpRes.headers } });
        }
        return jsonResponse(mcpRes.body, mcpRes.status, mcpRes.headers);
      }
      return jsonResponse({ ok: false, error: "Method not allowed on /mcp" }, 405);
    }

    // 10. Credit Packs Info helper
    if (method === "GET" && pathname === "/v1/packs") {
      return jsonResponse({
        settlementWallet: config.settlementWallet,
        acceptedAssets: ["SOL", "USDT", "USDC"],
        usdtMint: config.usdtMint,
        usdcMint: config.usdcMint,
        redeemEndpoint: `${origin}/v1/keys/redeem`,
        packs: Object.values(CREDIT_PACKS),
      });
    }

    return jsonResponse(
      {
        ok: false,
        code: "NOT_FOUND",
        error: `Route not found: ${method} ${pathname}`,
        docs: `${origin}/openapi.json`,
      },
      404
    );
  } catch (err) {
    if (err instanceof ForensicsError) {
      return jsonResponse(
        {
          ok: false,
          code: err.code,
          error: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
        err.status
      );
    }

    return jsonResponse(
      {
        ok: false,
        code: "INTERNAL_ERROR",
        error: err?.message || "Unexpected internal server error",
      },
      500
    );
  }
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx, fetch);
  },
};
