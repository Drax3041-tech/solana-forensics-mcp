import { getConfig } from "./config.js";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map();
for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
  BASE58_MAP.set(BASE58_ALPHABET[i], BigInt(i));
}

export function decodeBase58(input) {
  if (typeof input !== "string" || input.length === 0) {
    return null;
  }
  let leadingZeros = 0;
  while (leadingZeros < input.length && input[leadingZeros] === "1") {
    leadingZeros += 1;
  }

  let value = 0n;
  for (let i = 0; i < input.length; i += 1) {
    const digit = BASE58_MAP.get(input[i]);
    if (digit === undefined) {
      return null;
    }
    value = value * 58n + digit;
  }

  const bytes = [];
  while (value > 0n) {
    bytes.push(Number(value & 0xffn));
    value >>= 8n;
  }
  bytes.reverse();

  const result = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    result[leadingZeros + i] = bytes[i];
  }
  return result;
}

export function isValidSolanaAddress(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) {
    return false;
  }
  const decoded = decodeBase58(value);
  return decoded !== null && decoded.length === 32;
}

export function isValidSolanaSignature(value) {
  if (typeof value !== "string" || value.length < 64 || value.length > 90) {
    return false;
  }
  const decoded = decodeBase58(value);
  return decoded !== null && decoded.length === 64;
}

export class ForensicsError extends Error {
  constructor(message, status = 400, code = "FORENSICS_ERROR", details = null) {
    super(message);
    this.name = "ForensicsError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function hashCacheKey(raw) {
  const bytes = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function solanaRpcCall(method, params, options = {}) {
  const {
    env = {},
    fetchImpl = fetch,
    cacheTtlSeconds = 0,
    cacheKeyPrefix = "rpc",
    bypassCache = false,
    timeoutMs = 8500,
    tryNextOnNull = false,
    signal,
  } = options;

  const config = getConfig(env);
  const kv = env.FORENSICS_RPC_CACHE_KV;

  let cacheKey = null;
  if (!bypassCache && cacheTtlSeconds > 0 && kv && typeof kv.get === "function") {
    const digest = await hashCacheKey(`${method}:${JSON.stringify(params)}`);
    cacheKey = `${cacheKeyPrefix}:${method}:${digest}`;
    try {
      const cachedRaw = await kv.get(cacheKey);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw);
        const ageSec = (Date.now() - (parsed.cachedAt || 0)) / 1000;
        if (ageSec <= cacheTtlSeconds) {
          return {
            result: parsed.result,
            rpcUrl: parsed.rpcUrl || "cache",
            cached: true,
          };
        }
      }
    } catch {
      // Ignore malformed cache entry and proceed to live RPC
    }
  }

  const errors = [];
  let nullResult;
  const maxPasses = 2;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (pass > 0) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    for (const rpcUrl of config.solanaRpcUrls) {
    signal?.throwIfAborted();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetchImpl(rpcUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": `${config.serviceName}/${config.serviceVersion}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params,
          }),
          signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        errors.push(`${rpcUrl}: HTTP ${response.status}`);
        continue;
      }

      const payload = await response.json();
      if (payload.error) {
        const errCode = payload.error.code;
        const errMsg = payload.error.message || "RPC error";
        // Retry next endpoint on rate limits or transient upstream errors
        const isTransient =
          errCode === 429 ||
          errCode === -32005 ||
          errCode === -32016 ||
          /too many requests|rate limit|timeout|temporarily unavailable|node is behind/i.test(errMsg);
        errors.push(`${rpcUrl}: RPC ${errCode} ${errMsg}`);
        if (isTransient) {
          continue;
        }
        throw new ForensicsError(
          `Solana RPC ${method} returned error: ${errMsg}`,
          502,
          "SOLANA_RPC_ERROR",
          { rpcUrl, rpcError: payload.error }
        );
      }

      // Older transactions may be absent from one RPC's retained history.
      if (tryNextOnNull && payload.result === null) {
        nullResult ??= { result: null, rpcUrl, cached: false };
        continue;
      }

      if (cacheKey && kv && typeof kv.put === "function" && payload.result !== undefined) {
        try {
          // Cloudflare KV enforces minimum expirationTtl of 60 seconds
          const kvTtl = Math.max(60, Math.ceil(cacheTtlSeconds));
          await kv.put(
            cacheKey,
            JSON.stringify({
              cachedAt: Date.now(),
              rpcUrl,
              result: payload.result,
            }),
            { expirationTtl: kvTtl }
          );
        } catch {
          // Non-fatal cache write failure
        }
      }

      return {
        result: payload.result,
        rpcUrl,
        cached: false,
      };
    } catch (err) {
      if (err instanceof ForensicsError) {
        throw err;
      }
      errors.push(`${rpcUrl}: ${err?.message || String(err)}`);
    }
    }
    if (nullResult) return nullResult;
  }

  throw new ForensicsError(
    `All Solana RPC endpoints failed for ${method}`,
    503,
    "SOLANA_RPC_UNAVAILABLE",
    { attempts: errors }
  );
}

function roundPct(value) {
  return Math.round(value * 100) / 100;
}

export function formatAtomicAmount(atomicStr, decimals) {
  try {
    const raw = BigInt(atomicStr || "0");
    if (decimals <= 0) return raw.toString();
    const factor = 10n ** BigInt(decimals);
    const whole = raw / factor;
    const frac = raw % factor;
    if (frac === 0n) return whole.toString();
    const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
    return `${whole.toString()}.${fracStr}`;
  } catch {
    return String(atomicStr ?? "0");
  }
}

export function parseToken2022Extensions(extensions = []) {
  const list = Array.isArray(extensions) ? extensions : [];
  const findings = [];
  let scoreDelta = 0;
  const detected = [];
  let metadata = null;
  let metadataPointer = null;
  let transferFeeSummary = null;
  let permanentDelegate = null;
  let transferHook = null;
  let defaultAccountState = null;
  let mintCloseAuthority = null;
  let confidentialTransferMint = null;
  let nonTransferable = false;
  let pausable = null;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const extName = item.extension;
    const state = item.state && typeof item.state === "object" ? item.state : {};
    detected.push(extName);

    switch (extName) {
      case "permanentDelegate": {
        permanentDelegate = state.delegate || null;
        if (permanentDelegate) {
          scoreDelta += 35;
          findings.push({
            code: "TOKEN2022_PERMANENT_DELEGATE",
            severity: "critical",
            title: "Permanent Delegate authority is active",
            evidence: {
              extension: "permanentDelegate",
              delegate: permanentDelegate,
              impact: "Delegate can burn or transfer tokens out of any holder wallet without holder approval.",
            },
          });
        }
        break;
      }

      case "transferHook": {
        transferHook = {
          authority: state.authority || null,
          programId: state.programId || null,
        };
        if (transferHook.programId) {
          scoreDelta += 28;
          findings.push({
            code: "TOKEN2022_TRANSFER_HOOK_ACTIVE",
            severity: "high",
            title: "Active external Transfer Hook program executes on every transfer",
            evidence: {
              extension: "transferHook",
              programId: transferHook.programId,
              authority: transferHook.authority,
              impact: "External program runs on every transfer and can block sells, blacklist wallets, or enforce custom logic.",
            },
          });
        } else if (transferHook.authority) {
          scoreDelta += 12;
          findings.push({
            code: "TOKEN2022_TRANSFER_HOOK_MUTABLE",
            severity: "medium",
            title: "Transfer Hook authority is retained (hook program can be attached later)",
            evidence: {
              extension: "transferHook",
              programId: null,
              authority: transferHook.authority,
              impact: "No hook program is currently active, but the authority can set an arbitrary hook program at any time.",
            },
          });
        }
        break;
      }

      case "transferFeeConfig": {
        const newer = state.newerTransferFee || {};
        const older = state.olderTransferFee || {};
        const newerBps = Number(newer.transferFeeBasisPoints || 0);
        const olderBps = Number(older.transferFeeBasisPoints || 0);
        const activeBps = Math.max(newerBps, olderBps);
        const maxFee = String(newer.maximumFee ?? older.maximumFee ?? 0);
        transferFeeSummary = {
          activeBasisPoints: activeBps,
          activePercent: roundPct(activeBps / 100),
          newerTransferFee: newer,
          olderTransferFee: older,
          maximumFeeAtomic: maxFee,
          transferFeeConfigAuthority: state.transferFeeConfigAuthority || null,
          withdrawWithheldAuthority: state.withdrawWithheldAuthority || null,
          withheldAmount: String(state.withheldAmount ?? 0),
        };

        if (activeBps >= 500) {
          scoreDelta += 25;
          findings.push({
            code: "TOKEN2022_HIGH_TRANSFER_FEE",
            severity: "high",
            title: `High Token-2022 transfer tax active (${roundPct(activeBps / 100)}%)`,
            evidence: {
              extension: "transferFeeConfig",
              basisPoints: activeBps,
              percent: roundPct(activeBps / 100),
              maximumFeeAtomic: maxFee,
              transferFeeConfigAuthority: transferFeeSummary.transferFeeConfigAuthority,
            },
          });
        } else if (activeBps > 0) {
          scoreDelta += 12;
          findings.push({
            code: "TOKEN2022_TRANSFER_FEE_ACTIVE",
            severity: "medium",
            title: `Token-2022 transfer fee active (${roundPct(activeBps / 100)}%)`,
            evidence: {
              extension: "transferFeeConfig",
              basisPoints: activeBps,
              percent: roundPct(activeBps / 100),
              maximumFeeAtomic: maxFee,
              transferFeeConfigAuthority: transferFeeSummary.transferFeeConfigAuthority,
            },
          });
        } else if (transferFeeSummary.transferFeeConfigAuthority) {
          scoreDelta += 10;
          findings.push({
            code: "TOKEN2022_TRANSFER_FEE_MUTABLE",
            severity: "medium",
            title: "Transfer Fee Config authority is retained (0% fee now, mutable later)",
            evidence: {
              extension: "transferFeeConfig",
              basisPoints: 0,
              transferFeeConfigAuthority: transferFeeSummary.transferFeeConfigAuthority,
              withdrawWithheldAuthority: transferFeeSummary.withdrawWithheldAuthority,
              impact: "Current transfer fee is 0 bps, but the fee config authority can enable a transfer tax in a future epoch.",
            },
          });
        }
        break;
      }

      case "defaultAccountState": {
        const accountState = String(state.accountState || state.state || "initialized").toLowerCase();
        defaultAccountState = accountState;
        if (accountState === "frozen") {
          scoreDelta += 30;
          findings.push({
            code: "TOKEN2022_DEFAULT_ACCOUNT_FROZEN",
            severity: "critical",
            title: "Default Account State is FROZEN (honeypot risk)",
            evidence: {
              extension: "defaultAccountState",
              accountState,
              impact: "Every newly created holder token account starts frozen until thawed by freeze authority.",
            },
          });
        }
        break;
      }

      case "mintCloseAuthority": {
        mintCloseAuthority = state.closeAuthority || null;
        if (mintCloseAuthority) {
          scoreDelta += 8;
          findings.push({
            code: "TOKEN2022_MINT_CLOSE_AUTHORITY",
            severity: "medium",
            title: "Mint Close Authority is enabled",
            evidence: {
              extension: "mintCloseAuthority",
              closeAuthority: mintCloseAuthority,
            },
          });
        }
        break;
      }

      case "confidentialTransferMint": {
        confidentialTransferMint = {
          authority: state.authority || null,
          autoApproveNewAccounts: Boolean(state.autoApproveNewAccounts),
          auditorElgamalPubkey: state.auditorElgamalPubkey || null,
        };
        scoreDelta += 4;
        findings.push({
          code: "TOKEN2022_CONFIDENTIAL_TRANSFER",
          severity: "low",
          title: "Confidential Transfer Mint extension enabled",
          evidence: {
            extension: "confidentialTransferMint",
            ...confidentialTransferMint,
          },
        });
        break;
      }

      case "nonTransferable": {
        nonTransferable = true;
        scoreDelta += 20;
        findings.push({
          code: "TOKEN2022_NON_TRANSFERABLE",
          severity: "high",
          title: "Token is Non-Transferable (soulbound)",
          evidence: {
            extension: "nonTransferable",
            impact: "Holders cannot transfer or sell this token on secondary markets.",
          },
        });
        break;
      }

      case "pausable": {
        pausable = {
          authority: state.authority || null,
          paused: Boolean(state.paused),
        };
        scoreDelta += pausable.paused ? 28 : 18;
        findings.push({
          code: pausable.paused ? "TOKEN2022_PAUSED" : "TOKEN2022_PAUSABLE",
          severity: "high",
          title: pausable.paused
            ? "Token transfers are currently PAUSED"
            : "Token has Pausable extension (transfers can be halted)",
          evidence: {
            extension: "pausable",
            ...pausable,
          },
        });
        break;
      }

      case "metadataPointer": {
        metadataPointer = {
          authority: state.authority || null,
          metadataAddress: state.metadataAddress || null,
        };
        break;
      }

      case "tokenMetadata": {
        metadata = {
          name: state.name ?? null,
          symbol: state.symbol ?? null,
          uri: state.uri ?? null,
          updateAuthority: state.updateAuthority ?? null,
          additionalMetadata: Array.isArray(state.additionalMetadata) ? state.additionalMetadata : [],
        };
        if (metadata.updateAuthority) {
          scoreDelta += 3;
          findings.push({
            code: "TOKEN2022_MUTABLE_METADATA",
            severity: "low",
            title: "On-chain Token-2022 metadata update authority is retained",
            evidence: {
              extension: "tokenMetadata",
              updateAuthority: metadata.updateAuthority,
              name: metadata.name,
              symbol: metadata.symbol,
            },
          });
        }
        break;
      }

      default:
        break;
    }
  }

  return {
    count: list.length,
    detected,
    permanentDelegate,
    transferHook,
    transferFeeConfig: transferFeeSummary,
    defaultAccountState,
    mintCloseAuthority,
    confidentialTransferMint,
    nonTransferable,
    pausable,
    metadataPointer,
    tokenMetadata: metadata,
    scoreDelta,
    findings,
  };
}

export function computeHolderConcentration(largestAccounts = [], supplyAtomicStr = "0", decimals = 0) {
  const list = Array.isArray(largestAccounts) ? largestAccounts : [];
  let supply = 0n;
  try {
    supply = BigInt(supplyAtomicStr || "0");
  } catch {
    supply = 0n;
  }

  const parsedHolders = list
    .map((entry) => {
      let amount = 0n;
      try {
        amount = BigInt(entry.amount || "0");
      } catch {
        amount = 0n;
      }
      const sharePct =
        supply > 0n
          ? Number((amount * 1000000n) / supply) / 10000
          : 0;
      return {
        address: entry.address,
        amountAtomic: amount.toString(),
        uiAmountString: entry.uiAmountString ?? formatAtomicAmount(amount.toString(), decimals),
        sharePct: roundPct(sharePct),
        _amountBigInt: amount,
      };
    })
    .sort((a, b) => (b._amountBigInt > a._amountBigInt ? 1 : b._amountBigInt < a._amountBigInt ? -1 : 0));

  const sumTop = (n) => {
    if (supply <= 0n) return 0;
    let total = 0n;
    for (let i = 0; i < Math.min(n, parsedHolders.length); i += 1) {
      total += parsedHolders[i]._amountBigInt;
    }
    return roundPct(Number((total * 1000000n) / supply) / 10000);
  };

  const top1Pct = sumTop(1);
  const top5Pct = sumTop(5);
  const top10Pct = sumTop(10);
  const top20Pct = sumTop(20);

  const findings = [];
  let scoreDelta = 0;

  if (supply > 0n && parsedHolders.length > 0) {
    if (top1Pct >= 50) {
      scoreDelta += 20;
      findings.push({
        code: "CONCENTRATION_TOP1_EXTREME",
        severity: "high",
        title: `Extreme single-account concentration (${top1Pct}% of supply)`,
        evidence: {
          topAccount: parsedHolders[0].address,
          top1Pct,
        },
      });
    } else if (top1Pct >= 20) {
      scoreDelta += 10;
      findings.push({
        code: "CONCENTRATION_TOP1_ELEVATED",
        severity: "medium",
        title: `Elevated single-account concentration (${top1Pct}% of supply)`,
        evidence: {
          topAccount: parsedHolders[0].address,
          top1Pct,
        },
      });
    }

    if (top10Pct >= 80) {
      scoreDelta += 15;
      findings.push({
        code: "CONCENTRATION_TOP10_EXTREME",
        severity: "high",
        title: `Top-10 token accounts control ${top10Pct}% of total supply`,
        evidence: {
          top5Pct,
          top10Pct,
          top20Pct,
        },
      });
    } else if (top10Pct >= 50) {
      scoreDelta += 8;
      findings.push({
        code: "CONCENTRATION_TOP10_ELEVATED",
        severity: "medium",
        title: `Top-10 token accounts control ${top10Pct}% of total supply`,
        evidence: {
          top5Pct,
          top10Pct,
          top20Pct,
        },
      });
    }
  }

  return {
    sampledAccounts: parsedHolders.length,
    top1Pct,
    top5Pct,
    top10Pct,
    top20Pct,
    topHolders: parsedHolders.slice(0, 20).map(({ _amountBigInt, ...rest }) => rest),
    scoreDelta,
    findings,
  };
}

export function scoreMintRisk({ mintInfo, extensionsAudit, concentration = null }) {
  const findings = [];
  let rawScore = 0;

  if (!mintInfo.isInitialized) {
    rawScore += 40;
    findings.push({
      code: "MINT_UNINITIALIZED",
      severity: "critical",
      title: "Mint account is not initialized",
      evidence: { isInitialized: false },
    });
  }

  if (mintInfo.mintAuthority) {
    rawScore += 20;
    findings.push({
      code: "MINT_AUTHORITY_ACTIVE",
      severity: "high",
      title: "Mint Authority is active (unlimited supply inflation possible)",
      evidence: {
        mintAuthority: mintInfo.mintAuthority,
      },
    });
  }

  if (mintInfo.freezeAuthority) {
    rawScore += 20;
    findings.push({
      code: "FREEZE_AUTHORITY_ACTIVE",
      severity: "high",
      title: "Freeze Authority is active (holder accounts can be frozen / honeypot risk)",
      evidence: {
        freezeAuthority: mintInfo.freezeAuthority,
      },
    });
  }

  if (String(mintInfo.supply) === "0") {
    rawScore += 5;
    findings.push({
      code: "ZERO_SUPPLY",
      severity: "low",
      title: "Mint currently has zero circulating supply",
      evidence: { supply: "0" },
    });
  }

  if (extensionsAudit) {
    rawScore += extensionsAudit.scoreDelta || 0;
    findings.push(...(extensionsAudit.findings || []));
  }

  if (concentration) {
    rawScore += concentration.scoreDelta || 0;
    findings.push(...(concentration.findings || []));
  }

  const riskScore = Math.max(0, Math.min(100, Math.round(rawScore)));
  let riskLevel = "low";
  if (riskScore >= 75) riskLevel = "critical";
  else if (riskScore >= 50) riskLevel = "high";
  else if (riskScore >= 25) riskLevel = "medium";

  const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  findings.sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9));

  return {
    riskScore,
    riskLevel,
    findings,
  };
}

export function parseMintAccountValue(mintAddress, accountValue, config) {
  if (!accountValue) {
    throw new ForensicsError(
      `Account not found on Solana mainnet: ${mintAddress}`,
      404,
      "ACCOUNT_NOT_FOUND",
      { mint: mintAddress }
    );
  }

  const owner = accountValue.owner;
  const isSpl = owner === config.splTokenProgram;
  const isToken2022 = owner === config.token2022Program;
  if (!isSpl && !isToken2022) {
    throw new ForensicsError(
      `Address ${mintAddress} is not an SPL Token or Token-2022 mint (owner: ${owner})`,
      422,
      "NOT_A_TOKEN_MINT",
      { mint: mintAddress, owner }
    );
  }

  const parsed = accountValue?.data?.parsed;
  if (!parsed || parsed.type !== "mint" || !parsed.info) {
    throw new ForensicsError(
      `Address ${mintAddress} is owned by ${owner} but is not a mint account (type: ${parsed?.type ?? "unknown"})`,
      422,
      "NOT_A_TOKEN_MINT",
      { mint: mintAddress, owner, accountType: parsed?.type ?? null }
    );
  }

  const info = parsed.info;
  const decimals = Number(info.decimals ?? 0);
  const supplyAtomic = String(info.supply ?? "0");
  const program = isToken2022 ? "spl-token-2022" : "spl-token";
  const extensionsAudit = parseToken2022Extensions(info.extensions || []);

  return {
    mint: mintAddress,
    program,
    programId: owner,
    isToken2022,
    decimals,
    supplyAtomic,
    supplyUi: formatAtomicAmount(supplyAtomic, decimals),
    isInitialized: Boolean(info.isInitialized),
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    accountLamports: accountValue.lamports ?? null,
    accountSpace: accountValue.space ?? accountValue?.data?.space ?? null,
    extensionsAudit,
  };
}

export async function previewMint(mintAddress, options = {}) {
  const { env = {}, fetchImpl = fetch } = options;
  const config = getConfig(env);

  if (!isValidSolanaAddress(mintAddress)) {
    throw new ForensicsError(
      `Invalid Solana base58 mint address: ${mintAddress}`,
      400,
      "INVALID_ADDRESS"
    );
  }

  const accountResp = await solanaRpcCall(
    "getAccountInfo",
    [mintAddress, { encoding: "jsonParsed", commitment: "confirmed" }],
    { env, fetchImpl, cacheTtlSeconds: config.rpcCacheTtlSeconds }
  );

  const parsedMint = parseMintAccountValue(mintAddress, accountResp.result?.value, config);
  const risk = scoreMintRisk({
    mintInfo: {
      isInitialized: parsedMint.isInitialized,
      mintAuthority: parsedMint.mintAuthority,
      freezeAuthority: parsedMint.freezeAuthority,
      supply: parsedMint.supplyAtomic,
    },
    extensionsAudit: parsedMint.extensionsAudit,
    concentration: null,
  });

  return {
    mode: "preview",
    network: config.solanaNetworkCaip2,
    checkedAt: new Date().toISOString(),
    mint: parsedMint.mint,
    program: parsedMint.program,
    programId: parsedMint.programId,
    isToken2022: parsedMint.isToken2022,
    decimals: parsedMint.decimals,
    supply: {
      atomic: parsedMint.supplyAtomic,
      ui: parsedMint.supplyUi,
    },
    isInitialized: parsedMint.isInitialized,
    authorities: {
      mintAuthority: parsedMint.mintAuthority,
      mintAuthorityRevoked: parsedMint.mintAuthority === null,
      freezeAuthority: parsedMint.freezeAuthority,
      freezeAuthorityRevoked: parsedMint.freezeAuthority === null,
    },
    token2022Extensions: {
      count: parsedMint.extensionsAudit.count,
      detected: parsedMint.extensionsAudit.detected,
      permanentDelegate: parsedMint.extensionsAudit.permanentDelegate,
      transferHook: parsedMint.extensionsAudit.transferHook,
      transferFeeConfig: parsedMint.extensionsAudit.transferFeeConfig,
      defaultAccountState: parsedMint.extensionsAudit.defaultAccountState,
      mintCloseAuthority: parsedMint.extensionsAudit.mintCloseAuthority,
      confidentialTransferMint: parsedMint.extensionsAudit.confidentialTransferMint,
      nonTransferable: parsedMint.extensionsAudit.nonTransferable,
      pausable: parsedMint.extensionsAudit.pausable,
      metadataPointer: parsedMint.extensionsAudit.metadataPointer,
    },
    metadata: parsedMint.extensionsAudit.tokenMetadata,
    riskScore: risk.riskScore,
    riskLevel: risk.riskLevel,
    findings: risk.findings,
    rpcSource: {
      cached: accountResp.cached,
      slot: accountResp.result?.context?.slot ?? null,
    },
    upgradeHint: {
      deepAuditEndpoint: `/v1/audit/mint/${parsedMint.mint}`,
      adds: ["top-20 holder concentration (top1/top5/top10/top20 %)", "recent mint transaction signatures", "concentration-adjusted risk score"],
      priceUsd: 0.02,
    },
  };
}

export async function auditMint(mintAddress, options = {}) {
  const { env = {}, fetchImpl = fetch, signal } = options;
  const config = getConfig(env);

  if (!isValidSolanaAddress(mintAddress)) {
    throw new ForensicsError(
      `Invalid Solana base58 mint address: ${mintAddress}`,
      400,
      "INVALID_ADDRESS"
    );
  }

  const accountResp = await solanaRpcCall(
    "getAccountInfo",
    [mintAddress, { encoding: "jsonParsed", commitment: "confirmed" }],
    { env, fetchImpl, signal, cacheTtlSeconds: config.rpcCacheTtlSeconds }
  );

  const parsedMint = parseMintAccountValue(mintAddress, accountResp.result?.value, config);
  const warnings = [];

  const [largestRes, sigsRes] = await Promise.allSettled([
    solanaRpcCall(
      "getTokenLargestAccounts",
      [mintAddress, { commitment: "confirmed" }],
      { env, fetchImpl, signal, cacheTtlSeconds: 30 }
    ),
    solanaRpcCall(
      "getSignaturesForAddress",
      [mintAddress, { limit: 5, commitment: "confirmed" }],
      { env, fetchImpl, signal, cacheTtlSeconds: 30 }
    ),
  ]);

  let concentration = null;
  if (largestRes.status === "fulfilled") {
    concentration = computeHolderConcentration(
      largestRes.value.result?.value || [],
      parsedMint.supplyAtomic,
      parsedMint.decimals
    );
  } else {
    warnings.push(`getTokenLargestAccounts unavailable: ${largestRes.reason?.message || String(largestRes.reason)}`);
  }

  let recentActivity = [];
  if (sigsRes.status === "fulfilled") {
    const rawSigs = Array.isArray(sigsRes.value.result) ? sigsRes.value.result : [];
    recentActivity = rawSigs.map((s) => ({
      signature: s.signature,
      slot: s.slot ?? null,
      blockTime: s.blockTime ?? null,
      blockTimeIso: s.blockTime ? new Date(s.blockTime * 1000).toISOString() : null,
      status: s.err ? "failed" : "confirmed",
      confirmationStatus: s.confirmationStatus ?? null,
      memo: s.memo ?? null,
    }));
  } else {
    warnings.push(`getSignaturesForAddress unavailable: ${sigsRes.reason?.message || String(sigsRes.reason)}`);
  }

  const risk = scoreMintRisk({
    mintInfo: {
      isInitialized: parsedMint.isInitialized,
      mintAuthority: parsedMint.mintAuthority,
      freezeAuthority: parsedMint.freezeAuthority,
      supply: parsedMint.supplyAtomic,
    },
    extensionsAudit: parsedMint.extensionsAudit,
    concentration,
  });

  return {
    mode: "deep_audit",
    network: config.solanaNetworkCaip2,
    checkedAt: new Date().toISOString(),
    mint: parsedMint.mint,
    program: parsedMint.program,
    programId: parsedMint.programId,
    isToken2022: parsedMint.isToken2022,
    decimals: parsedMint.decimals,
    supply: {
      atomic: parsedMint.supplyAtomic,
      ui: parsedMint.supplyUi,
    },
    isInitialized: parsedMint.isInitialized,
    authorities: {
      mintAuthority: parsedMint.mintAuthority,
      mintAuthorityRevoked: parsedMint.mintAuthority === null,
      freezeAuthority: parsedMint.freezeAuthority,
      freezeAuthorityRevoked: parsedMint.freezeAuthority === null,
    },
    token2022Extensions: {
      count: parsedMint.extensionsAudit.count,
      detected: parsedMint.extensionsAudit.detected,
      permanentDelegate: parsedMint.extensionsAudit.permanentDelegate,
      transferHook: parsedMint.extensionsAudit.transferHook,
      transferFeeConfig: parsedMint.extensionsAudit.transferFeeConfig,
      defaultAccountState: parsedMint.extensionsAudit.defaultAccountState,
      mintCloseAuthority: parsedMint.extensionsAudit.mintCloseAuthority,
      confidentialTransferMint: parsedMint.extensionsAudit.confidentialTransferMint,
      nonTransferable: parsedMint.extensionsAudit.nonTransferable,
      pausable: parsedMint.extensionsAudit.pausable,
      metadataPointer: parsedMint.extensionsAudit.metadataPointer,
    },
    metadata: parsedMint.extensionsAudit.tokenMetadata,
    holderConcentration: concentration
      ? {
          sampledAccounts: concentration.sampledAccounts,
          top1Pct: concentration.top1Pct,
          top5Pct: concentration.top5Pct,
          top10Pct: concentration.top10Pct,
          top20Pct: concentration.top20Pct,
          topHolders: concentration.topHolders,
        }
      : null,
    recentActivity: {
      count: recentActivity.length,
      signatures: recentActivity,
    },
    riskScore: risk.riskScore,
    riskLevel: risk.riskLevel,
    findings: risk.findings,
    warnings,
    rpcSource: {
      accountCached: accountResp.cached,
      slot: accountResp.result?.context?.slot ?? null,
    },
  };
}

export async function auditWallet(walletAddress, options = {}) {
  const { env = {}, fetchImpl = fetch } = options;
  const config = getConfig(env);

  if (!isValidSolanaAddress(walletAddress)) {
    throw new ForensicsError(
      `Invalid Solana base58 wallet address: ${walletAddress}`,
      400,
      "INVALID_ADDRESS"
    );
  }

  const [balResp, infoResp, splResp, t22Resp] = await Promise.all([
    solanaRpcCall("getBalance", [walletAddress, { commitment: "confirmed" }], {
      env,
      fetchImpl,
      cacheTtlSeconds: 30,
    }),
    solanaRpcCall(
      "getAccountInfo",
      [walletAddress, { encoding: "jsonParsed", commitment: "confirmed" }],
      { env, fetchImpl, cacheTtlSeconds: 30 }
    ),
    solanaRpcCall(
      "getTokenAccountsByOwner",
      [walletAddress, { programId: config.splTokenProgram }, { encoding: "jsonParsed", commitment: "confirmed" }],
      { env, fetchImpl, cacheTtlSeconds: 30 }
    ),
    solanaRpcCall(
      "getTokenAccountsByOwner",
      [walletAddress, { programId: config.token2022Program }, { encoding: "jsonParsed", commitment: "confirmed" }],
      { env, fetchImpl, cacheTtlSeconds: 30 }
    ),
  ]);

  const lamports = Number(balResp.result?.value ?? 0);
  const sol = Number((lamports / 1e9).toFixed(9));
  const accountVal = infoResp.result?.value || null;
  const executable = Boolean(accountVal?.executable);
  const owner = accountVal?.owner || null;

  const normalizeTokenAccounts = (entries, programLabel) => {
    if (!Array.isArray(entries)) return [];
    return entries.map((entry) => {
      const info = entry?.account?.data?.parsed?.info || {};
      const tokenAmount = info.tokenAmount || {};
      const atomic = String(tokenAmount.amount ?? "0");
      const decimals = Number(tokenAmount.decimals ?? 0);
      const uiAmount = Number(tokenAmount.uiAmount ?? 0);
      const uiAmountString = tokenAmount.uiAmountString ?? formatAtomicAmount(atomic, decimals);
      return {
        tokenAccount: entry.pubkey,
        mint: info.mint || null,
        program: programLabel,
        amountAtomic: atomic,
        decimals,
        uiAmount,
        uiAmountString,
        state: info.state || "initialized",
        delegate: info.delegate || null,
        delegatedAmountAtomic: info.delegatedAmount?.amount || null,
        isNative: Boolean(info.isNative),
      };
    });
  };

  const splAccounts = normalizeTokenAccounts(splResp.result?.value, "spl-token");
  const token2022Accounts = normalizeTokenAccounts(t22Resp.result?.value, "spl-token-2022");
  const allAccounts = [...splAccounts, ...token2022Accounts];

  let zeroBalanceCount = 0;
  let dustCount = 0;
  let frozenCount = 0;
  let delegatedCount = 0;

  for (const acc of allAccounts) {
    const isZero = acc.amountAtomic === "0";
    if (isZero) {
      zeroBalanceCount += 1;
    } else if (acc.uiAmount > 0 && acc.uiAmount < 0.001) {
      dustCount += 1;
    }
    if (String(acc.state).toLowerCase() === "frozen") {
      frozenCount += 1;
    }
    if (acc.delegate) {
      delegatedCount += 1;
    }
  }

  const nonZeroSpl = splAccounts.filter((a) => a.amountAtomic !== "0");
  const nonZeroT22 = token2022Accounts.filter((a) => a.amountAtomic !== "0");

  const topHoldings = [...nonZeroSpl, ...nonZeroT22]
    .sort((a, b) => b.uiAmount - a.uiAmount)
    .slice(0, 25);

  const flags = [];
  if (executable) {
    flags.push({
      code: "EXECUTABLE_PROGRAM_ACCOUNT",
      severity: "info",
      title: "Address is an executable on-chain program",
      evidence: { owner, executable: true },
    });
  }
  if (!accountVal && lamports === 0 && allAccounts.length === 0) {
    flags.push({
      code: "UNFUNDED_EMPTY_WALLET",
      severity: "low",
      title: "Wallet has zero SOL and no token accounts on mainnet",
      evidence: { lamports: 0, tokenAccounts: 0 },
    });
  }
  if (token2022Accounts.length > 0) {
    flags.push({
      code: "TOKEN_2022_EXPOSURE",
      severity: nonZeroT22.length > 0 ? "medium" : "low",
      title: `Wallet holds ${token2022Accounts.length} Token-2022 account(s) (${nonZeroT22.length} non-zero)`,
      evidence: {
        totalToken2022Accounts: token2022Accounts.length,
        nonZeroToken2022Accounts: nonZeroT22.length,
        mints: nonZeroT22.slice(0, 10).map((a) => a.mint),
      },
    });
  }
  if (frozenCount > 0) {
    flags.push({
      code: "FROZEN_TOKEN_ACCOUNTS",
      severity: "high",
      title: `Wallet has ${frozenCount} frozen token account(s)`,
      evidence: { frozenCount },
    });
  }
  if (delegatedCount > 0) {
    flags.push({
      code: "ACTIVE_TOKEN_DELEGATES",
      severity: "medium",
      title: `Wallet has ${delegatedCount} token account(s) with an active SPL delegate`,
      evidence: { delegatedCount },
    });
  }
  if (zeroBalanceCount >= 10) {
    flags.push({
      code: "HIGH_ZERO_BALANCE_ACCOUNTS",
      severity: "low",
      title: `${zeroBalanceCount} empty token accounts (reclaimable rent locked)`,
      evidence: { zeroBalanceCount, approxReclaimableSol: Number((zeroBalanceCount * 0.00203928).toFixed(6)) },
    });
  }
  if (dustCount >= 5) {
    flags.push({
      code: "DUST_TOKEN_EXPOSURE",
      severity: "low",
      title: `${dustCount} dust-balance token accounts detected`,
      evidence: { dustCount },
    });
  }

  return {
    mode: "wallet_audit",
    network: config.solanaNetworkCaip2,
    checkedAt: new Date().toISOString(),
    address: walletAddress,
    solBalance: {
      lamports,
      sol,
    },
    account: {
      exists: accountVal !== null,
      executable,
      owner,
      space: accountVal?.space ?? null,
    },
    tokenSummary: {
      totalTokenAccounts: allAccounts.length,
      splTokenAccounts: splAccounts.length,
      splNonZeroAccounts: nonZeroSpl.length,
      token2022Accounts: token2022Accounts.length,
      token2022NonZeroAccounts: nonZeroT22.length,
      zeroBalanceAccounts: zeroBalanceCount,
      dustAccounts: dustCount,
      frozenAccounts: frozenCount,
      delegatedAccounts: delegatedCount,
    },
    topHoldings,
    flags,
    rpcSource: {
      slot: balResp.result?.context?.slot ?? null,
    },
  };
}

export async function batchAuditMints(mints, options = {}) {
  if (!Array.isArray(mints) || mints.length === 0) {
    throw new ForensicsError("Request body must include a non-empty 'mints' array", 400, "INVALID_BATCH_INPUT");
  }
  if (mints.length > 10) {
    throw new ForensicsError("Batch audit supports at most 10 mints per request", 400, "BATCH_LIMIT_EXCEEDED");
  }

  const deduped = [];
  const seen = new Set();
  for (const raw of mints) {
    const mint = typeof raw === "string" ? raw.trim() : "";
    if (!isValidSolanaAddress(mint)) {
      throw new ForensicsError(`Invalid Solana base58 mint address in batch: ${String(raw)}`, 400, "INVALID_ADDRESS");
    }
    if (!seen.has(mint)) {
      seen.add(mint);
      deduped.push(mint);
    }
  }

  const results = [];
  const concurrency = 3;
  for (let i = 0; i < deduped.length; i += concurrency) {
    const chunk = deduped.slice(i, i + concurrency);
    const chunkResults = await Promise.all(
      chunk.map(async (mint) => {
        try {
          const audit = await auditMint(mint, options);
          return { mint, ok: true, audit };
        } catch (err) {
          return {
            mint,
            ok: false,
            error: err?.message || String(err),
            code: err instanceof ForensicsError ? err.code : "AUDIT_FAILED",
          };
        }
      })
    );
    results.push(...chunkResults);
  }

  const succeeded = results.filter((r) => r.ok);
  const highestRisk = succeeded.reduce((max, r) => Math.max(max, r.audit.riskScore), 0);

  return {
    mode: "batch_mint_audit",
    checkedAt: new Date().toISOString(),
    requestedCount: mints.length,
    uniqueCount: deduped.length,
    succeededCount: succeeded.length,
    failedCount: results.length - succeeded.length,
    highestRiskScore: highestRisk,
    results,
  };
}
