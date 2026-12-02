import { getConfig, PRICING } from "./config.js";
import { authorizePaidRequest, checkFreePreviewRateLimit } from "./payments.js";
import {
  auditMint,
  auditWallet,
  batchAuditMints,
  ForensicsError,
  isValidSolanaAddress,
  previewMint,
} from "./solana.js";

export const MCP_TOOLS = [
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
      "PAID ($0.02 via x402 USDT/USDC, X-API-Key, or X-Solana-Tx): Deep Solana SPL & Token-2022 rug forensics report with full Token-2022 extension proofs, mint/freeze authority checks, top-20 holder concentration percentages (top1/top5/top10/top20), recent mint signatures, and deterministic 0-100 risk score.",
    inputSchema: {
      type: "object",
      properties: {
        mint: {
          type: "string",
          description: "Solana base58 SPL or Token-2022 mint address to audit",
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
      "PAID ($0.02 via x402 USDT/USDC, X-API-Key, or X-Solana-Tx): Solana wallet counterparty & exposure audit returning SOL balance, executable/program flags, SPL vs Token-2022 token counts, top holdings, frozen/delegated account flags, and dust/zero-balance exposure.",
    inputSchema: {
      type: "object",
      properties: {
        address: {
          type: "string",
          description: "Solana base58 wallet address to audit",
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
      "PAID ($0.05 via x402 USDT/USDC, X-API-Key, or X-Solana-Tx): Batch deep Solana SPL & Token-2022 mint audit for up to 10 mints in a single call.",
    inputSchema: {
      type: "object",
      properties: {
        mints: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 10,
          description: "Array of 1 to 10 Solana base58 mint addresses",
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
];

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
          "Use preview_solana_mint (free) for fast authority & Token-2022 extension checks. Paid tools (audit_solana_mint, audit_solana_wallet, batch_audit_solana_mints) accept x402 v2 _meta['x402/payment'], X-API-Key, Authorization: Bearer, or X-Solana-Tx headers.",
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
            error: `Free preview daily limit (${rl.limit}/day/IP) reached. Upgrade via audit_solana_mint ($0.02) or credit packs at ${origin}/v1/keys/redeem`,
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
      resourceUrl: `${origin}/v1/audit/mint/${mint}`,
      method: "GET",
      inputSchema: { pathParams: { mint } },
      outputExample: { mint, riskScore: 85, riskLevel: "critical", findings: [] },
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
      resourceUrl: `${origin}/v1/audit/wallet/${address}`,
      method: "GET",
      inputSchema: { pathParams: { address } },
      outputExample: { address, solBalance: { sol: 1.25 }, tokenSummary: {}, flags: [] },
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
      resourceUrl: `${origin}/v1/audit/batch`,
      method: "POST",
      inputSchema: { bodyType: "json", bodyFields: { mints: "string[] (1..10)" } },
      outputExample: { mode: "batch_mint_audit", requestedCount: 2, results: [] },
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

  return {
    status: 200,
    headers: {},
    body: rpcError(id, -32602, `Unknown tool: ${String(toolName)}`),
  };
}
