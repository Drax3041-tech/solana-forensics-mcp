import test from "node:test";
import assert from "node:assert/strict";
import {
  auditMint,
  auditWallet,
  batchAuditMints,
  computeHolderConcentration,
  ForensicsError,
  isValidSolanaAddress,
  isValidSolanaSignature,
  parseToken2022Extensions,
  scoreMintRisk,
  solanaRpcCall,
} from "../src/solana.js";
import { DEFAULTS } from "../src/config.js";

function createMockKv() {
  const store = new Map();
  const puts = [];
  return {
    store,
    puts,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, opts = {}) {
      if (opts.expirationTtl !== undefined && opts.expirationTtl < 60) {
        throw new Error(`KV expirationTtl must be >= 60, got ${opts.expirationTtl}`);
      }
      puts.push({ key, value, opts });
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

const PYUSD_MINT = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WALLET = DEFAULTS.settlementWallet;

test("base58 Solana address & signature validation", () => {
  assert.equal(isValidSolanaAddress(PYUSD_MINT), true);
  assert.equal(isValidSolanaAddress(USDC_MINT), true);
  assert.equal(isValidSolanaAddress(WALLET), true);
  assert.equal(isValidSolanaAddress("11111111111111111111111111111111"), true); // 32 zero bytes

  // Reject invalid alphabet chars (0, O, I, l), wrong lengths, non-strings
  assert.equal(isValidSolanaAddress("0OIl1111111111111111111111111111"), false);
  assert.equal(isValidSolanaAddress("too-short"), false);
  assert.equal(isValidSolanaAddress("1".repeat(33)), false); // 33 bytes
  assert.equal(isValidSolanaAddress(""), false);
  assert.equal(isValidSolanaAddress(null), false);

  // Valid 64-byte signature (64 leading zero bytes = 64 '1's, or realistic 88-char sig)
  assert.equal(isValidSolanaSignature("1".repeat(64)), true);
  assert.equal(isValidSolanaSignature("5".repeat(88)), true);
  assert.equal(isValidSolanaSignature("not-a-valid-sig"), false);
  assert.equal(isValidSolanaSignature("1".repeat(63)), false);
});

test("Token-2022 extension parser detects dangerous & mutable extensions accurately", () => {
  const rugExtensions = [
    { extension: "permanentDelegate", state: { delegate: WALLET } },
    { extension: "transferHook", state: { authority: WALLET, programId: PYUSD_MINT } },
    {
      extension: "transferFeeConfig",
      state: {
        newerTransferFee: { epoch: 600, maximumFee: 1000000, transferFeeBasisPoints: 750 },
        olderTransferFee: { epoch: 599, maximumFee: 1000000, transferFeeBasisPoints: 500 },
        transferFeeConfigAuthority: WALLET,
        withdrawWithheldAuthority: WALLET,
        withheldAmount: 0,
      },
    },
    { extension: "defaultAccountState", state: { accountState: "frozen" } },
    { extension: "mintCloseAuthority", state: { closeAuthority: WALLET } },
    { extension: "nonTransferable", state: {} },
    { extension: "pausable", state: { authority: WALLET, paused: true } },
    { extension: "confidentialTransferMint", state: { authority: WALLET, autoApproveNewAccounts: false } },
    { extension: "tokenMetadata", state: { name: "RugCoin", symbol: "RUG", uri: "https://example.com", updateAuthority: WALLET } },
  ];

  const parsed = parseToken2022Extensions(rugExtensions);
  const codes = new Set(parsed.findings.map((f) => f.code));

  assert.equal(parsed.permanentDelegate, WALLET);
  assert.equal(parsed.transferHook.programId, PYUSD_MINT);
  assert.equal(parsed.transferFeeConfig.activeBasisPoints, 750);
  assert.equal(parsed.defaultAccountState, "frozen");
  assert.equal(parsed.nonTransferable, true);
  assert.equal(parsed.pausable.paused, true);
  assert.equal(parsed.tokenMetadata.symbol, "RUG");

  assert.ok(codes.has("TOKEN2022_PERMANENT_DELEGATE"));
  assert.ok(codes.has("TOKEN2022_TRANSFER_HOOK_ACTIVE"));
  assert.ok(codes.has("TOKEN2022_HIGH_TRANSFER_FEE"));
  assert.ok(codes.has("TOKEN2022_DEFAULT_ACCOUNT_FROZEN"));
  assert.ok(codes.has("TOKEN2022_MINT_CLOSE_AUTHORITY"));
  assert.ok(codes.has("TOKEN2022_NON_TRANSFERABLE"));
  assert.ok(codes.has("TOKEN2022_PAUSED"));
  assert.ok(codes.has("TOKEN2022_CONFIDENTIAL_TRANSFER"));
  assert.ok(codes.has("TOKEN2022_MUTABLE_METADATA"));

  const risk = scoreMintRisk({
    mintInfo: { isInitialized: true, mintAuthority: WALLET, freezeAuthority: WALLET, supply: "1000000" },
    extensionsAudit: parsed,
  });
  assert.equal(risk.riskScore, 100);
  assert.equal(risk.riskLevel, "critical");
  assert.equal(risk.findings[0].severity, "critical");
});

test("Token-2022 mutable zero-fee and null-programId transferHook (PYUSD shape)", () => {
  const pyusdExtensions = [
    { extension: "permanentDelegate", state: { delegate: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk" } },
    { extension: "transferHook", state: { authority: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk", programId: null } },
    {
      extension: "transferFeeConfig",
      state: {
        newerTransferFee: { epoch: 605, maximumFee: 0, transferFeeBasisPoints: 0 },
        olderTransferFee: { epoch: 605, maximumFee: 0, transferFeeBasisPoints: 0 },
        transferFeeConfigAuthority: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk",
        withdrawWithheldAuthority: "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk",
        withheldAmount: 0,
      },
    },
  ];
  const parsed = parseToken2022Extensions(pyusdExtensions);
  const codes = new Set(parsed.findings.map((f) => f.code));
  assert.ok(codes.has("TOKEN2022_PERMANENT_DELEGATE"));
  assert.ok(codes.has("TOKEN2022_TRANSFER_HOOK_MUTABLE"));
  assert.ok(codes.has("TOKEN2022_TRANSFER_FEE_MUTABLE"));
  assert.ok(!codes.has("TOKEN2022_TRANSFER_HOOK_ACTIVE"));
});

test("Clean revoked SPL mint scores 0 (low)", () => {
  const risk = scoreMintRisk({
    mintInfo: { isInitialized: true, mintAuthority: null, freezeAuthority: null, supply: "1000000000" },
    extensionsAudit: parseToken2022Extensions([]),
    concentration: computeHolderConcentration(
      Array.from({ length: 20 }, (_, i) => ({ address: `Holder${i}`, amount: "10000000" })),
      "1000000000",
      6
    ),
  });
  assert.equal(risk.riskScore, 0);
  assert.equal(risk.riskLevel, "low");
  assert.equal(risk.findings.length, 0);
});

test("Holder concentration BigInt math & extreme concentration flags", () => {
  const supply = "1000000000000000000"; // 1e18 (exceeds JS safe integer!)
  const accounts = [
    { address: "Whale1", amount: "550000000000000000" }, // 55%
    { address: "Whale2", amount: "150000000000000000" }, // 15%
    { address: "Whale3", amount: "150000000000000000" }, // 15%
    { address: "Holder4", amount: "50000000000000000" }, // 5%
  ];
  const conc = computeHolderConcentration(accounts, supply, 9);
  assert.equal(conc.top1Pct, 55);
  assert.equal(conc.top5Pct, 90);
  assert.equal(conc.top10Pct, 90);
  assert.equal(conc.top20Pct, 90);

  const codes = new Set(conc.findings.map((f) => f.code));
  assert.ok(codes.has("CONCENTRATION_TOP1_EXTREME"));
  assert.ok(codes.has("CONCENTRATION_TOP10_EXTREME"));

  // Zero supply edge case
  const zeroConc = computeHolderConcentration(accounts, "0", 9);
  assert.equal(zeroConc.top1Pct, 0);
  assert.equal(zeroConc.findings.length, 0);
});

test("solanaRpcCall falls back on HTTP 429 and caches with >=60s KV TTL", async () => {
  const kv = createMockKv();
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push(url);
    if (url.includes("mainnet-beta")) {
      return new Response("rate limited", { status: 429 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: 42 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const first = await solanaRpcCall("getBalance", [WALLET], {
    env: {
      FORENSICS_RPC_CACHE_KV: kv,
      SOLANA_RPC_URLS: "https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com",
    },
    fetchImpl: mockFetch,
    cacheTtlSeconds: 30,
  });
  assert.equal(first.cached, false);
  assert.equal(first.result.value, 42);
  assert.equal(calls.length, 2);
  assert.ok(kv.puts[0].opts.expirationTtl >= 60);

  const second = await solanaRpcCall("getBalance", [WALLET], {
    env: {
      FORENSICS_RPC_CACHE_KV: kv,
      SOLANA_RPC_URLS: "https://api.mainnet-beta.solana.com,https://solana-rpc.publicnode.com",
    },
    fetchImpl: mockFetch,
    cacheTtlSeconds: 30,
  });
  assert.equal(second.cached, true);
  assert.equal(second.result.value, 42);
  assert.equal(calls.length, 2); // Served from KV cache
});

test("auditMint & auditWallet & batchAuditMints full integration with mocked RPC", async () => {
  const kv = createMockKv();
  const mockFetch = async (_url, init) => {
    const req = JSON.parse(init.body);
    if (req.method === "getAccountInfo" && req.params[0] === PYUSD_MINT) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            context: { slot: 500000 },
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
                    mintAuthority: WALLET,
                    freezeAuthority: WALLET,
                    supply: "1000000000",
                    extensions: [
                      { extension: "permanentDelegate", state: { delegate: WALLET } },
                      { extension: "transferHook", state: { authority: WALLET, programId: null } },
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
    if (req.method === "getTokenLargestAccounts") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            value: [
              { address: "Acc1", amount: "600000000", uiAmountString: "600" },
              { address: "Acc2", amount: "250000000", uiAmountString: "250" },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (req.method === "getSignaturesForAddress") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: [
            { signature: "5".repeat(88), slot: 499999, blockTime: 1796170000, err: null, confirmationStatus: "finalized" },
          ],
        }),
        { status: 200 }
      );
    }
    if (req.method === "getBalance") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 500001 }, value: 56025790 } }),
        { status: 200 }
      );
    }
    if (req.method === "getAccountInfo" && req.params[0] === WALLET) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: { executable: false, owner: DEFAULTS.systemProgram, lamports: 56025790, space: 0 } },
        }),
        { status: 200 }
      );
    }
    if (req.method === "getTokenAccountsByOwner") {
      const programId = req.params[1].programId;
      if (programId === DEFAULTS.splTokenProgram) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              value: [
                {
                  pubkey: DEFAULTS.usdtAta,
                  account: {
                    data: {
                      parsed: {
                        info: {
                          mint: DEFAULTS.usdtMint,
                          state: "initialized",
                          tokenAmount: { amount: "1985630", decimals: 6, uiAmount: 1.98563, uiAmountString: "1.98563" },
                        },
                      },
                    },
                  },
                },
                {
                  pubkey: "ZeroAcc",
                  account: {
                    data: {
                      parsed: {
                        info: {
                          mint: USDC_MINT,
                          state: "frozen",
                          tokenAmount: { amount: "0", decimals: 6, uiAmount: 0, uiAmountString: "0" },
                        },
                      },
                    },
                  },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            value: [
              {
                pubkey: "T22Acc",
                account: {
                  data: {
                    parsed: {
                      info: {
                        mint: PYUSD_MINT,
                        state: "initialized",
                        delegate: WALLET,
                        tokenAmount: { amount: "500000", decimals: 6, uiAmount: 0.5, uiAmountString: "0.5" },
                      },
                    },
                  },
                },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: null } }), { status: 200 });
  };

  const mintReport = await auditMint(PYUSD_MINT, { env: { FORENSICS_RPC_CACHE_KV: kv }, fetchImpl: mockFetch });
  assert.equal(mintReport.mode, "deep_audit");
  assert.equal(mintReport.isToken2022, true);
  assert.equal(mintReport.holderConcentration.top1Pct, 60);
  assert.equal(mintReport.holderConcentration.top10Pct, 85);
  assert.equal(mintReport.recentActivity.count, 1);
  assert.equal(mintReport.riskLevel, "critical");

  const walletReport = await auditWallet(WALLET, { env: { FORENSICS_RPC_CACHE_KV: kv }, fetchImpl: mockFetch });
  assert.equal(walletReport.solBalance.lamports, 56025790);
  assert.equal(walletReport.tokenSummary.splTokenAccounts, 2);
  assert.equal(walletReport.tokenSummary.token2022Accounts, 1);
  assert.equal(walletReport.tokenSummary.frozenAccounts, 1);
  assert.equal(walletReport.tokenSummary.delegatedAccounts, 1);
  const flagCodes = new Set(walletReport.flags.map((f) => f.code));
  assert.ok(flagCodes.has("TOKEN_2022_EXPOSURE"));
  assert.ok(flagCodes.has("FROZEN_TOKEN_ACCOUNTS"));
  assert.ok(flagCodes.has("ACTIVE_TOKEN_DELEGATES"));

  const batchReport = await batchAuditMints([PYUSD_MINT, USDC_MINT], {
    env: { FORENSICS_RPC_CACHE_KV: kv },
    fetchImpl: mockFetch,
  });
  assert.equal(batchReport.requestedCount, 2);
  assert.equal(batchReport.succeededCount, 1);
  assert.equal(batchReport.failedCount, 1);

  await assert.rejects(
    () => auditMint("invalid-address", { env: { FORENSICS_RPC_CACHE_KV: kv }, fetchImpl: mockFetch }),
    (err) => err instanceof ForensicsError && err.status === 400
  );
});
