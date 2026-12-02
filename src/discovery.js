import { conversionPanel } from "./conversion.js";
import { CREDIT_PACKS, PRICING } from "./config.js";
import { MCP_TOOLS } from "./mcp.js";

function buildAcceptedAssets(config, usdcAtaInitialized) {
  const assets = [
    {
      symbol: "USDT",
      mint: config.usdtMint,
      decimals: 6,
      x402Active: true,
      directSolanaPay: true,
    },
    {
      symbol: "USDC",
      mint: config.usdcMint,
      decimals: 6,
      x402Active: Boolean(usdcAtaInitialized),
      directSolanaPay: true,
      note: usdcAtaInitialized
        ? "Canonical USDC ATA initialized; active on both x402 and direct Solana Pay."
        : "Direct Solana Pay USDC active now (auto-initializes canonical USDC ATA); x402 USDC auto-enables upon ATA initialization.",
    },
    {
      symbol: "SOL",
      mint: "native",
      decimals: 9,
      x402Active: false,
      directSolanaPay: true,
    },
  ];
  return assets;
}

export function buildOpenApiSpec(origin, { config, facilitatorInfo, usdcAtaInitialized }) {
  const activeX402Assets = usdcAtaInitialized
    ? [config.usdtMint, config.usdcMint]
    : [config.usdtMint];

  const xPaymentInfo = (pricing) => ({
    protocol: "x402",
    version: 2,
    scheme: "exact",
    network: config.solanaNetworkCaip2,
    priceUsd: pricing.usd,
    amountAtomic: pricing.atomicStable,
    payTo: config.settlementWallet,
    assets: activeX402Assets,
    facilitator: facilitatorInfo.url,
    feePayer: facilitatorInfo.feePayer,
    alternativeAuth: ["X-API-Key", "Authorization: Bearer", "X-Solana-Tx"],
  });

  return {
    openapi: "3.1.0",
    info: {
      title: config.serviceName,
      version: config.serviceVersion,
      description:
        "Deterministic Solana SPL & Token-2022 security forensics API + Remote MCP server. Audits mint/freeze authorities, dangerous Token-2022 extensions (PermanentDelegate, TransferHook, TransferFeeConfig, DefaultAccountState, MintCloseAuthority, Pausable, NonTransferable), top-20 holder concentration, and wallet Token-2022 exposure.",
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
      "/v1/audit/mint/{mint}": {
        get: {
          operationId: "auditSolanaMint",
          summary: "Deep SPL & Token-2022 mint audit with top-20 holder concentration & 0-100 risk score ($0.02)",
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
          summary: "Solana wallet SOL balance, SPL & Token-2022 holdings, frozen/dust exposure audit ($0.02)",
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
          summary: "Batch deep Solana mint audit for up to 10 mints in one call ($0.05)",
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
          summary: "Streamable HTTP JSON-RPC 2.0 Remote MCP Server endpoint",
          responses: {
            200: { description: "JSON-RPC 2.0 MCP response" },
          },
        },
      },
    },
  };
}

export function buildMcpServerCard(origin, { config, facilitatorInfo, usdcAtaInitialized }) {
  return {
    schemaVersion: "1.0",
    name: "solana-forensics-mcp",
    title: config.serviceName,
    version: config.serviceVersion,
    description:
      "Deterministic Solana SPL & Token-2022 rug forensics, extension safety audit, top-20 concentration, and wallet exposure MCP server.",
    homepage: origin,
    openapi: `${origin}/openapi.json`,
    transport: {
      type: "streamable-http",
      url: `${origin}/mcp`,
    },
    authentication: {
      freeTools: ["preview_solana_mint"],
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
      feePayer: facilitatorInfo.feePayer,
      usdcAtaInitialized: Boolean(usdcAtaInitialized),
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

export function buildX402Discovery(origin, { config, facilitatorInfo, usdcAtaInitialized }) {
  const activeAssets = usdcAtaInitialized ? [config.usdtMint, config.usdcMint] : [config.usdtMint];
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
    },
    usdcAta: config.usdcAta,
    usdcAtaInitialized: Boolean(usdcAtaInitialized),
    activeX402Assets: activeAssets,
    resources: [
      {
        url: `${origin}/v1/audit/mint/{mint}`,
        method: "GET",
        priceUsd: PRICING.auditMint.usd,
        amountAtomic: PRICING.auditMint.atomicStable,
        description: PRICING.auditMint.description,
      },
      {
        url: `${origin}/v1/audit/wallet/{address}`,
        method: "GET",
        priceUsd: PRICING.auditWallet.usd,
        amountAtomic: PRICING.auditWallet.atomicStable,
        description: PRICING.auditWallet.description,
      },
      {
        url: `${origin}/v1/audit/batch`,
        method: "POST",
        priceUsd: PRICING.auditBatch.usd,
        amountAtomic: PRICING.auditBatch.atomicStable,
        description: PRICING.auditBatch.description,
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

export function renderLandingPage(origin, { config, facilitatorInfo, usdcAtaInitialized, solPriceUsd }) {
  const wallet = config.settlementWallet;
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
  <title>${config.serviceName} — Solana Token-2022 & Rug Forensics API + MCP</title>
  <style>
    :root { --bg: #0b0f17; --card: #131a26; --border: #223047; --text: #e6edf7; --muted: #93a4bd; --accent: #14f195; --accent2: #9945ff; --warn: #f59e0b; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.55; }
    main { max-width: 980px; margin: 0 auto; padding: 36px 20px 64px; }
    h1 { font-size: 2rem; margin: 0 0 8px; letter-spacing: -0.02em; }
    h2 { font-size: 1.25rem; margin: 28px 0 12px; color: var(--accent); }
    p { color: var(--muted); }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; background: rgba(20, 241, 149, 0.12); color: var(--accent); border: 1px solid rgba(20, 241, 149, 0.35); margin-right: 8px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; margin-top: 16px; }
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
      <span class="badge">Solana Mainnet-Beta</span>
      <span class="badge">Token-2022 Forensics</span>
      <span class="badge">x402 v2 + Remote MCP</span>
    </div>
    <h1>${config.serviceName}</h1>
    <p>Deterministic, zero-hallucination Solana SPL &amp; Token-2022 security forensics API and Streamable HTTP Remote MCP Server. Inspect mint/freeze authorities, dangerous Token-2022 extensions (<code>PermanentDelegate</code>, <code>TransferHook</code>, <code>TransferFeeConfig</code>, <code>DefaultAccountState</code>, <code>MintCloseAuthority</code>, <code>Pausable</code>), top-20 holder concentration, and wallet exposure in one call.</p>

    <h2>Try Live Free Previews (20/day/IP)</h2>
    <div class="card">
      <p style="margin-top:0">Test real on-chain Token-2022 &amp; SPL detection immediately — no signup, no API key:</p>
      <a class="btn" href="${origin}/v1/preview/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo">PYUSD (Token-2022 Extensions)</a>
      <a class="btn" href="${origin}/v1/preview/mint/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v">USDC (Classic SPL)</a>
      <a class="btn" href="${origin}/openapi.json">OpenAPI 3.1</a>
      <a class="btn" href="${origin}/.well-known/mcp/server-card.json">MCP Server Card</a>
      <a class="btn" href="${origin}/health">Live Health</a>
      <a class="btn" href="https://github.com/Drax3041-tech/solana-forensics-mcp">GitHub</a>
      <a class="btn" href="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp">Glama MCP Connector</a>
      <div style="margin-top:12px">
        <a href="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp"><img src="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp/badges/score.svg" alt="Solana Forensics MCP connector" height="24" /></a>
      </div>
    </div>

  ${conversionPanel({wallet:config.settlementWallet,usdcMint:config.usdcMint,usdtMint:config.usdtMint,mint:true,service:"solana-forensics-mcp",paid:"/v1/audit/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",packs:Object.values(CREDIT_PACKS).map(t=>({id:t.id,name:t.name,usd:t.usd.toFixed(2),calls:t.calls,sol:solPriceUsd>0?(Math.ceil(t.usd / solPriceUsd * 1e9)/1e9).toFixed(9):null}))})}
    <h2>Endpoints &amp; Pricing</h2>
    <table>
      <thead>
        <tr><th>Route</th><th>MCP Tool</th><th>Price</th><th>Description</th></tr>
      </thead>
      <tbody>
        <tr><td class="mono">GET /v1/preview/mint/:mint</td><td class="mono">preview_solana_mint</td><td>FREE (20/day)</td><td>Authorities + Token-2022 extensions &amp; preview risk score</td></tr>
        <tr><td class="mono">GET /v1/audit/mint/:mint</td><td class="mono">audit_solana_mint</td><td>$0.02</td><td>Deep mint audit + top-20 concentration + recent activity + 0-100 score</td></tr>
        <tr><td class="mono">GET /v1/audit/wallet/:address</td><td class="mono">audit_solana_wallet</td><td>$0.02</td><td>Wallet SOL, SPL &amp; Token-2022 exposure, frozen &amp; dust flags</td></tr>
        <tr><td class="mono">POST /v1/audit/batch</td><td class="mono">batch_audit_solana_mints</td><td>$0.05</td><td>Batch deep audit up to 10 mints in one request</td></tr>
        <tr><td class="mono">POST /v1/keys/redeem</td><td>—</td><td>Self-serve</td><td>Redeem confirmed Solana SOL/USDT/USDC tx into a durable API key</td></tr>
      </tbody>
    </table>

    <h2>Permissionless Solana Pay Credit Packs</h2>
    <p>Send native <strong>SOL</strong>, <strong>USDT</strong>, or <strong>USDC</strong> on Solana Mainnet-Beta directly to <code class="mono">${wallet}</code>, then redeem your transaction signature at <code>POST /v1/keys/redeem</code>.</p>
    <div class="grid">
      <div class="card">
        <h3>Starter Pack</h3>
        <div class="price">$2.00</div>
        <p>150 deep audit calls (~$0.013/call). No expiration.</p>
        <a class="btn" href="${usdtSolanaPay(2, "Starter")}">Pay 2 USDT</a>
        <a class="btn" href="${usdcSolanaPay(2, "Starter")}">Pay 2 USDC</a>
        <a class="btn" href="${solSolanaPay("Starter")}">Pay SOL</a>
      </div>
      <div class="card">
        <h3>Builder Pack</h3>
        <div class="price">$5.00</div>
        <p>500 deep audit calls ($0.010/call). No expiration.</p>
        <a class="btn" href="${usdtSolanaPay(5, "Builder")}">Pay 5 USDT</a>
        <a class="btn" href="${usdcSolanaPay(5, "Builder")}">Pay 5 USDC</a>
        <a class="btn" href="${solSolanaPay("Builder")}">Pay SOL</a>
      </div>
      <div class="card">
        <h3>Pro 30-Day Pass</h3>
        <div class="price">$15.00</div>
        <p>5,000 deep audit calls over 30 days ($0.003/call).</p>
        <a class="btn" href="${usdtSolanaPay(15, "Pro 30d")}">Pay 15 USDT</a>
        <a class="btn" href="${usdcSolanaPay(15, "Pro 30d")}">Pay 15 USDC</a>
        <a class="btn" href="${solSolanaPay("Pro 30d")}">Pay SOL</a>
      </div>
    </div>

    <h2>Quickstart (curl)</h2>
    <pre><code># 1. Free preview on PYUSD (Token-2022 with PermanentDelegate &amp; TransferHook)
curl -s ${origin}/v1/preview/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo | jq .

# 2. Paid deep audit (returns HTTP 402 with x402 v2 PAYMENT-REQUIRED header)
curl -i ${origin}/v1/audit/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo

# 3. Redeem a confirmed Solana SOL/USDT/USDC tx into a durable API key
curl -s -X POST ${origin}/v1/keys/redeem \\
  -H "Content-Type: application/json" \\
  -d '{"txSignature":"&lt;CONFIRMED_MAINNET_TX_SIG&gt;","pack":"builder"}' | jq .

# 4. Call paid endpoint with your API key
curl -s -H "X-API-Key: sf_live_..." ${origin}/v1/audit/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo | jq .</code></pre>

    <h2>Claude Code / Cursor / Codex Remote MCP Config</h2>
    <pre><code>${mcpSnippet.replace(/</g, "&lt;")}</code></pre>

    <h2>Settlement &amp; x402 Status</h2>
    <div class="card mono">
      Settlement Wallet: ${wallet}<br/>
      x402 Facilitator: ${facilitatorInfo.url} (feePayer: ${facilitatorInfo.feePayer})<br/>
      Active x402 Assets: ${usdcAtaInitialized ? "USDT + USDC" : "USDT (USDC auto-enables when canonical ATA initializes)"}<br/>
      Direct Solana Pay Assets: SOL, USDT, USDC
    </div>
  </main>
</body>
</html>`;
}

export function buildLlmsTxt(origin, { config, facilitatorInfo, usdcAtaInitialized }) {
  const activeX402Assets = usdcAtaInitialized
    ? "USDT, USDC"
    : "USDT (USDC auto-enables when canonical ATA initializes)";
  const packLines = Object.values(CREDIT_PACKS).map(
    (p) => `- ${p.id} ($${p.usd.toFixed(2)} USD): ${p.calls} calls${p.ttlDays ? ` / ${p.ttlDays}d` : ""} — ${p.name}`
  );

  return [
    `# ${config.serviceName} (v${config.serviceVersion})`,
    "",
    "> Deterministic Solana SPL & Token-2022 security forensics API and Remote MCP Server. Audits mint/freeze authorities, dangerous Token-2022 extensions (PermanentDelegate, TransferHook, TransferFeeConfig, DefaultAccountState, MintCloseAuthority, Pausable, NonTransferable), top-20 holder concentration, and wallet exposure.",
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
    "## Free Preview Endpoint (20/day/IP, no auth)",
    `- GET ${origin}/v1/preview/mint/{mint} — Basic SPL & Token-2022 authorities, extensions, and preview risk score (example: ${origin}/v1/preview/mint/${config.defaultPreviewMint})`,
    "",
    "## Paid REST Endpoints",
    `- GET ${origin}/v1/audit/mint/{mint} ($${PRICING.auditMint.usd.toFixed(2)}) — Deep mint forensics + top-20 concentration + recent activity + 0-100 risk score`,
    `- GET ${origin}/v1/audit/wallet/{address} ($${PRICING.auditWallet.usd.toFixed(2)}) — Wallet SOL, SPL & Token-2022 exposure, frozen & dust flags`,
    `- POST ${origin}/v1/audit/batch ($${PRICING.auditBatch.usd.toFixed(2)}) — Batch deep audit for up to 10 mints in one call`,
    "",
    "## Remote MCP Tools (POST /mcp)",
    "- preview_solana_mint (FREE, 20/day/IP)",
    `- audit_solana_mint ($${PRICING.auditMint.usd.toFixed(2)})`,
    `- audit_solana_wallet ($${PRICING.auditWallet.usd.toFixed(2)})`,
    `- batch_audit_solana_mints ($${PRICING.auditBatch.usd.toFixed(2)})`,
    "",
    "## Permissionless Payment Rails (Solana Mainnet-Beta)",
    `- Network: ${config.solanaNetworkCaip2}`,
    `- Settlement Wallet: ${config.settlementWallet}`,
    `- Rail 1 (x402 v2): Facilitator ${facilitatorInfo.url} (feePayer ${facilitatorInfo.feePayer}); active x402 assets: ${activeX402Assets}. Send PAYMENT-SIGNATURE header or MCP _meta["x402/payment"].`,
    `- Rail 2 (Direct Solana Tx Proof): Send SOL, USDT (${config.usdtMint}), or USDC (${config.usdcMint}) directly to ${config.settlementWallet} and pass X-Solana-Tx: <signature>.`,
    `- Rail 3 (Prepaid API Key Packs): Redeem any confirmed SOL, USDT, or USDC tx at POST ${origin}/v1/keys/redeem and pass X-API-Key: <key>.`,
    ...packLines,
    "",
  ].join("\n");
}
