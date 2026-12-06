import { conversionPanel } from "./conversion.js";
import { CREDIT_PACKS, PRICING, USDC_ATA_RENT_DISCLOSURE, SAMPLE_RECEIPT_SIGNATURE, SAMPLE_RECEIPT_AMOUNT_ATOMIC } from "./config.js";
import { MCP_TOOLS } from "./mcp.js";

import { BONK_MINT, LIMIT_INPUT, MINT_INPUT } from "./intel.js";
import { NORMALIZED_RECEIPT_SCHEMA } from "./receipts.js";
const USDC_INITIALIZED_DISCLOSURE =
  "Canonical USDC ATA initialized on-chain (zero extra recipient account-creation rent).";

function buildAcceptedAssets(config, usdcAtaInitialized) {
  return [
    {
      symbol: "USDT",
      mint: config.usdtMint,
      decimals: 6,
      x402Active: true,
      directSolanaPay: true,
      note: "Active on both x402 v2 and direct Solana Pay; recipient ATA already initialized.",
    },
    {
      symbol: "USDC",
      mint: config.usdcMint,
      decimals: 6,
      x402Active: Boolean(usdcAtaInitialized),
      directSolanaPay: true,
      note: usdcAtaInitialized
        ? "Canonical USDC ATA initialized; active on both x402 and direct Solana Pay."
        : `${USDC_ATA_RENT_DISCLOSURE} x402 USDC stays disabled until canonical ATA initializes.`,
    },
    {
      symbol: "SOL",
      mint: "native",
      decimals: 9,
      x402Active: false,
      directSolanaPay: true,
      note: "Active for direct Solana Pay transfers and API key pack redemptions; requires no new recipient account.",
    },
  ];
}

export function buildOpenApiSpec(origin, { config, facilitatorInfo, secondaryFacilitatorInfo = null, usdcAtaInitialized }) {
  const activeX402Assets = usdcAtaInitialized
    ? [config.usdcMint, config.usdtMint]
    : [config.usdtMint];
  const secondaryFeePayer = secondaryFacilitatorInfo?.feePayer || null;
  const hasDistinctSecondary = Boolean(secondaryFeePayer && secondaryFeePayer !== facilitatorInfo.feePayer && secondaryFacilitatorInfo?.url);

  const xPaymentInfo = (pricing) => ({
    price: { mode: "fixed", currency: "USD", amount: pricing.usd.toFixed(6) },
    protocols: [{ x402: {} }],
    network: config.solanaNetworkCaip2,
    payTo: config.settlementWallet,
    amountAtomic: pricing.atomicStable,
    assets: activeX402Assets,
    facilitators: [facilitatorInfo.url, ...(hasDistinctSecondary ? [secondaryFacilitatorInfo.url] : [])].filter(Boolean),
    feePayers: [facilitatorInfo.feePayer, ...(hasDistinctSecondary ? [secondaryFeePayer] : [])].filter(Boolean),
  });

  const spec = {
    openapi: "3.1.0",
    info: {
      title: config.serviceName,
      version: config.serviceVersion,
      description:
        "Deterministic Solana SPL & Token-2022 security forensics + Solana Payment Receipt & Reconciliation Kit API and Remote MCP Server. Audits mint/freeze authorities, dangerous Token-2022 extensions, top-20 holder concentration, wallet exposure, and finalized Solana payment receipts with a $2 12-case reconciliation fixture pack.",
      "x-guidance":
        "Free unauthenticated endpoints: GET /v1/payment-receipts/sample (normalized receipt schema + Node.js snippet) and GET /v1/preview/mint/{mint} (20/day/IP Token-2022 & SPL authority check). Paid endpoints use x402 v2 PAYMENT-SIGNATURE (Solana Mainnet USDC or USDT via PayAI or Dexter), X-Solana-Tx (SOL/USDT/USDC), or X-API-Key (redeemed via POST /v1/keys/redeem). Paid routes: GET /v1/token/intel/{mint} ($0.005), GET /v1/trenches/trending ($0.005), GET /v1/payment-receipts/check ($0.01), GET /v1/audit/mint/{mint} ($0.01), GET /v1/audit/wallet/{address} ($0.01), POST /v1/audit/batch ($0.03), GET /v1/payment-receipts/fixtures?version=1 ($2.00 12-case JSONL pack + verifier).",
    },
    servers: [{ url: origin }],
    paths: {
      "/health": {
        get: {
          operationId: "getHealth",
          summary: "Service health, KV bindings, USDC ATA state, and active x402 assets",
          responses: {
            200: { description: "Healthy status JSON" },
          },
        },
      },
      "/llms.txt": {
        get: {
          operationId: "getLlmsTxt",
          summary: "Agent-readable llms.txt index of endpoints, MCP tools, and Solana/x402 payment rails",
          responses: {
            200: { description: "Plain-text Markdown llms.txt index" },
          },
        },
      },
      "/.well-known/x402": {
        get: {
          operationId: "getWellKnownX402",
          summary: "Standard x402 well-known discovery document (version 1 resources list)",
          responses: {
            200: { description: "x402 v1 resource URL list" },
          },
        },
      },
      "/.well-known/x402.json": {
        get: { operationId: "getX402Manifest", responses: { 200: { description: "x402 v2 manifest" } } },
      },
      "/.well-known/mcp/server-card.json": {
        get: { operationId: "getMcpServerCard", responses: { 200: { description: "MCP tools and payment manifest" } } },
      },
      "/v1/token/intel/{mint}": {
        get: {
          operationId: "getSolanaTokenIntel",
          summary: PRICING.tokenIntel.description,
          "x-payment-info": xPaymentInfo(PRICING.tokenIntel),
          parameters: [{ name: "mint", in: "path", required: true, schema: MINT_INPUT, example: BONK_MINT }],
          responses: {
            200: { description: "Mint audit and market/risk intel; unavailable sources are reported as null" },
            400: { description: "Invalid base58 mint" },
            402: { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header)" },
          },
        },
      },
      "/v1/trenches/trending": {
        get: {
          operationId: "getSolanaTrendingTrenches",
          summary: PRICING.trenchesTrending.description,
          "x-payment-info": xPaymentInfo(PRICING.trenchesTrending),
          parameters: [{ name: "limit", in: "query", schema: LIMIT_INPUT, example: 5 }],
          responses: {
            200: { description: "Solana top boosts with best-effort authority, price, and risk enrichment" },
            400: { description: "Invalid limit" },
            402: { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header)" },
          },
        },
      },
      "/v1/preview/mint/{mint}": {
        get: {
          operationId: "previewSolanaMint",
          summary: "Free basic SPL & Token-2022 authority and extension check (20/day/IP)",
          parameters: [
            {
              name: "mint",
              in: "path",
              required: true,
              schema: { type: "string" },
              example: config.defaultPreviewMint,
            },
          ],
          responses: {
            200: { description: "Preview mint security report" },
            400: { description: "Invalid base58 address" },
            429: { description: "Daily free preview rate limit exceeded" },
          },
        },
      },
      "/v1/payment-receipts/sample": {
        get: {
          operationId: "getPaymentReceiptSample",
          summary: "Free normalized Solana payment receipt example, JSON schema, and copyable Node.js reconciliation snippet",
          responses: {
            200: { description: "Normalized Solana payment receipt sample, schema, and snippet" },
          },
        },
      },
      "/v1/payment-receipts/check": {
        get: {
          operationId: "checkSolanaPaymentReceipt",
          summary:
            "Verify a finalized Solana payment transaction against recipient, mint/SOL, atomic amount, and optional reference ($0.01)",
          "x-payment-info": xPaymentInfo(PRICING.receiptCheck),
          parameters: [
            {
              name: "signature",
              in: "query",
              required: true,
              schema: { type: "string" },
              example: SAMPLE_RECEIPT_SIGNATURE,
              description: "Solana base58 transaction signature (64 decoded bytes)",
            },
            {
              name: "recipient",
              in: "query",
              required: true,
              schema: { type: "string" },
              example: config.settlementWallet,
              description: "Expected recipient Solana base58 wallet address",
            },
            {
              name: "mint",
              in: "query",
              required: false,
              schema: { type: "string" },
              example: config.usdtMint,
              description: "Optional SPL token mint pubkey (omit or pass 'SOL' for native SOL)",
            },
            {
              name: "amount_atomic",
              in: "query",
              required: false,
              schema: { type: "string", pattern: "^[1-9][0-9]*$" },
              example: SAMPLE_RECEIPT_AMOUNT_ATOMIC,
              description: "Optional minimum expected amount in atomic units",
            },
            {
              name: "reference",
              in: "query",
              required: false,
              schema: { type: "string" },
              description: "Optional base58 Solana reference pubkey required for attestation_grade=true",
            },
          ],
          responses: {
            200: {
              description:
                "Normalized payment receipt classification (verified, mismatch, failed_on_chain, not_found_or_unfinalized)",
            },
            400: { description: "Invalid signature, recipient, mint, amount_atomic, or reference" },
            402: { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header + direct Solana Pay alternatives)" },
            503: { description: "Solana RPC unavailable (status=rpc_unavailable; never returns false mismatch)" },
          },
        },
      },
      "/v1/payment-receipts/fixtures": {
        get: {
          operationId: "getPaymentFixturePack",
          summary:
            "Download the deterministic 12-case Solana payment receipt JSONL fixture pack, SHA-256 manifest, and runnable Node.js local verifier ($2.00 Pack)",
          "x-payment-info": xPaymentInfo(PRICING.receiptFixtures),
          parameters: [
            {
              name: "version",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["1"], default: "1" },
              example: "1",
              description: "Fixture pack version (default '1')",
            },
          ],
          responses: {
            200: { description: "12-case JSONL fixture pack, SHA-256 manifest, and Node.js local verifier harness" },
            400: { description: "Unsupported fixture pack version" },
            402: { description: "Payment Required ($2.00 x402 USDC/USDT, X-Solana-Tx, or redeemed $2 receipt_kit X-API-Key)" },
          },
        },
      },
      "/v1/audit/mint/{mint}": {
        get: {
          operationId: "auditSolanaMint",
          summary: "Deep SPL & Token-2022 mint audit with top-20 holder concentration & 0-100 risk score ($0.01)",
          "x-payment-info": xPaymentInfo(PRICING.auditMint),
          parameters: [
            {
              name: "mint",
              in: "path",
              required: true,
              schema: { type: "string" },
              example: config.defaultPreviewMint,
            },
          ],
          responses: {
            200: { description: "Deep mint forensics report with deterministic findings" },
            402: { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header + direct Solana Pay alternatives)" },
          },
        },
      },
      "/v1/audit/wallet/{address}": {
        get: {
          operationId: "auditSolanaWallet",
          summary: "Solana wallet SOL balance, SPL & Token-2022 holdings, frozen/dust exposure audit ($0.01)",
          "x-payment-info": xPaymentInfo(PRICING.auditWallet),
          parameters: [
            {
              name: "address",
              in: "path",
              required: true,
              schema: { type: "string" },
              example: config.settlementWallet,
            },
          ],
          responses: {
            200: { description: "Wallet counterparty and token exposure report" },
            402: { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header + direct Solana Pay alternatives)" },
          },
        },
      },
      "/v1/audit/batch": {
        post: {
          operationId: "batchAuditSolanaMints",
          summary: "Batch deep Solana mint audit for up to 10 mints in one call ($0.03)",
          "x-payment-info": xPaymentInfo(PRICING.auditBatch),
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["mints"],
                  properties: {
                    mints: {
                      type: "array",
                      minItems: 1,
                      maxItems: 10,
                      items: { type: "string" },
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: "Batch mint forensics results" },
            402: { description: "Payment Required (x402 v2 PAYMENT-REQUIRED header)" },
          },
        },
      },
      "/v1/keys/redeem": {
        post: {
          operationId: "redeemSolanaApiKey",
          summary: "Permissionless redemption of a confirmed Solana SOL/USDT/USDC payment tx into an API key",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["txSignature"],
                  properties: {
                    txSignature: { type: "string" },
                    pack: { type: "string", enum: Object.keys(CREDIT_PACKS) },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: "API key issued" },
            400: { description: "Invalid signature or pack" },
            402: { description: "Unconfirmed or insufficient on-chain transfer" },
            409: { description: "Transaction signature already redeemed" },
          },
        },
      },
      "/mcp": {
        post: {
          operationId: "mcpJsonRpc",
          summary: "Streamable HTTP JSON-RPC 2.0 Remote MCP Server endpoint (9 tools)",
          responses: {
            200: { description: "JSON-RPC 2.0 MCP response" },
          },
        },
      },
    },
  };
  const schemas = {
    "/v1/payment-receipts/check": NORMALIZED_RECEIPT_SCHEMA,
    "/v1/payment-receipts/fixtures": { type: "object", properties: {
      pack_id: { type: "string" }, case_count: { type: "integer" }, manifest: { type: "object" },
    } },
    "/v1/audit/mint/{mint}": { type: "object", properties: {
      mint: MINT_INPUT, riskScore: { type: "integer", minimum: 0, maximum: 100 }, authorities: { type: "object" },
    } },
    "/v1/audit/wallet/{address}": { type: "object", properties: {
      address: { type: "string" }, solBalance: { type: "object" }, tokenSummary: { type: "object" },
    } },
    "/v1/audit/batch": { type: "object", properties: {
      requestedCount: { type: "integer" }, results: { type: "array", items: { type: "object" } },
    } },
    "/v1/token/intel/{mint}": { type: "object", required: ["mint", "compositeRiskScore", "verdict"], properties: {
      mint: MINT_INPUT, compositeRiskScore: { type: "integer", minimum: 0, maximum: 100 },
      verdict: { type: "string", enum: ["LOW_RISK", "CAUTION", "HIGH_RISK", "CRITICAL"] },
      onChain: { type: ["object", "null"] }, dexScreener: { type: ["object", "null"] },
      jupiter: { type: ["object", "null"] }, rugCheck: { type: ["object", "null"] }, sourceStatus: { type: "object" },
    } },
    "/v1/trenches/trending": { type: "object", required: ["limit", "count", "items"], properties: {
      limit: LIMIT_INPUT, count: { type: "integer", minimum: 0, maximum: 10 },
      items: { type: "array", items: { type: "object", required: ["mint", "sourceStatus"], properties: {
        mint: MINT_INPUT, sourceStatus: { type: "object" },
        onChain: { type: ["object", "null"] }, dexScreener: { type: ["object", "null"] },
        rugCheck: { type: ["object", "null"] },
      } } },
    } },
  };
  for (const [path, operations] of Object.entries(spec.paths)) {
    for (const op of Object.values(operations)) {
      if (!op["x-payment-info"]) {
        op.security = [];
      } else {
        const success = op.responses[200];
        success.content = { ...success.content, "application/json": {
          ...success.content?.["application/json"], schema: schemas[path],
        } };
      }
    }
  }
  return spec;
}

export function buildMcpServerCard(origin, { config, facilitatorInfo, secondaryFacilitatorInfo = null, usdcAtaInitialized }) {
  const secondaryFeePayer = secondaryFacilitatorInfo?.feePayer || null;
  const hasDistinctSecondary = Boolean(secondaryFeePayer && secondaryFeePayer !== facilitatorInfo.feePayer && secondaryFacilitatorInfo?.url);
  return {
    schemaVersion: "1.0",
    name: "solana-forensics-mcp",
    title: config.serviceName,
    version: config.serviceVersion,
    description:
      "Deterministic Solana SPL & Token-2022 rug forensics, extension safety audit, wallet exposure, and Solana Payment Receipt & Reconciliation Kit MCP server.",
    homepage: origin,
    openapi: `${origin}/openapi.json`,
    transport: {
      type: "streamable-http",
      url: `${origin}/mcp`,
    },
    authentication: {
      freeTools: ["preview_solana_mint", "payment_receipt_sample"],
      paidRails: [
        "x402 v2 (_meta['x402/payment'] or PAYMENT-SIGNATURE header)",
        "X-API-Key / Authorization: Bearer (redeemed via POST /v1/keys/redeem)",
        "X-Solana-Tx (single-call confirmed Solana mainnet transaction proof)",
      ],
    },
    payments: {
      network: config.solanaNetworkCaip2,
      settlementWallet: config.settlementWallet,
      facilitator: facilitatorInfo.url,
      ...(hasDistinctSecondary ? { fallbackFacilitator: secondaryFacilitatorInfo.url } : {}),
      feePayer: facilitatorInfo.feePayer,
      ...(hasDistinctSecondary ? { secondaryFeePayer } : {}),
      usdcAtaInitialized: Boolean(usdcAtaInitialized),
      usdcAtaDisclosure: usdcAtaInitialized ? USDC_INITIALIZED_DISCLOSURE : USDC_ATA_RENT_DISCLOSURE,
      assets: buildAcceptedAssets(config, usdcAtaInitialized),
      creditPacks: Object.values(CREDIT_PACKS),
    },
    tools: MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      payment: t["x-payment-info"] || { priceUsd: 0 },
    })),
  };
}

export function buildWellKnownX402(origin, { config }) {
  return {
    version: 1,
    resources: [
      `${origin}/v1/token/intel/${BONK_MINT}`,
      `${origin}/v1/trenches/trending?limit=5`,
      `${origin}/v1/payment-receipts/check?signature=${SAMPLE_RECEIPT_SIGNATURE}&recipient=${config.settlementWallet}&mint=${config.usdtMint}&amount_atomic=${SAMPLE_RECEIPT_AMOUNT_ATOMIC}`,
      `${origin}/v1/payment-receipts/fixtures?version=1`,
      `${origin}/v1/audit/mint/${config.defaultPreviewMint}`,
      `${origin}/v1/audit/wallet/${config.settlementWallet}`,
    ],
  };
}

export function buildX402Discovery(origin, { config, facilitatorInfo, secondaryFacilitatorInfo = null, usdcAtaInitialized }) {
  const activeAssets = usdcAtaInitialized ? [config.usdcMint, config.usdtMint] : [config.usdtMint];
  const secondaryFeePayer = secondaryFacilitatorInfo?.feePayer || null;
  const hasDistinctSecondary = Boolean(secondaryFeePayer && secondaryFeePayer !== facilitatorInfo.feePayer && secondaryFacilitatorInfo?.url);
  const makeBazaar = (method, input, outputExample) => ({
    bazaar: {
      info: {
        input: { type: "http", method, ...input },
        output: { type: "json", example: outputExample },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input"],
      },
    },
  });

  return {
    x402Version: 2,
    serviceName: config.serviceName,
    version: config.serviceVersion,
    network: config.solanaNetworkCaip2,
    payTo: config.settlementWallet,
    facilitator: {
      name: facilitatorInfo.name,
      url: facilitatorInfo.url,
      feePayer: facilitatorInfo.feePayer,
      ...(hasDistinctSecondary ? { secondaryUrl: secondaryFacilitatorInfo.url, secondaryFeePayer } : {}),
    },
    usdcAta: config.usdcAta,
    usdcAtaInitialized: Boolean(usdcAtaInitialized),
    usdcAtaDisclosure: usdcAtaInitialized ? USDC_INITIALIZED_DISCLOSURE : USDC_ATA_RENT_DISCLOSURE,
    activeX402Assets: activeAssets,
    resources: [
      ...[
        {
          url: `${origin}/v1/token/intel/${BONK_MINT}`, pricing: PRICING.tokenIntel,
          input: { pathParams: { mint: BONK_MINT } },
          output: { mode: "token_intel", mint: BONK_MINT, compositeRiskScore: 30, verdict: "CAUTION" },
        },
        {
          url: `${origin}/v1/trenches/trending?limit=5`, pricing: PRICING.trenchesTrending,
          input: { queryParams: { limit: "5" } },
          output: { mode: "trenches_trending", limit: 5, count: 0, items: [] },
        },
      ].map(({ url, pricing, input, output }) => ({
        url, method: "GET", priceUsd: pricing.usd, amountAtomic: pricing.atomicStable,
        assets: activeAssets, description: pricing.description, extensions: makeBazaar("GET", input, output),
      })),
      {
        url: `${origin}/v1/payment-receipts/check`,
        method: "GET",
        priceUsd: PRICING.receiptCheck.usd,
        amountAtomic: PRICING.receiptCheck.atomicStable,
        assets: activeAssets,
        description: PRICING.receiptCheck.description,
        extensions: makeBazaar(
          "GET",
          {
            queryParams: {
              signature: SAMPLE_RECEIPT_SIGNATURE,
              recipient: config.settlementWallet,
              mint: config.usdtMint,
              amount_atomic: SAMPLE_RECEIPT_AMOUNT_ATOMIC,
            },
          },
          {
            schema_version: "1.0",
            mode: "payment_receipt_check",
            status: "verified",
            attestation_grade: false,
            commitment: "finalized",
            mismatch_reasons: [],
          }
        ),
      },
      {
        url: `${origin}/v1/payment-receipts/fixtures`,
        method: "GET",
        priceUsd: PRICING.receiptFixtures.usd,
        amountAtomic: PRICING.receiptFixtures.atomicStable,
        assets: activeAssets,
        description: PRICING.receiptFixtures.description,
        extensions: makeBazaar(
          "GET",
          { queryParams: { version: "1" } },
          {
            mode: "payment_fixture_pack",
            pack_id: "solana-payment-receipt-fixtures-v1",
            version: "1",
            case_count: 12,
          }
        ),
      },
      {
        url: `${origin}/v1/audit/mint/{mint}`,
        method: "GET",
        priceUsd: PRICING.auditMint.usd,
        amountAtomic: PRICING.auditMint.atomicStable,
        assets: activeAssets,
        description: PRICING.auditMint.description,
        extensions: makeBazaar(
          "GET",
          { pathParams: { mint: config.defaultPreviewMint } },
          { mode: "deep_audit", mint: config.defaultPreviewMint, riskScore: 85, riskLevel: "critical" }
        ),
      },
      {
        url: `${origin}/v1/audit/wallet/{address}`,
        method: "GET",
        priceUsd: PRICING.auditWallet.usd,
        amountAtomic: PRICING.auditWallet.atomicStable,
        assets: activeAssets,
        description: PRICING.auditWallet.description,
        extensions: makeBazaar(
          "GET",
          { pathParams: { address: config.settlementWallet } },
          { mode: "wallet_audit", address: config.settlementWallet, solBalance: { sol: 0.056 } }
        ),
      },
      {
        url: `${origin}/v1/audit/batch`,
        method: "POST",
        priceUsd: PRICING.auditBatch.usd,
        amountAtomic: PRICING.auditBatch.atomicStable,
        assets: activeAssets,
        description: PRICING.auditBatch.description,
        extensions: makeBazaar(
          "POST",
          { bodyType: "json", bodyFields: { mints: [config.defaultPreviewMint] } },
          { mode: "batch_mint_audit", requestedCount: 1, succeededCount: 1 }
        ),
      },
    ],
    mcpEndpoint: `${origin}/mcp`,
    openapiUrl: `${origin}/openapi.json`,
    directCreditPacks: {
      redeemUrl: `${origin}/v1/keys/redeem`,
      wallet: config.settlementWallet,
      acceptedAssets: buildAcceptedAssets(config, usdcAtaInitialized),
      packs: Object.values(CREDIT_PACKS),
    },
  };
}

export function renderLandingPage(origin, { config, facilitatorInfo, secondaryFacilitatorInfo = null, usdcAtaInitialized, solPriceUsd }) {
  const wallet = config.settlementWallet;
  const secondaryFeePayer = secondaryFacilitatorInfo?.feePayer || null;
  const hasDistinctSecondary = Boolean(secondaryFeePayer && secondaryFeePayer !== facilitatorInfo.feePayer && secondaryFacilitatorInfo?.url);
  const usdtSolanaPay = (amount, label) =>
    `solana:${wallet}?amount=${amount}&spl-token=${config.usdtMint}&label=${encodeURIComponent(`Solana Forensics MCP - ${label}`)}`;
  const usdcSolanaPay = (amount, label) =>
    `solana:${wallet}?amount=${amount}&spl-token=${config.usdcMint}&label=${encodeURIComponent(`Solana Forensics MCP - ${label}`)}`;
  const solSolanaPay = (label) =>
    `solana:${wallet}?label=${encodeURIComponent(`Solana Forensics MCP - ${label}`)}`;

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        "solana-forensics": {
          type: "http",
          url: `${origin}/mcp`,
          headers: {
            "X-API-Key": "sf_live_YOUR_API_KEY_OPTIONAL_FOR_PAID_TOOLS",
          },
        },
      },
    },
    null,
    2
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${config.serviceName} v${config.serviceVersion} — Solana Forensics &amp; $2 Payment Receipt Kit</title>
  <style>
    :root { --bg: #0b0f17; --card: #131a26; --border: #223047; --text: #e6edf7; --muted: #93a4bd; --accent: #14f195; --accent2: #9945ff; --warn: #f59e0b; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.55; }
    main { max-width: 980px; margin: 0 auto; padding: 36px 20px 64px; }
    h1 { font-size: 2rem; margin: 0 0 8px; letter-spacing: -0.02em; }
    h2 { font-size: 1.25rem; margin: 28px 0 12px; color: var(--accent); }
    p { color: var(--muted); }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; background: rgba(20, 241, 149, 0.12); color: var(--accent); border: 1px solid rgba(20, 241, 149, 0.35); margin-right: 8px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 16px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px; }
    .card h3 { margin: 0 0 6px; font-size: 1.05rem; color: var(--text); }
    .price { font-size: 1.35rem; font-weight: 700; color: var(--accent); margin: 4px 0 8px; }
    code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.86rem; }
    pre { background: #070a10; border: 1px solid var(--border); border-radius: 10px; padding: 14px; overflow-x: auto; color: #dbeafe; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .btn { display: inline-block; margin: 6px 8px 0 0; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border); background: #192334; color: var(--text); font-size: 0.84rem; font-weight: 600; }
    .btn:hover { border-color: var(--accent); text-decoration: none; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 0.9rem; }
    th, td { text-align: left; padding: 10px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 600; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; font-size: 0.84rem; }
  </style>
</head>
<body>
  <main>
    <div>
      <span class="badge">v${config.serviceVersion}</span>
      <span class="badge">Solana Mainnet-Beta</span>
      <span class="badge">$2 Payment Receipt Kit</span>
      <span class="badge">Token-2022 Forensics + Remote MCP (9 Tools)</span>
    </div>
    <h1>${config.serviceName}</h1>
    <p>Deterministic, zero-hallucination <strong>Solana Payment Receipt &amp; Reconciliation Kit</strong> and <strong>SPL / Token-2022 Rug Forensics API + Remote MCP Server</strong>. Reconcile finalized SOL/USDT/USDC payment receipts fail-closed, download the 12-case JSONL fixture pack + local verifier ($2), or inspect dangerous Token-2022 extensions in one call.</p>

    <h2>Try Live Free Previews (No Signup, No API Key)</h2>
    <div class="card">
      <p style="margin-top:0">Inspect the free normalized Solana payment receipt schema or run live on-chain Token-2022 checks immediately:</p>
      <a class="btn" href="${origin}/v1/payment-receipts/sample">Free Receipt Kit Sample + Schema</a>
      <a class="btn" href="${origin}/v1/preview/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo">PYUSD (Token-2022 Extensions)</a>
      <a class="btn" href="${origin}/v1/preview/mint/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v">USDC (Classic SPL)</a>
      <a class="btn" href="${origin}/openapi.json">OpenAPI 3.1</a>
      <a class="btn" href="${origin}/.well-known/mcp/server-card.json">MCP Server Card (9 Tools)</a>
      <a class="btn" href="${origin}/llms.txt">llms.txt</a>
      <a class="btn" href="${origin}/health">Live Health</a>
      <a class="btn" href="https://github.com/Drax3041-tech/solana-forensics-mcp">GitHub</a>
      <a class="btn" href="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp">Glama MCP Connector</a>
      <div style="margin-top:12px">
        <a href="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp"><img src="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp/badges/score.svg" alt="Solana Forensics MCP connector" height="24" /></a>
      </div>
    </div>

  ${conversionPanel({
    wallet: config.settlementWallet,
    usdcMint: config.usdcMint,
    usdtMint: config.usdtMint,
    mint: true,
    service: "solana-forensics-mcp",
    paid: "/v1/payment-receipts/fixtures?version=1",
    usdcAtaInitialized: Boolean(usdcAtaInitialized),
    packs: Object.values(CREDIT_PACKS).map((t) => ({
      id: t.id,
      name: t.name,
      usd: t.usd.toFixed(2),
      calls: t.calls,
      sol: solPriceUsd > 0 ? (Math.ceil((t.usd / solPriceUsd) * 1e9) / 1e9).toFixed(9) : null,
    })),
  })}
    <h2>Endpoints &amp; Pricing</h2>
    <table>
      <thead>
        <tr><th>Route</th><th>MCP Tool</th><th>Price</th><th>Description</th></tr>
      </thead>
      <tbody>
        <tr><td class="mono">GET /v1/payment-receipts/sample</td><td class="mono">payment_receipt_sample</td><td>FREE</td><td>Normalized Solana payment receipt JSON example, schema &amp; reconciliation snippet</td></tr>
        <tr><td class="mono">GET /v1/payment-receipts/check</td><td class="mono">check_solana_payment_receipt</td><td>$0.01</td><td>Finalized SOL/SPL payment check (recipient, mint, amount_atomic, reference attestation)</td></tr>
        <tr><td class="mono">GET /v1/payment-receipts/fixtures?version=1</td><td class="mono">get_payment_fixture_pack</td><td>$2.00 Pack</td><td>12-case deterministic JSONL fixture pack + SHA-256 manifest + runnable Node.js verifier</td></tr>
        <tr><td class="mono">GET /v1/preview/mint/:mint</td><td class="mono">preview_solana_mint</td><td>FREE (20/day)</td><td>Authorities + Token-2022 extensions &amp; preview risk score</td></tr>
        <tr><td class="mono">GET /v1/token/intel/:mint</td><td class="mono">token_intel_solana</td><td>$0.005</td><td>On-chain mint audit, market data, and composite risk</td></tr>
        <tr><td class="mono">GET /v1/trenches/trending?limit=5</td><td class="mono">solana_trending_trenches</td><td>$0.005</td><td>Solana top boosts with price, liquidity, authorities, and risk</td></tr>
        <tr><td class="mono">GET /v1/audit/mint/:mint</td><td class="mono">audit_solana_mint</td><td>$0.01</td><td>Deep mint audit + top-20 concentration + recent activity + 0-100 score</td></tr>
        <tr><td class="mono">GET /v1/audit/wallet/:address</td><td class="mono">audit_solana_wallet</td><td>$0.01</td><td>Wallet SOL, SPL &amp; Token-2022 exposure, frozen &amp; dust flags</td></tr>
        <tr><td class="mono">POST /v1/audit/batch</td><td class="mono">batch_audit_solana_mints</td><td>$0.03</td><td>Batch deep audit up to 10 mints in one request</td></tr>
        <tr><td class="mono">POST /v1/keys/redeem</td><td>—</td><td>Self-serve</td><td>Redeem confirmed Solana SOL/USDT/USDC tx into a durable API key</td></tr>
      </tbody>
    </table>

    <h2>Permissionless Solana Pay Packs</h2>
    <p>Send native <strong>SOL</strong>, <strong>USDT</strong>, or <strong>USDC</strong> on Solana Mainnet-Beta directly to <code class="mono">${wallet}</code>, then redeem your transaction signature at <code>POST /v1/keys/redeem</code>. ${usdcAtaInitialized ? USDC_INITIALIZED_DISCLOSURE : USDC_ATA_RENT_DISCLOSURE}</p>
    <div class="grid">
      <div class="card">
        <h3>Payment Receipt Kit</h3>
        <div class="price">$2.00</div>
        <p>12-case JSONL fixture pack + SHA-256 manifest + local verifier + 100 live API calls. No expiration.</p>
        <a class="btn" href="${usdtSolanaPay(2, "Receipt Kit")}">Pay 2 USDT</a>
        <a class="btn" href="${usdcSolanaPay(2, "Receipt Kit")}">Pay 2 USDC</a>
        <a class="btn" href="${solSolanaPay("Receipt Kit")}">Pay SOL</a>
      </div>
      <div class="card">
        <h3>Starter Pack</h3>
        <div class="price">$2.00</div>
        <p>150 deep audit / receipt calls + fixture pack access. No expiration.</p>
        <a class="btn" href="${usdtSolanaPay(2, "Starter")}">Pay 2 USDT</a>
        <a class="btn" href="${usdcSolanaPay(2, "Starter")}">Pay 2 USDC</a>
        <a class="btn" href="${solSolanaPay("Starter")}">Pay SOL</a>
      </div>
      <div class="card">
        <h3>Builder Pack</h3>
        <div class="price">$5.00</div>
        <p>500 calls + fixture pack access ($0.010/call). No expiration.</p>
        <a class="btn" href="${usdtSolanaPay(5, "Builder")}">Pay 5 USDT</a>
        <a class="btn" href="${usdcSolanaPay(5, "Builder")}">Pay 5 USDC</a>
        <a class="btn" href="${solSolanaPay("Builder")}">Pay SOL</a>
      </div>
      <div class="card">
        <h3>Pro 30-Day Pass</h3>
        <div class="price">$15.00</div>
        <p>5,000 calls over 30 days + fixture pack access ($0.003/call).</p>
        <a class="btn" href="${usdtSolanaPay(15, "Pro 30d")}">Pay 15 USDT</a>
        <a class="btn" href="${usdcSolanaPay(15, "Pro 30d")}">Pay 15 USDC</a>
        <a class="btn" href="${solSolanaPay("Pro 30d")}">Pay SOL</a>
      </div>
    </div>

    <h2>Quickstart (curl)</h2>
    <pre><code># 1. Free Solana payment receipt sample, schema &amp; Node.js snippet
curl -s ${origin}/v1/payment-receipts/sample | jq .

# 2. Paid live finalized payment check (returns HTTP 402 with x402 v2 PAYMENT-REQUIRED header)
curl -i "${origin}/v1/payment-receipts/check?signature=${SAMPLE_RECEIPT_SIGNATURE}&amp;recipient=${wallet}"

# 3. Redeem a confirmed $2 Solana SOL/USDT/USDC tx into a durable Receipt Kit API key
curl -s -X POST ${origin}/v1/keys/redeem \\
  -H "Content-Type: application/json" \\
  -d '{"txSignature":"&lt;CONFIRMED_MAINNET_TX_SIG&gt;","pack":"receipt_kit"}' | jq .

# 4. Download the 12-case fixture pack + verifier with your API key
curl -s -H "X-API-Key: sf_live_..." "${origin}/v1/payment-receipts/fixtures?version=1" | jq .</code></pre>

    <h2>Claude Code / Cursor / Cline / Codex Remote MCP Config</h2>
    <pre><code>${mcpSnippet.replace(/</g, "&lt;")}</code></pre>

    <h2>Settlement &amp; x402 Status</h2>
    <div class="card mono">
      Settlement Wallet: ${wallet}<br/>
      x402 Facilitator: ${facilitatorInfo.url} (feePayer: ${facilitatorInfo.feePayer})${hasDistinctSecondary ? ` + ${secondaryFacilitatorInfo.url} (feePayer: ${secondaryFeePayer})` : ""}<br/>
      Active x402 Assets: ${usdcAtaInitialized ? "USDC + USDT" : "USDT (USDC stays disabled on x402 until canonical ATA initializes)"}<br/>
      Direct Solana Pay Assets: SOL, USDT, USDC<br/>
      USDC Status: ${usdcAtaInitialized ? USDC_INITIALIZED_DISCLOSURE : USDC_ATA_RENT_DISCLOSURE}
    </div>
  </main>
</body>
</html>`;
}

export function buildLlmsTxt(origin, { config, facilitatorInfo, secondaryFacilitatorInfo = null, usdcAtaInitialized }) {
  const activeX402Assets = usdcAtaInitialized
    ? "USDC, USDT"
    : "USDT (USDC stays disabled on x402 until canonical ATA initializes)";
  const secondaryFeePayer = secondaryFacilitatorInfo?.feePayer || null;
  const hasDistinctSecondary = Boolean(secondaryFeePayer && secondaryFeePayer !== facilitatorInfo.feePayer && secondaryFacilitatorInfo?.url);
  const facNote = hasDistinctSecondary
    ? `Facilitators ${facilitatorInfo.url} (feePayer ${facilitatorInfo.feePayer}) & ${secondaryFacilitatorInfo.url} (feePayer ${secondaryFeePayer})`
    : `Facilitator ${facilitatorInfo.url} (feePayer ${facilitatorInfo.feePayer})`;
  const packLines = Object.values(CREDIT_PACKS).map(
    (p) =>
      `- ${p.id} ($${p.usd.toFixed(2)} USD): ${p.calls} calls${p.includesFixturePack ? " + 12-case fixture pack" : ""}${p.ttlDays ? ` / ${p.ttlDays}d` : ""} — ${p.name}`
  );

  return [
    `# ${config.serviceName} (v${config.serviceVersion})`,
    "",
    "> Deterministic Solana Payment Receipt & Reconciliation Kit + SPL & Token-2022 security forensics API and Remote MCP Server (9 tools). Verify finalized SOL/SPL payment receipts fail-closed, download the $2 12-case JSONL fixture pack & runnable Node.js verifier, or audit Token-2022 rug-pull extensions.",
    "",
    "## Discovery",
    `- Homepage: ${origin}/`,
    `- Health & Active Rails: ${origin}/health`,
    `- OpenAPI 3.1 Spec: ${origin}/openapi.json`,
    `- Remote MCP Endpoint (Streamable HTTP JSON-RPC 2.0): ${origin}/mcp`,
    `- MCP Server Card: ${origin}/.well-known/mcp/server-card.json`,
    `- x402 Discovery Manifest: ${origin}/.well-known/x402.json`,
    `- Credit Packs JSON: ${origin}/v1/packs`,
    "- Source Repository: https://github.com/Drax3041-tech/solana-forensics-mcp",
    "- Official MCP Registry: io.github.Drax3041-tech/solana-forensics-mcp",
    "",
    "## Free Endpoints (No Auth)",
    `- GET ${origin}/v1/payment-receipts/sample — Free normalized Solana payment receipt JSON example, JSON Schema, and copyable Node.js reconciliation snippet`,
    `- GET ${origin}/v1/preview/mint/{mint} — Free basic SPL & Token-2022 authorities, extensions, and preview risk score (20/day/IP; example: ${origin}/v1/preview/mint/${config.defaultPreviewMint})`,
    "",
    "## Paid REST Endpoints",
    `- GET ${origin}/v1/token/intel/${BONK_MINT} ($0.005, 1 API key call) — Mint audit, market data, and composite risk`,
    `- GET ${origin}/v1/trenches/trending?limit=5 ($0.005, 1 API key call, limit 1–10) — Solana top boosts with best-effort enrichment`,
    `- GET ${origin}/v1/payment-receipts/check?signature={sig}&recipient={pubkey}&mint={mint}&amount_atomic={int}&reference={ref} ($${PRICING.receiptCheck.usd.toFixed(2)}) — Finalized Solana payment receipt verification & reconciliation (distinguishes verified, mismatch, failed_on_chain, not_found_or_unfinalized, and HTTP 503 rpc_unavailable)`,
    `- GET ${origin}/v1/payment-receipts/fixtures?version=1 ($${PRICING.receiptFixtures.usd.toFixed(2)} Pack) — 12-case deterministic JSONL fixture pack + SHA-256 manifest + runnable Node.js local verifier harness`,
    `- GET ${origin}/v1/audit/mint/{mint} ($${PRICING.auditMint.usd.toFixed(2)}) — Deep mint forensics + top-20 concentration + recent activity + 0-100 risk score`,
    `- GET ${origin}/v1/audit/wallet/{address} ($${PRICING.auditWallet.usd.toFixed(2)}) — Wallet SOL, SPL & Token-2022 exposure, frozen & dust flags`,
    `- POST ${origin}/v1/audit/batch ($${PRICING.auditBatch.usd.toFixed(2)}) — Batch deep audit for up to 10 mints in one call`,
    "",
    "## Remote MCP Tools (POST /mcp — 9 Tools)",
    "- token_intel_solana ($0.005)",
    "- solana_trending_trenches ($0.005)",
    "- payment_receipt_sample (FREE)",
    "- preview_solana_mint (FREE, 20/day/IP)",
    `- check_solana_payment_receipt ($${PRICING.receiptCheck.usd.toFixed(2)})`,
    `- get_payment_fixture_pack ($${PRICING.receiptFixtures.usd.toFixed(2)} Pack / included with redeemed receipt_kit key)`,
    `- audit_solana_mint ($${PRICING.auditMint.usd.toFixed(2)})`,
    `- audit_solana_wallet ($${PRICING.auditWallet.usd.toFixed(2)})`,
    `- batch_audit_solana_mints ($${PRICING.auditBatch.usd.toFixed(2)})`,
    "",
    "## Permissionless Payment Rails (Solana Mainnet-Beta)",
    `- Network: ${config.solanaNetworkCaip2}`,
    `- Settlement Wallet: ${config.settlementWallet}`,
    `- Rail 1 (x402 v2): ${facNote}; active x402 assets: ${activeX402Assets}. Send PAYMENT-SIGNATURE header or MCP _meta["x402/payment"].`,
    `- Rail 2 (Direct Solana Tx Proof): Send SOL, USDT (${config.usdtMint}), or USDC (${config.usdcMint}) directly to ${config.settlementWallet} and pass X-Solana-Tx: <signature>.`,
    `- Rail 3 (Prepaid API Key Packs): Redeem any confirmed SOL, USDT, or USDC tx at POST ${origin}/v1/keys/redeem and pass X-API-Key: <key>.`,
    `- USDC Status: ${usdcAtaInitialized ? USDC_INITIALIZED_DISCLOSURE : USDC_ATA_RENT_DISCLOSURE}`,
    ...packLines,
    "",
  ].join("\n");
}
