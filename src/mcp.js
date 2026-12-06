import { BONK_MINT, MINT_INPUT, LIMIT_INPUT, parseTrendingLimit, tokenIntel, trendingTrenches } from "./intel.js";
import { getConfig, PRICING } from "./config.js";
import { authorizePaidRequest, buildBazaarExtension, checkFreePreviewRateLimit } from "./payments.js";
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

const INTEL_TOOLS = {
  token_intel_solana: { pricing: PRICING.tokenIntel, properties: { mint: MINT_INPUT }, required: ["mint"] },
  solana_trending_trenches: { pricing: PRICING.trenchesTrending, properties: { limit: LIMIT_INPUT }, required: [] },
};
export const MCP_TOOLS = [
  ...Object.entries(INTEL_TOOLS).map(([name, { pricing, properties, required }]) => ({
    name, description: "PAID ($0.005 USDC/USDT or 1 API key call): " + pricing.description,
    inputSchema: { type: "object", properties, required },
    annotations: { readOnlyHint: true },
    "x-payment-info": { priceUsd: pricing.usd, amountAtomic: pricing.atomicStable, apiKeyCalls: pricing.apiKeyCalls },
  })),
  {
    name: "preview_solana_mint",
    description:
      "FREE (20/day/IP): Fast Solana SPL & Token-2022 mint authority and dangerous extension check (PermanentDelegate, TransferHook, TransferFeeConfig, DefaultAccountState, MintCloseAuthority, Pausable, NonTransferable). Defaults to PYUSD Token-2022 if mint is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        mint: {
          type: "string",
          description: "Solana base58 SPL or Token-2022 mint address (optional; defaults to PYUSD 2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo)",
          default: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
          examples: ["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo"],
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: "audit_solana_mint",
    description:
      "PAID ($0.01 via x402 USDT/USDC, X-API-Key, or X-Solana-Tx): Deep Solana SPL & Token-2022 rug forensics report with full Token-2022 extension proofs, mint/freeze authority checks, top-20 holder concentration percentages (top1/top5/top10/top20), recent mint signatures, and deterministic 0-100 risk score.",
    inputSchema: {
      type: "object",
      properties: {
        mint: {
          type: "string",
          description: "Solana base58 SPL or Token-2022 mint address to audit",
          examples: ["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo"],
        },
      },
      required: ["mint"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    "x-payment-info": {
      priceUsd: PRICING.auditMint.usd,
      atomicStable: PRICING.auditMint.atomicStable,
      rails: ["x402-v2-solana", "solana-tx-proof", "api-key"],
    },
  },
  {
    name: "audit_solana_wallet",
    description:
      "PAID ($0.01 via x402 USDT/USDC, X-API-Key, or X-Solana-Tx): Solana wallet counterparty & exposure audit returning SOL balance, executable/program flags, SPL vs Token-2022 token counts, top holdings, frozen/delegated account flags, and dust/zero-balance exposure.",
    inputSchema: {
      type: "object",
      properties: {
        address: {
          type: "string",
          description: "Solana base58 wallet address to audit",
          examples: ["CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt"],
        },
      },
      required: ["address"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    "x-payment-info": {
      priceUsd: PRICING.auditWallet.usd,
      atomicStable: PRICING.auditWallet.atomicStable,
      rails: ["x402-v2-solana", "solana-tx-proof", "api-key"],
    },
  },
  {
    name: "batch_audit_solana_mints",
    description:
      "PAID ($0.03 via x402 USDT/USDC, X-API-Key, or X-Solana-Tx): Batch deep Solana SPL & Token-2022 mint audit for up to 10 mints in a single call.",
    inputSchema: {
      type: "object",
      properties: {
        mints: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 10,
          description: "Array of 1 to 10 Solana base58 mint addresses",
          examples: [["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo"]],
        },
      },
      required: ["mints"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    "x-payment-info": {
      priceUsd: PRICING.auditBatch.usd,
      atomicStable: PRICING.auditBatch.atomicStable,
      rails: ["x402-v2-solana", "solana-tx-proof", "api-key"],
    },
  },
  {
    name: "payment_receipt_sample",
    description:
      "FREE: Returns a normalized Solana payment receipt JSON example, explicit JSON Schema for reconciled receipts, a copyable fail-closed Node.js reconciliation snippet, and metadata for the $2 Payment Receipt & Reconciliation Kit.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "check_solana_payment_receipt",
    description:
      "PAID ($0.01 via x402 Solana USDC/USDT, X-API-Key, or X-Solana-Tx): Verifies a finalized Solana transaction against expected recipient, asset/mint (SOL or SPL), optional atomic amount, and optional reference key. Distinguishes verified, mismatch, failed_on_chain, not_found_or_unfinalized, and rpc_unavailable; sets attestation_grade=true ONLY when verified with a confirmed reference key.",
    inputSchema: {
      type: "object",
      properties: {
        signature: {
          type: "string",
          description: "Solana base58 transaction signature to verify at finalized commitment",
          examples: ["2222222222222222222222222222222222222222222222222222222222222222222222222222222222222222"],
        },
        recipient: {
          type: "string",
          description: "Expected recipient Solana base58 wallet address",
          examples: ["CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt"],
        },
        mint: {
          type: "string",
          description: "Optional SPL token mint address (omit or pass 'SOL' for native SOL)",
          examples: ["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"],
        },
        amount_atomic: {
          oneOf: [{ type: "string" }, { type: "integer", minimum: 1 }],
          description: "Optional minimum expected amount in atomic units (e.g. '2000000' for 2.00 USDT)",
          examples: ["2000000"],
        },
        reference: {
          type: "string",
          description: "Optional base58 Solana reference pubkey required in accountKeys for attestation-grade verification",
        },
      },
      required: ["signature", "recipient"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    "x-payment-info": {
      priceUsd: PRICING.receiptCheck.usd,
      atomicStable: PRICING.receiptCheck.atomicStable,
      rails: ["x402-v2-solana", "solana-tx-proof", "api-key"],
    },
  },
  {
    name: "get_payment_fixture_pack",
    description:
      "PAID ($2.00 Pack via x402 Solana USDC/USDT, X-Solana-Tx, or redeemed $2 receipt_kit X-API-Key): Returns the deterministic 12-case Solana payment receipt & reconciliation JSONL fixture pack, SHA-256 manifest, and self-contained runnable Node.js local verifier harness.",
    inputSchema: {
      type: "object",
      properties: {
        version: {
          type: "string",
          enum: ["1"],
          description: "Fixture pack version (default '1')",
          default: "1",
          examples: ["1"],
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    "x-payment-info": {
      priceUsd: PRICING.receiptFixtures.usd,
      atomicStable: PRICING.receiptFixtures.atomicStable,
      rails: ["x402-v2-solana", "solana-tx-proof", "api-key"],
    },
  },
];

const TOOL_MAP = new Map(MCP_TOOLS.map((t) => [t.name, t]));

function buildMcpToolBazaar(toolName, exampleArgs, outputExample) {
  const toolDef = TOOL_MAP.get(toolName);
  return buildBazaarExtension({
    type: "mcp",
    toolName,
    description: toolDef?.description || toolName,
    transport: "streamable-http",
    inputSchema: toolDef?.inputSchema || { type: "object", properties: {} },
    example: exampleArgs,
    outputExample,
  });
}

function rpcResult(id, result) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    result,
  };
}

function rpcError(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: err,
  };
}

function toolErrorResult(payload) {
  return {
    isError: true,
    structuredContent: payload,
    content: [
      {
        type: "text",
        text: JSON.stringify(payload),
      },
    ],
  };
}

function toolSuccessResult(payload, extraMeta = null) {
  const result = {
    isError: false,
    structuredContent: payload,
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
  if (extraMeta) {
    result._meta = extraMeta;
  }
  return result;
}

export async function handleMcpRequest(request, env = {}, fetchImpl = fetch) {
  const config = getConfig(env);
  const origin = new URL(request.url).origin;

  let body;
  try {
    body = await request.json();
  } catch {
    return {
      status: 400,
      headers: {},
      body: rpcError(null, -32700, "Parse error: invalid JSON body"),
    };
  }

  if (!body || typeof body !== "object" || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return {
      status: 400,
      headers: {},
      body: rpcError(body?.id ?? null, -32600, "Invalid Request: expected JSON-RPC 2.0 object with method"),
    };
  }

  const { id, method, params = {} } = body;

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return {
      status: 202,
      headers: {},
      body: null,
    };
  }

  if (method === "ping") {
    return {
      status: 200,
      headers: {},
      body: rpcResult(id, {}),
    };
  }

  if (method === "initialize") {
    const requestedVersion = typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18";
    return {
      status: 200,
      headers: {},
      body: rpcResult(id, {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "solana-forensics-mcp",
          version: config.serviceVersion,
        },
        instructions:
          "Use preview_solana_mint and payment_receipt_sample (free) to inspect Token-2022 extensions or the normalized Solana payment receipt schema. Paid tools (token_intel_solana, solana_trending_trenches, audit_solana_mint, audit_solana_wallet, batch_audit_solana_mints, check_solana_payment_receipt, get_payment_fixture_pack) accept x402 v2 _meta['x402/payment'], X-API-Key, Authorization: Bearer, or X-Solana-Tx headers.",
      }),
    };
  }

  if (method === "tools/list") {
    return {
      status: 200,
      headers: {},
      body: rpcResult(id, { tools: MCP_TOOLS }),
    };
  }

  if (method !== "tools/call") {
    return {
      status: 200,
      headers: {},
      body: rpcError(id, -32601, `Method not found: ${method}`),
    };
  }

  const toolName = params?.name;
  const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
  const mcpPaymentPayload = params?._meta?.["x402/payment"] ?? null;

  if (Object.hasOwn(INTEL_TOOLS, toolName)) {
    const isIntel = toolName === "token_intel_solana";
    let auth;
    try {
      const mint = typeof args.mint === "string" ? args.mint.trim() : "";
      if (isIntel && !isValidSolanaAddress(mint)) {
        throw new ForensicsError("Expected a Solana base58 mint address", 400, "INVALID_ADDRESS");
      }
      if (!isIntel && args.limit !== undefined && !Number.isInteger(args.limit)) {
        throw new ForensicsError("limit must be an integer from 1 to 10", 400, "INVALID_LIMIT");
      }
      const limit = isIntel ? null : parseTrendingLimit(args.limit);
      const outputExample = isIntel
        ? { mode: "token_intel", mint, compositeRiskScore: 30, verdict: "CAUTION" }
        : { mode: "trenches_trending", limit, count: 0, items: [] };
      auth = await authorizePaidRequest({
        request, mcpPaymentPayload, pricing: INTEL_TOOLS[toolName].pricing,
        resourceUrl: origin + "/mcp", method: "POST",
        inputSchema: isIntel ? { pathParams: { mint } } : { queryParams: { limit } },
        outputExample, env, fetchImpl,
        bazaarExtension: buildMcpToolBazaar(toolName, isIntel ? { mint: BONK_MINT } : { limit: LIMIT_INPUT.default }, outputExample),
      });
      if (!auth.authorized) {
        return {
          status: 200,
          headers: auth.paymentRequiredHeader ? { "PAYMENT-REQUIRED": auth.paymentRequiredHeader } : {},
          body: rpcResult(id, toolErrorResult(auth.paymentRequired || auth.errorBody)),
        };
      }
      const data = isIntel ? await tokenIntel(mint, { env, fetchImpl }) : await trendingTrenches(limit, { env, fetchImpl });
      const extraMeta = auth.rail === "x402" ? { "x402/payment-response": auth.settlementResponse } : null;
      return { status: 200, headers: auth.responseHeaders || {}, body: rpcResult(id, toolSuccessResult(data, extraMeta)) };
    } catch (err) {
      return {
        status: 200, headers: auth?.responseHeaders || {},
        body: rpcResult(id, toolErrorResult({ error: err.message, code: err.code || "INTEL_FAILED" })),
      };
    }
  }

  if (toolName === "preview_solana_mint") {
    const mint = typeof args.mint === "string" && args.mint.trim()
      ? args.mint.trim()
      : config.defaultPreviewMint;

    if (!isValidSolanaAddress(mint)) {
      return {
        status: 200,
        headers: {},
        body: rpcResult(id, toolErrorResult({ error: `Invalid Solana base58 mint address: ${mint}`, code: "INVALID_ADDRESS" })),
      };
    }

    const rl = await checkFreePreviewRateLimit(request, env);
    if (!rl.allowed) {
      return {
        status: 200,
        headers: {},
        body: rpcResult(
          id,
          toolErrorResult({
            error: `Free preview daily limit (${rl.limit}/day/IP) reached. Upgrade via audit_solana_mint ($0.01) or credit packs at ${origin}/v1/keys/redeem`,
            code: "RATE_LIMIT_EXCEEDED",
            limit: rl.limit,
            resetDateUtc: rl.resetDateUtc,
          })
        ),
      };
    }

    try {
      const data = await previewMint(mint, { env, fetchImpl });
      return {
        status: 200,
        headers: {},
        body: rpcResult(id, toolSuccessResult({ ...data, rateLimit: { limit: rl.limit, remaining: rl.remaining } })),
      };
    } catch (err) {
      const payload = {
        error: err?.message || String(err),
        code: err instanceof ForensicsError ? err.code : "PREVIEW_FAILED",
      };
      return {
        status: 200,
        headers: {},
        body: rpcResult(id, toolErrorResult(payload)),
      };
    }
  }

  if (toolName === "audit_solana_mint") {
    const mint = typeof args.mint === "string" ? args.mint.trim() : "";
    if (!isValidSolanaAddress(mint)) {
      return {
        status: 200,
        headers: {},
        body: rpcResult(id, toolErrorResult({ error: `Invalid Solana base58 mint address: ${mint}`, code: "INVALID_ADDRESS" })),
      };
    }

    const auth = await authorizePaidRequest({
      request,
      mcpPaymentPayload,
      pricing: PRICING.auditMint,
      resourceUrl: `${origin}/mcp`,
      method: "POST",
      inputSchema: { pathParams: { mint } },
      outputExample: { mint, riskScore: 85, riskLevel: "critical", findings: [] },
      bazaarExtension: buildMcpToolBazaar(
        "audit_solana_mint",
        { mint },
        { mint, riskScore: 85, riskLevel: "critical", findings: [] }
      ),
      env,
      fetchImpl,
    });

    if (!auth.authorized) {
      const challengePayload = auth.paymentRequired || auth.errorBody;
      return {
        status: 200,
        headers: auth.paymentRequiredHeader ? { "PAYMENT-REQUIRED": auth.paymentRequiredHeader } : {},
        body: rpcResult(id, toolErrorResult(challengePayload)),
      };
    }

    try {
      const data = await auditMint(mint, { env, fetchImpl });
      const extraMeta = auth.rail === "x402" ? { "x402/payment-response": auth.settlementResponse } : null;
      return {
        status: 200,
        headers: auth.responseHeaders || {},
        body: rpcResult(id, toolSuccessResult(data, extraMeta)),
      };
    } catch (err) {
      return {
        status: 200,
        headers: auth.responseHeaders || {},
        body: rpcResult(
          id,
          toolErrorResult({
            error: err?.message || String(err),
            code: err instanceof ForensicsError ? err.code : "AUDIT_FAILED",
          })
        ),
      };
    }
  }

  if (toolName === "audit_solana_wallet") {
    const address = typeof args.address === "string" ? args.address.trim() : "";
    if (!isValidSolanaAddress(address)) {
      return {
        status: 200,
        headers: {},
        body: rpcResult(id, toolErrorResult({ error: `Invalid Solana base58 wallet address: ${address}`, code: "INVALID_ADDRESS" })),
      };
    }

    const auth = await authorizePaidRequest({
      request,
      mcpPaymentPayload,
      pricing: PRICING.auditWallet,
      resourceUrl: `${origin}/mcp`,
      method: "POST",
      inputSchema: { pathParams: { address } },
      outputExample: { address, solBalance: { sol: 1.25 }, tokenSummary: {}, flags: [] },
      bazaarExtension: buildMcpToolBazaar(
        "audit_solana_wallet",
        { address },
        { address, solBalance: { sol: 1.25 }, tokenSummary: {}, flags: [] }
      ),
      env,
      fetchImpl,
    });

    if (!auth.authorized) {
      const challengePayload = auth.paymentRequired || auth.errorBody;
      return {
        status: 200,
        headers: auth.paymentRequiredHeader ? { "PAYMENT-REQUIRED": auth.paymentRequiredHeader } : {},
        body: rpcResult(id, toolErrorResult(challengePayload)),
      };
    }

    try {
      const data = await auditWallet(address, { env, fetchImpl });
      const extraMeta = auth.rail === "x402" ? { "x402/payment-response": auth.settlementResponse } : null;
      return {
        status: 200,
        headers: auth.responseHeaders || {},
        body: rpcResult(id, toolSuccessResult(data, extraMeta)),
      };
    } catch (err) {
      return {
        status: 200,
        headers: auth.responseHeaders || {},
        body: rpcResult(
          id,
          toolErrorResult({
            error: err?.message || String(err),
            code: err instanceof ForensicsError ? err.code : "AUDIT_FAILED",
          })
        ),
      };
    }
  }

  if (toolName === "batch_audit_solana_mints") {
    const mints = args.mints;
    if (!Array.isArray(mints) || mints.length === 0 || mints.length > 10) {
      return {
        status: 200,
        headers: {},
        body: rpcResult(
          id,
          toolErrorResult({ error: "mints must be an array of 1 to 10 valid Solana base58 addresses", code: "INVALID_BATCH_INPUT" })
        ),
      };
    }
    for (const m of mints) {
      if (!isValidSolanaAddress(typeof m === "string" ? m.trim() : "")) {
        return {
          status: 200,
          headers: {},
          body: rpcResult(id, toolErrorResult({ error: `Invalid Solana base58 mint address: ${String(m)}`, code: "INVALID_ADDRESS" })),
        };
      }
    }

    const auth = await authorizePaidRequest({
      request,
      mcpPaymentPayload,
      pricing: PRICING.auditBatch,
      resourceUrl: `${origin}/mcp`,
      method: "POST",
      inputSchema: { bodyType: "json", bodyFields: { mints: "string[] (1..10)" } },
      outputExample: { mode: "batch_mint_audit", requestedCount: 2, results: [] },
      bazaarExtension: buildMcpToolBazaar(
        "batch_audit_solana_mints",
        { mints },
        { mode: "batch_mint_audit", requestedCount: mints.length, results: [] }
      ),
      env,
      fetchImpl,
    });

    if (!auth.authorized) {
      const challengePayload = auth.paymentRequired || auth.errorBody;
      return {
        status: 200,
        headers: auth.paymentRequiredHeader ? { "PAYMENT-REQUIRED": auth.paymentRequiredHeader } : {},
        body: rpcResult(id, toolErrorResult(challengePayload)),
      };
    }

    try {
      const data = await batchAuditMints(mints, { env, fetchImpl });
      const extraMeta = auth.rail === "x402" ? { "x402/payment-response": auth.settlementResponse } : null;
      return {
        status: 200,
        headers: auth.responseHeaders || {},
        body: rpcResult(id, toolSuccessResult(data, extraMeta)),
      };
    } catch (err) {
      return {
        status: 200,
        headers: auth.responseHeaders || {},
        body: rpcResult(
          id,
          toolErrorResult({
            error: err?.message || String(err),
            code: err instanceof ForensicsError ? err.code : "BATCH_AUDIT_FAILED",
          })
        ),
      };
    }
  }

  if (toolName === "payment_receipt_sample") {
    const sample = buildPaymentReceiptSample(origin, env);
    return {
      status: 200,
      headers: {},
      body: rpcResult(id, toolSuccessResult(sample)),
    };
  }

  if (toolName === "check_solana_payment_receipt") {
    let validated;
    try {
      validated = validateReceiptCheckParams(args);
    } catch (err) {
      return {
        status: 200,
        headers: {},
        body: rpcResult(
          id,
          toolErrorResult({
            error: err?.message || String(err),
            code: err instanceof ForensicsError ? err.code : "INVALID_RECEIPT_PARAMS",
          })
        ),
      };
    }

    const qs = new URLSearchParams({
      signature: validated.signature,
      recipient: validated.recipient,
    });
    if (validated.mint) qs.set("mint", validated.mint);
    if (validated.amount_atomic) qs.set("amount_atomic", validated.amount_atomic);
    if (validated.reference) qs.set("reference", validated.reference);

    const auth = await authorizePaidRequest({
      request,
      mcpPaymentPayload,
      pricing: PRICING.receiptCheck,
      resourceUrl: `${origin}/mcp`,
      method: "POST",
      inputSchema: {
        queryParams: {
          signature: validated.signature,
          recipient: validated.recipient,
          ...(validated.mint ? { mint: validated.mint } : {}),
          ...(validated.amount_atomic ? { amount_atomic: validated.amount_atomic } : {}),
          ...(validated.reference ? { reference: validated.reference } : {}),
        },
      },
      outputExample: {
        status: "verified",
        attestation_grade: true,
        commitment: "finalized",
        mismatch_reasons: [],
      },
      bazaarExtension: buildMcpToolBazaar(
        "check_solana_payment_receipt",
        {
          signature: validated.signature,
          recipient: validated.recipient,
          ...(validated.mint ? { mint: validated.mint } : {}),
          ...(validated.amount_atomic ? { amount_atomic: validated.amount_atomic } : {}),
          ...(validated.reference ? { reference: validated.reference } : {}),
        },
        {
          status: "verified",
          attestation_grade: true,
          commitment: "finalized",
          mismatch_reasons: [],
        }
      ),
      env,
      fetchImpl,
    });

    if (!auth.authorized) {
      const challengePayload = auth.paymentRequired || auth.errorBody;
      return {
        status: 200,
        headers: auth.paymentRequiredHeader ? { "PAYMENT-REQUIRED": auth.paymentRequiredHeader } : {},
        body: rpcResult(id, toolErrorResult(challengePayload)),
      };
    }

    const result = await checkPaymentReceipt(validated, { env, fetchImpl });
    const extraMeta = auth.rail === "x402" ? { "x402/payment-response": auth.settlementResponse } : null;
    if (result.httpStatus === 503) {
      return {
        status: 200,
        headers: auth.responseHeaders || {},
        body: rpcResult(id, toolErrorResult(result.receipt)),
      };
    }
    return {
      status: 200,
      headers: auth.responseHeaders || {},
      body: rpcResult(id, toolSuccessResult(result.receipt, extraMeta)),
    };
  }

  if (toolName === "get_payment_fixture_pack") {
    const version = args.version !== undefined && args.version !== null ? String(args.version).trim() : "1";
    if (version !== "1") {
      return {
        status: 200,
        headers: {},
        body: rpcResult(
          id,
          toolErrorResult({
            error: `Unsupported fixture pack version '${version}'. Supported versions: 1`,
            code: "UNSUPPORTED_FIXTURE_VERSION",
          })
        ),
      };
    }

    const auth = await authorizePaidRequest({
      request,
      mcpPaymentPayload,
      pricing: PRICING.receiptFixtures,
      resourceUrl: `${origin}/mcp`,
      method: "POST",
      inputSchema: { queryParams: { version } },
      outputExample: {
        mode: "payment_fixture_pack",
        pack_id: "solana-payment-receipt-fixtures-v1",
        version: "1",
        case_count: 12,
      },
      bazaarExtension: buildMcpToolBazaar(
        "get_payment_fixture_pack",
        { version },
        {
          mode: "payment_fixture_pack",
          pack_id: "solana-payment-receipt-fixtures-v1",
          version: "1",
          case_count: 12,
        }
      ),
      env,
      fetchImpl,
    });

    if (!auth.authorized) {
      const challengePayload = auth.errorBody || auth.paymentRequired;
      return {
        status: 200,
        headers: auth.paymentRequiredHeader ? { "PAYMENT-REQUIRED": auth.paymentRequiredHeader } : {},
        body: rpcResult(id, toolErrorResult(challengePayload)),
      };
    }

    const pack = await buildPaymentFixturePack(version, env);
    const extraMeta = auth.rail === "x402" ? { "x402/payment-response": auth.settlementResponse } : null;
    return {
      status: 200,
      headers: auth.responseHeaders || {},
      body: rpcResult(id, toolSuccessResult(pack, extraMeta)),
    };
  }

  return {
    status: 200,
    headers: {},
    body: rpcError(id, -32602, `Unknown tool: ${String(toolName)}`),
  };
}
