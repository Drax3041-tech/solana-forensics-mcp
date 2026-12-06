export const DEFAULTS = Object.freeze({
  serviceName: "Solana Forensics MCP",
  serviceVersion: "1.2.0",
  solanaNetworkCaip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  settlementWallet: "CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt",
  usdtMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  usdtAta: "B3wn5B19BwAyV2Zeimb5nQKNEHqyzeebJ5WbG12AanTo",
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  usdcAta: "B1vzGkmrQSQhEBb9HBsuC7DpcwdeXUZLVZZYZd8kBjQr",
  splTokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022Program: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  associatedTokenProgram: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  systemProgram: "11111111111111111111111111111111",
  defaultPreviewMint: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD (Token-2022)
  primaryFacilitatorUrl: "https://facilitator.payai.network",
  fallbackFacilitatorUrl: "https://x402.dexter.cash",
  fallbackPayAiFeePayer: "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww",
  fallbackDexterFeePayer: "DeXterR2kQm8AvRHnNPatWkE46TfAcMeBDjb6FySoAb8",
  solanaRpcUrls: [
    "https://solana-rpc.publicnode.com",
    "https://api.mainnet-beta.solana.com",
  ],
  freePreviewDailyLimit: 20,
  rpcCacheTtlSeconds: 45,
  usdcAtaCacheTtlSeconds: 300,
  facilitatorCacheTtlSeconds: 300,
  solPriceCacheTtlSeconds: 300,
  fallbackSolPriceUsd: 150,
  solSlippageTolerance: 0.03,
});

export const USDC_ATA_RENT_DISCLOSURE =
  "First USDC payment to this wallet may require ~0.00149 SOL refundable token-account rent funded by sender plus network fees; SOL and USDT require no new recipient account.";

export const PRICING = Object.freeze({
  tokenIntel: Object.freeze({
    id: "token_intel", usd: 0.005, atomicStable: "5000", apiKeyCalls: 1,
    description: "Solana mint audit, market liquidity and price, and external risk summary",
  }),
  trenchesTrending: Object.freeze({
    id: "trenches_trending", usd: 0.005, atomicStable: "5000", apiKeyCalls: 1,
    description: "Solana DexScreener top boosts with market, authority, and risk enrichment",
  }),
  auditMint: Object.freeze({
    id: "audit_mint",
    usd: 0.01,
    atomicStable: "10000", // 6 decimals
    apiKeyCalls: 1,
    description:
      "Deep Solana SPL & Token-2022 mint audit with extensions, authorities, top-20 concentration, and deterministic rug risk score",
  }),
  auditWallet: Object.freeze({
    id: "audit_wallet",
    usd: 0.01,
    atomicStable: "10000",
    apiKeyCalls: 1,
    description:
      "Solana wallet counterparty, SOL balance, SPL & Token-2022 exposure, frozen account, and dust audit",
  }),
  auditBatch: Object.freeze({
    id: "audit_batch",
    usd: 0.03,
    atomicStable: "30000",
    apiKeyCalls: 3,
    maxMints: 10,
    description:
      "Batch deep Solana mint audit for up to 10 SPL/Token-2022 mints in one request",
  }),
  receiptCheck: Object.freeze({
    id: "receipt_check",
    usd: 0.01,
    atomicStable: "10000",
    apiKeyCalls: 1,
    description:
      "Finalized Solana payment receipt verification & reconciliation check (recipient, mint/SOL, atomic amount, and optional reference key)",
  }),
  receiptFixtures: Object.freeze({
    id: "receipt_fixtures",
    usd: 2.0,
    atomicStable: "2000000",
    apiKeyCalls: 100,
    fixturePackAccess: true,
    description:
      "12-case Solana Payment Receipt & Reconciliation JSONL fixture pack with SHA-256 manifest and runnable Node.js local verifier harness",
  }),
});

export const CREDIT_PACKS = Object.freeze({
  receipt_kit: Object.freeze({
    id: "receipt_kit",
    name: "Payment Receipt Kit ($2 Pack)",
    usd: 2.0,
    atomicStable: "2000000",
    calls: 100,
    includesFixturePack: true,
    ttlDays: null,
  }),
  starter: Object.freeze({
    id: "starter",
    name: "Starter Credit Pack",
    usd: 2.0,
    atomicStable: "2000000",
    calls: 150,
    includesFixturePack: true,
    ttlDays: null,
  }),
  builder: Object.freeze({
    id: "builder",
    name: "Builder Credit Pack",
    usd: 5.0,
    atomicStable: "5000000",
    calls: 500,
    includesFixturePack: true,
    ttlDays: null,
  }),
  pro_30d: Object.freeze({
    id: "pro_30d",
    name: "Pro 30-Day Pass",
    usd: 15.0,
    atomicStable: "15000000",
    calls: 5000,
    includesFixturePack: true,
    ttlDays: 30,
  }),
});

export function getConfig(env = {}) {
  const rpcList =
    typeof env.SOLANA_RPC_URLS === "string" && env.SOLANA_RPC_URLS.trim()
      ? env.SOLANA_RPC_URLS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : DEFAULTS.solanaRpcUrls;

  const parsedFreeLimit = Number.parseInt(env.FREE_PREVIEW_DAILY_LIMIT ?? "", 10);
  const rawAtaMode = String(env.USDC_ATA_INITIALIZED ?? "auto").trim().toLowerCase();
  const usdcAtaInitializedMode =
    rawAtaMode === "true" ? "true" : rawAtaMode === "false" ? "false" : "auto";

  return {
    serviceName: env.SERVICE_NAME || DEFAULTS.serviceName,
    serviceVersion: env.SERVICE_VERSION || DEFAULTS.serviceVersion,
    solanaNetworkCaip2: env.SOLANA_NETWORK_CAIP2 || DEFAULTS.solanaNetworkCaip2,
    settlementWallet: env.SETTLEMENT_WALLET || DEFAULTS.settlementWallet,
    usdtMint: env.USDT_MINT || DEFAULTS.usdtMint,
    usdtAta: env.USDT_ATA || DEFAULTS.usdtAta,
    usdcMint: env.USDC_MINT || DEFAULTS.usdcMint,
    usdcAta: env.USDC_ATA || DEFAULTS.usdcAta,
    usdcAtaInitializedMode,
    splTokenProgram: DEFAULTS.splTokenProgram,
    token2022Program: DEFAULTS.token2022Program,
    associatedTokenProgram: DEFAULTS.associatedTokenProgram,
    systemProgram: DEFAULTS.systemProgram,
    defaultPreviewMint: DEFAULTS.defaultPreviewMint,
    primaryFacilitatorUrl: env.PRIMARY_FACILITATOR_URL || DEFAULTS.primaryFacilitatorUrl,
    fallbackFacilitatorUrl: env.FALLBACK_FACILITATOR_URL || DEFAULTS.fallbackFacilitatorUrl,
    solanaRpcUrls: rpcList,
    freePreviewDailyLimit:
      Number.isFinite(parsedFreeLimit) && parsedFreeLimit > 0
        ? parsedFreeLimit
        : DEFAULTS.freePreviewDailyLimit,
    rpcCacheTtlSeconds: DEFAULTS.rpcCacheTtlSeconds,
    usdcAtaCacheTtlSeconds: DEFAULTS.usdcAtaCacheTtlSeconds,
    facilitatorCacheTtlSeconds: DEFAULTS.facilitatorCacheTtlSeconds,
    solPriceCacheTtlSeconds: DEFAULTS.solPriceCacheTtlSeconds,
    fallbackSolPriceUsd: DEFAULTS.fallbackSolPriceUsd,
    solSlippageTolerance: DEFAULTS.solSlippageTolerance,
  };
}

export const SAMPLE_RECEIPT_SIGNATURE =
  "SXjHQQy8cdGttRdEyGuAQzmbr9ubF7CHzXrdHNoDdCRGmRmiDdZQVRYZsT1F6KLxxdS71hGMhppMQeD292psVn1";
export const SAMPLE_RECEIPT_AMOUNT_ATOMIC = "5989590";
