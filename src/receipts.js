import { DEFAULTS, getConfig, PRICING, USDC_ATA_RENT_DISCLOSURE } from "./config.js";
import { sha256Hex } from "./payments.js";
import {
  ForensicsError,
  formatAtomicAmount,
  isValidSolanaAddress,
  isValidSolanaSignature,
  solanaRpcCall,
} from "./solana.js";

const MEMO_PROGRAM_V1 = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
const MEMO_PROGRAM_V2 = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

const SUPPORTED_TRANSFER_PROGRAMS = new Set([
  DEFAULTS.systemProgram,
  DEFAULTS.splTokenProgram,
  DEFAULTS.token2022Program,
]);

export const NORMALIZED_RECEIPT_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "SolanaNormalizedPaymentReceipt",
  type: "object",
  required: [
    "schema_version",
    "mode",
    "network",
    "checked_at",
    "status",
    "attestation_grade",
    "commitment",
    "signature",
    "expected",
    "observed",
    "reference_verified",
    "mismatch_reasons",
    "reason",
  ],
  properties: {
    schema_version: { type: "string", const: "1.0" },
    mode: { type: "string", const: "payment_receipt_check" },
    network: { type: "string" },
    checked_at: { type: "string", format: "date-time" },
    status: {
      type: "string",
      enum: [
        "verified",
        "mismatch",
        "failed_on_chain",
        "not_found_or_unfinalized",
        "rpc_unavailable",
      ],
    },
    attestation_grade: {
      type: "boolean",
      description:
        "True ONLY when status is 'verified' AND an expected reference pubkey was supplied and confirmed in transaction accountKeys.",
    },
    commitment: { type: "string", const: "finalized" },
    signature: { type: "string" },
    slot: { type: ["integer", "null"] },
    block_time: { type: ["integer", "null"] },
    block_time_iso: { type: ["string", "null"] },
    expected: {
      type: "object",
      required: ["recipient", "asset", "mint", "amount_atomic", "reference"],
      properties: {
        recipient: { type: "string" },
        asset: { type: "string", enum: ["SOL", "SPL"] },
        mint: { type: ["string", "null"] },
        amount_atomic: { type: ["string", "null"] },
        reference: { type: ["string", "null"] },
      },
    },
    observed: {
      type: ["object", "null"],
      properties: {
        recipient: { type: "string" },
        asset: { type: ["string", "null"] },
        mint: { type: ["string", "null"] },
        amount_atomic: { type: "string" },
        amount_ui: { type: ["string", "null"] },
        decimals: { type: ["integer", "null"] },
        transfer_count: { type: "integer" },
        ata_created: { type: "boolean" },
        program_ids: { type: "array", items: { type: "string" } },
        observed_transfers: { type: "array", items: { type: "object" } },
      },
    },
    reference_verified: { type: ["boolean", "null"] },
    mismatch_reasons: {
      type: "array",
      items: {
        type: "string",
        enum: [
          "underpayment",
          "wrong_recipient",
          "wrong_mint",
          "missing_reference",
          "no_matching_transfer",
          "unsupported_program",
        ],
      },
    },
    on_chain_error: {},
    reason: { type: "string" },
  },
});

export function validateReceiptCheckParams(raw = {}) {
  const signature = typeof raw.signature === "string" ? raw.signature.trim() : "";
  if (!isValidSolanaSignature(signature)) {
    throw new ForensicsError(
      "Missing or invalid base58 Solana transaction 'signature' (must decode to 64 bytes)",
      400,
      "INVALID_SIGNATURE"
    );
  }

  const recipient = typeof raw.recipient === "string" ? raw.recipient.trim() : "";
  if (!isValidSolanaAddress(recipient)) {
    throw new ForensicsError(
      "Missing or invalid base58 Solana 'recipient' wallet address (must decode to 32 bytes)",
      400,
      "INVALID_RECIPIENT"
    );
  }

  const rawMint = raw.mint !== undefined && raw.mint !== null ? String(raw.mint).trim() : "";
  let asset = "SOL";
  let mint = null;
  if (rawMint && rawMint.toUpperCase() !== "SOL" && rawMint.toLowerCase() !== "native") {
    if (!isValidSolanaAddress(rawMint)) {
      throw new ForensicsError(
        `Invalid Solana SPL token 'mint' address: ${rawMint}`,
        400,
        "INVALID_MINT"
      );
    }
    asset = "SPL";
    mint = rawMint;
  }

  let amountAtomic = null;
  if (raw.amount_atomic !== undefined && raw.amount_atomic !== null && String(raw.amount_atomic).trim() !== "") {
    const str = String(raw.amount_atomic).trim();
    if (!/^[1-9][0-9]*$/.test(str)) {
      throw new ForensicsError(
        "Optional 'amount_atomic' must be a positive base-10 integer string (e.g. '2000000')",
        400,
        "INVALID_AMOUNT_ATOMIC"
      );
    }
    amountAtomic = str;
  }

  let reference = null;
  if (raw.reference !== undefined && raw.reference !== null && String(raw.reference).trim() !== "") {
    const refStr = String(raw.reference).trim();
    if (!isValidSolanaAddress(refStr)) {
      throw new ForensicsError(
        `Invalid base58 Solana 'reference' public key: ${refStr}`,
        400,
        "INVALID_REFERENCE"
      );
    }
    reference = refStr;
  }

  return {
    signature,
    recipient,
    asset,
    mint,
    amount_atomic: amountAtomic,
    reference,
  };
}

function collectAccountKeys(tx) {
  const msgKeys = (tx?.transaction?.message?.accountKeys || []).map((k) =>
    typeof k === "string" ? k : k?.pubkey || ""
  );
  const loadedWritable = tx?.meta?.loadedAddresses?.writable || [];
  const loadedReadonly = tx?.meta?.loadedAddresses?.readonly || [];
  return [...msgKeys, ...loadedWritable, ...loadedReadonly].filter(Boolean);
}

function collectAllInstructions(tx) {
  const top = Array.isArray(tx?.transaction?.message?.instructions)
    ? tx.transaction.message.instructions
    : [];
  const innerGroups = Array.isArray(tx?.meta?.innerInstructions)
    ? tx.meta.innerInstructions
    : [];
  const all = [...top];
  for (const grp of innerGroups) {
    if (Array.isArray(grp?.instructions)) {
      all.push(...grp.instructions);
    }
  }
  return all;
}

export function evaluatePaymentReceipt({ tx, expected, config = getConfig({}) }) {
  const checkedAt = new Date().toISOString();
  const base = {
    schema_version: "1.0",
    mode: "payment_receipt_check",
    network: config.solanaNetworkCaip2,
    checked_at: checkedAt,
    commitment: "finalized",
    signature: expected.signature,
    expected: {
      recipient: expected.recipient,
      asset: expected.asset,
      mint: expected.mint,
      amount_atomic: expected.amount_atomic,
      reference: expected.reference,
    },
  };

  if (tx === null || tx === undefined) {
    return {
      ...base,
      status: "not_found_or_unfinalized",
      attestation_grade: false,
      slot: null,
      block_time: null,
      block_time_iso: null,
      observed: null,
      reference_verified: null,
      mismatch_reasons: [],
      reason: "Transaction was not found at 'finalized' commitment (unfinalized, dropped, or unknown signature).",
    };
  }

  const slot = tx.slot ?? null;
  const blockTime = tx.blockTime ?? null;
  const blockTimeIso = typeof blockTime === "number" ? new Date(blockTime * 1000).toISOString() : null;

  if (!tx.meta || tx.meta.err !== null) {
    return {
      ...base,
      status: "failed_on_chain",
      attestation_grade: false,
      slot,
      block_time: blockTime,
      block_time_iso: blockTimeIso,
      observed: null,
      reference_verified: null,
      mismatch_reasons: [],
      on_chain_error: tx.meta ? tx.meta.err : "MISSING_META",
      reason: "Transaction finalized on-chain with non-null meta.err; no payment settled.",
    };
  }

  const allAccountKeys = collectAccountKeys(tx);
  const instructions = collectAllInstructions(tx);

  const programIds = [];
  const programIdSet = new Set();
  for (const ix of instructions) {
    const pid = ix?.programId || null;
    if (pid && !programIdSet.has(pid)) {
      programIdSet.add(pid);
      programIds.push(pid);
    }
  }

  const referenceVerified = expected.reference ? allAccountKeys.includes(expected.reference) : null;

  // 1. Inspect native SOL balance deltas + parsed system transfer instructions
  const preBalances = Array.isArray(tx.meta.preBalances) ? tx.meta.preBalances : [];
  const postBalances = Array.isArray(tx.meta.postBalances) ? tx.meta.postBalances : [];

  let recipientSolDelta = 0n;
  const recipientKeyIdx = allAccountKeys.indexOf(expected.recipient);
  if (
    recipientKeyIdx >= 0 &&
    preBalances[recipientKeyIdx] !== undefined &&
    postBalances[recipientKeyIdx] !== undefined
  ) {
    const pre = BigInt(preBalances[recipientKeyIdx]);
    const post = BigInt(postBalances[recipientKeyIdx]);
    if (post > pre) {
      recipientSolDelta = post - pre;
    }
  }

  let solTransferCountToRecipient = 0;
  const otherSolRecipients = new Set();
  const splTransferCountByOwnerMint = new Map();
  let ataCreatedForRecipient = false;
  const observedTransfers = [];

  // Pre/post SPL token balances
  const preTokenMap = new Map();
  for (const entry of tx.meta.preTokenBalances || []) {
    const key = String(entry.accountIndex);
    preTokenMap.set(key, {
      mint: entry.mint || null,
      owner: entry.owner || null,
      amount: BigInt(entry?.uiTokenAmount?.amount || "0"),
      decimals: Number(entry?.uiTokenAmount?.decimals ?? 0),
    });
  }

  // Group positive SPL deltas by (owner, mint)
  const splDeltasByOwnerMint = new Map();
  const recipientSplTokenAccounts = new Set();
  const tokenAccountToOwnerMint = new Map();

  for (const entry of tx.meta.postTokenBalances || []) {
    const key = String(entry.accountIndex);
    const tokenAccount = allAccountKeys[entry.accountIndex] || null;
    const owner = entry.owner || null;
    const mint = entry.mint || null;
    const decimals = Number(entry?.uiTokenAmount?.decimals ?? 0);
    const postAmt = BigInt(entry?.uiTokenAmount?.amount || "0");
    const preEntry = preTokenMap.get(key);
    const preAmt = preEntry ? preEntry.amount : 0n;
    const delta = postAmt - preAmt;

    if (tokenAccount && owner && mint) {
      tokenAccountToOwnerMint.set(tokenAccount, { owner, mint, decimals });
    }

    if (owner === expected.recipient && tokenAccount) {
      recipientSplTokenAccounts.add(tokenAccount);
      if (!preEntry && postAmt > 0n) {
        ataCreatedForRecipient = true;
      }
    }

    if (delta > 0n && owner && mint) {
      const mapKey = `${owner}::${mint}`;
      const prev = splDeltasByOwnerMint.get(mapKey) || {
        owner,
        mint,
        amount: 0n,
        decimals,
        accounts: [],
        ataCreated: false,
      };
      prev.amount += delta;
      prev.decimals = decimals;
      if (tokenAccount) prev.accounts.push(tokenAccount);
      if (!preEntry) prev.ataCreated = true;
      splDeltasByOwnerMint.set(mapKey, prev);

      observedTransfers.push({
        asset: "SPL",
        mint,
        recipient: owner,
        token_account: tokenAccount,
        amount_atomic: delta.toString(),
        amount_ui: formatAtomicAmount(delta.toString(), decimals),
        decimals,
        ata_created: !preEntry,
      });
    }
  }

  // Walk parsed instructions for transfer counts, ATA creation, and other-recipient SOL transfers
  for (const ix of instructions) {
    const parsed = ix?.parsed;
    if (!parsed || typeof parsed !== "object") continue;
    const type = parsed.type;
    const info = parsed.info || {};
    const program = ix.program || "";
    const programId = ix.programId || "";

    if (
      (program === "spl-associated-token-account" || programId === config.associatedTokenProgram) &&
      (type === "create" || type === "createIdempotent")
    ) {
      if (info.wallet === expected.recipient || info.owner === expected.recipient) {
        ataCreatedForRecipient = true;
      }
    }

    if ((program === "system" || programId === config.systemProgram) && type === "transfer") {
      const dest = info.destination;
      const lamports = BigInt(info.lamports || 0);
      if (lamports > 0n && dest) {
        if (dest === expected.recipient) {
          solTransferCountToRecipient += 1;
        } else {
          otherSolRecipients.add(dest);
        }
        observedTransfers.push({
          asset: "SOL",
          mint: null,
          recipient: dest,
          amount_atomic: lamports.toString(),
          amount_ui: formatAtomicAmount(lamports.toString(), 9),
          decimals: 9,
        });
      }
    }

    if (
      (program === "spl-token" ||
        program === "spl-token-2022" ||
        programId === config.splTokenProgram ||
        programId === config.token2022Program) &&
      (type === "transfer" || type === "transferChecked")
    ) {
      const destTokenAccount = info.destination;
      const metaOwnerMint = destTokenAccount ? tokenAccountToOwnerMint.get(destTokenAccount) : null;
      const resolvedOwner = metaOwnerMint?.owner || null;
      const resolvedMint = info.mint || metaOwnerMint?.mint || null;
      if (resolvedOwner && resolvedMint) {
        const k = `${resolvedOwner}::${resolvedMint}`;
        splTransferCountByOwnerMint.set(k, (splTransferCountByOwnerMint.get(k) || 0) + 1);
      }
    }
  }

  // Fallback for SOL balance delta without parsed system instructions (e.g. minimal mock tx)
  if (recipientSolDelta > 0n && solTransferCountToRecipient === 0) {
    solTransferCountToRecipient = 1;
    observedTransfers.push({
      asset: "SOL",
      mint: null,
      recipient: expected.recipient,
      amount_atomic: recipientSolDelta.toString(),
      amount_ui: formatAtomicAmount(recipientSolDelta.toString(), 9),
      decimals: 9,
    });
  }

  // Also detect non-recipient SOL credits from balance deltas if no system ix parsed
  if (otherSolRecipients.size === 0 && preBalances.length === postBalances.length) {
    for (let i = 0; i < preBalances.length; i += 1) {
      const key = allAccountKeys[i];
      if (!key || key === expected.recipient) continue;
      const pre = BigInt(preBalances[i]);
      const post = BigInt(postBalances[i]);
      if (post > pre && !tokenAccountToOwnerMint.has(key)) {
        otherSolRecipients.add(key);
      }
    }
  }

  // Check if any supported transfer program was invoked or any transfer delta occurred
  const hasSupportedTransferProgram =
    programIds.length === 0
      ? observedTransfers.length > 0
      : programIds.some((pid) => SUPPORTED_TRANSFER_PROGRAMS.has(pid));

  const nonBenignPrograms = programIds.filter(
    (pid) =>
      !SUPPORTED_TRANSFER_PROGRAMS.has(pid) &&
      pid !== config.associatedTokenProgram &&
      pid !== COMPUTE_BUDGET_PROGRAM &&
      pid !== MEMO_PROGRAM_V1 &&
      pid !== MEMO_PROGRAM_V2
  );

  // Compute observed amount for expected asset/mint -> recipient
  const mismatchReasons = [];
  let matchedAmount = 0n;
  let matchedDecimals = expected.asset === "SOL" ? 9 : 6;
  let matchedTransferCount = 0;

  // Helper: list SPL deltas for expected.recipient across all mints
  const recipientSplDeltas = [];
  const expectedMintOtherRecipients = [];
  for (const entry of splDeltasByOwnerMint.values()) {
    if (entry.owner === expected.recipient) {
      recipientSplDeltas.push(entry);
    } else if (expected.asset === "SPL" && entry.mint === expected.mint) {
      expectedMintOtherRecipients.push(entry);
    }
  }

  if (expected.asset === "SOL") {
    matchedAmount = recipientSolDelta;
    matchedDecimals = 9;
    matchedTransferCount = solTransferCountToRecipient;

    if (matchedAmount === 0n) {
      if (recipientSplDeltas.length > 0) {
        mismatchReasons.push("wrong_mint");
      } else if (otherSolRecipients.size > 0) {
        mismatchReasons.push("wrong_recipient");
      } else {
        mismatchReasons.push("no_matching_transfer");
        if (!hasSupportedTransferProgram || nonBenignPrograms.length > 0) {
          mismatchReasons.push("unsupported_program");
        }
      }
    }
  } else {
    const key = `${expected.recipient}::${expected.mint}`;
    const exactMatch = splDeltasByOwnerMint.get(key);
    if (exactMatch) {
      matchedAmount = exactMatch.amount;
      matchedDecimals = exactMatch.decimals;
      matchedTransferCount = splTransferCountByOwnerMint.get(key) || exactMatch.accounts.length || 1;
      if (exactMatch.ataCreated) {
        ataCreatedForRecipient = true;
      }
    } else {
      const recipientGotOtherMint = recipientSplDeltas.length > 0 || recipientSolDelta > 0n;
      const otherGotExpectedMint = expectedMintOtherRecipients.length > 0;
      const otherGotAnySpl = Array.from(splDeltasByOwnerMint.values()).some(
        (e) => e.owner !== expected.recipient
      );

      if (recipientGotOtherMint) {
        mismatchReasons.push("wrong_mint");
      } else if (otherGotExpectedMint) {
        mismatchReasons.push("wrong_recipient");
      } else if (otherGotAnySpl) {
        mismatchReasons.push("wrong_recipient");
        mismatchReasons.push("wrong_mint");
      } else {
        mismatchReasons.push("no_matching_transfer");
        if (!hasSupportedTransferProgram || nonBenignPrograms.length > 0) {
          mismatchReasons.push("unsupported_program");
        }
      }
    }
  }

  // Amount check
  let shortfallAtomic = null;
  if (expected.amount_atomic !== null && matchedAmount > 0n) {
    const required = BigInt(expected.amount_atomic);
    if (matchedAmount < required) {
      mismatchReasons.push("underpayment");
      shortfallAtomic = (required - matchedAmount).toString();
    }
  }

  // Reference check
  if (expected.reference !== null && referenceVerified !== true) {
    mismatchReasons.push("missing_reference");
  }

  // Dedupe mismatch reasons preserving order
  const uniqueMismatchReasons = [...new Set(mismatchReasons)];

  const isVerified = uniqueMismatchReasons.length === 0 && matchedAmount > 0n;
  const status = isVerified ? "verified" : "mismatch";
  const attestationGrade = Boolean(isVerified && expected.reference && referenceVerified === true);

  let reason;
  if (isVerified) {
    reason = attestationGrade
      ? `Finalized ${expected.asset} payment verified (${formatAtomicAmount(matchedAmount.toString(), matchedDecimals)}) with confirmed reference key.`
      : `Finalized ${expected.asset} payment verified (${formatAtomicAmount(matchedAmount.toString(), matchedDecimals)}). Pass a unique 'reference' pubkey for attestation-grade invoice binding.`;
  } else {
    reason = `Finalized transaction failed payment reconciliation checks: ${uniqueMismatchReasons.join(", ")}.`;
  }

  return {
    ...base,
    status,
    attestation_grade: attestationGrade,
    slot,
    block_time: blockTime,
    block_time_iso: blockTimeIso,
    observed: {
      recipient: expected.recipient,
      asset: matchedAmount > 0n ? expected.asset : null,
      mint: matchedAmount > 0n ? expected.mint : null,
      amount_atomic: matchedAmount.toString(),
      amount_ui: formatAtomicAmount(matchedAmount.toString(), matchedDecimals),
      decimals: matchedDecimals,
      shortfall_atomic: shortfallAtomic,
      transfer_count: matchedTransferCount,
      ata_created: ataCreatedForRecipient,
      program_ids: programIds,
      observed_transfers: observedTransfers,
    },
    reference_verified: referenceVerified,
    mismatch_reasons: uniqueMismatchReasons,
    reason,
  };
}

export async function checkPaymentReceipt(rawParams, options = {}) {
  const { env = {}, fetchImpl = fetch } = options;
  const config = getConfig(env);
  const expected = validateReceiptCheckParams(rawParams);

  let rpcResp;
  try {
    rpcResp = await solanaRpcCall(
      "getTransaction",
      [
        expected.signature,
        {
          commitment: "finalized",
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 0,
        },
      ],
      {
        env,
        fetchImpl,
        bypassCache: true,
        tryNextOnNull: true,
        timeoutMs: 8500,
      }
    );
  } catch (err) {
    return {
      httpStatus: 503,
      receipt: {
        schema_version: "1.0",
        mode: "payment_receipt_check",
        network: config.solanaNetworkCaip2,
        checked_at: new Date().toISOString(),
        status: "rpc_unavailable",
        attestation_grade: false,
        commitment: "finalized",
        signature: expected.signature,
        slot: null,
        block_time: null,
        block_time_iso: null,
        expected: {
          recipient: expected.recipient,
          asset: expected.asset,
          mint: expected.mint,
          amount_atomic: expected.amount_atomic,
          reference: expected.reference,
        },
        observed: null,
        reference_verified: null,
        mismatch_reasons: [],
        reason: `Solana RPC unavailable while verifying finalized transaction: ${err?.message || String(err)}`,
        rpc_error: {
          code: err instanceof ForensicsError ? err.code : "SOLANA_RPC_UNAVAILABLE",
          message: err?.message || String(err),
        },
      },
    };
  }

  const receipt = evaluatePaymentReceipt({
    tx: rpcResp.result ?? null,
    expected,
    config,
  });

  return {
    httpStatus: 200,
    receipt,
  };
}

export function buildPaymentReceiptSample(origin, env = {}) {
  const config = getConfig(env);
  const sampleSig =
    "2KtPn1LGuxhFiwjxErkxTb3X3S4jM6qQ5W3M9tQ2x7N8vR4yK1cB6mF9pL2wX8dH4qJ7nV3sT5zC9gA2bE6uY1f2";
  const sampleReference = "DeXterR2kQm8AvRHnNPatWkE46TfAcMeBDjb6FySoAb8";

  const sampleReceipt = {
    schema_version: "1.0",
    mode: "payment_receipt_check",
    network: config.solanaNetworkCaip2,
    checked_at: "2026-12-02T12:00:00.000Z",
    status: "verified",
    attestation_grade: true,
    commitment: "finalized",
    signature: sampleSig,
    slot: 476573130,
    block_time: 1796212800,
    block_time_iso: "2026-12-02T12:00:00.000Z",
    expected: {
      recipient: config.settlementWallet,
      asset: "SPL",
      mint: config.usdtMint,
      amount_atomic: "2000000",
      reference: sampleReference,
    },
    observed: {
      recipient: config.settlementWallet,
      asset: "SPL",
      mint: config.usdtMint,
      amount_atomic: "2000000",
      amount_ui: "2",
      decimals: 6,
      shortfall_atomic: null,
      transfer_count: 1,
      ata_created: false,
      program_ids: [config.splTokenProgram],
      observed_transfers: [
        {
          asset: "SPL",
          mint: config.usdtMint,
          recipient: config.settlementWallet,
          token_account: config.usdtAta,
          amount_atomic: "2000000",
          amount_ui: "2",
          decimals: 6,
          ata_created: false,
        },
      ],
    },
    reference_verified: true,
    mismatch_reasons: [],
    reason: "Finalized SPL payment verified (2) with confirmed reference key.",
  };

  const reconciliationSnippet = [
    "// Fail-closed Solana payment receipt reconciliation (Node.js >= 20)",
    `const BASE_URL = "${origin}";`,
    "export async function reconcileOrder({ signature, recipient, mint, amountAtomic, reference, apiKey, redeemedSet }) {",
    "  if (redeemedSet.has(signature)) return { ok: false, status: 'replay_detected' };",
    "  const qs = new URLSearchParams({ signature, recipient, amount_atomic: String(amountAtomic), reference });",
    "  if (mint) qs.set('mint', mint);",
    "  const res = await fetch(`${BASE_URL}/v1/payment-receipts/check?${qs}`, {",
    "    headers: { 'X-API-Key': apiKey, accept: 'application/json' },",
    "  });",
    "  if (res.status === 503) return { ok: false, status: 'rpc_unavailable', retryable: true };",
    "  if (!res.ok) throw new Error(`Receipt check failed with HTTP ${res.status}`);",
    "  const receipt = await res.json();",
    "  if (receipt.status !== 'verified' || receipt.attestation_grade !== true) {",
    "    return { ok: false, status: receipt.status, reasons: receipt.mismatch_reasons };",
    "  }",
    "  if (BigInt(receipt.observed.amount_atomic) < BigInt(amountAtomic)) {",
    "    return { ok: false, status: 'mismatch', reasons: ['underpayment'] };",
    "  }",
    "  redeemedSet.add(signature); // persist atomically in DB unique constraint before fulfillment",
    "  return { ok: true, status: 'verified', slot: receipt.slot, amountAtomic: receipt.observed.amount_atomic };",
    "}",
  ].join("\n");

  return {
    mode: "payment_receipt_sample",
    service_version: config.serviceVersion,
    network: config.solanaNetworkCaip2,
    sample_receipt: sampleReceipt,
    schema: NORMALIZED_RECEIPT_SCHEMA,
    reconciliation_snippet_js: reconciliationSnippet,
    usdc_ata_disclosure: USDC_ATA_RENT_DISCLOSURE,
    paid_kit: {
      name: "Solana Payment Receipt & Reconciliation Kit ($2 Pack)",
      pack_id: "receipt_kit",
      price_usd: PRICING.receiptFixtures.usd,
      x402_atomic_usdt: PRICING.receiptFixtures.atomicStable,
      fixture_pack_endpoint: `${origin}/v1/payment-receipts/fixtures?version=1`,
      live_check_endpoint: `${origin}/v1/payment-receipts/check`,
      live_check_price_usd: PRICING.receiptCheck.usd,
      redeem_endpoint: `${origin}/v1/keys/redeem`,
      included: [
        "12-case deterministic JSONL fixture pack (valid SOL/USDT/USDC+ATA, underpayment, wrong recipient/mint, failed tx, unfinalized, missing reference, replay, unsupported program, split transfer)",
        "SHA-256 manifest covering JSONL bundle, per-case lines, and verifier script",
        "Self-contained runnable Node.js local verifier harness",
        "100 live API calls when redeemed via the $2 receipt_kit pack",
      ],
    },
  };
}

// Deterministic 12-case fixture dataset (synthetic, original, zero live secrets)
const FX_RECIPIENT = DEFAULTS.settlementWallet;
const FX_WRONG_RECIPIENT = "DRXA1H9SjZPyPCEeuAWpfwk8GqVW6dZsKFAtdfpFwApX";
const FX_SENDER = "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk";
const FX_SENDER_ATA = "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww";
const FX_USDT = DEFAULTS.usdtMint;
const FX_USDT_ATA = DEFAULTS.usdtAta;
const FX_USDC = DEFAULTS.usdcMint;
const FX_USDC_ATA = DEFAULTS.usdcAta;
const FX_OTHER_ATA = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const FX_REF_1 = "DeXterR2kQm8AvRHnNPatWkE46TfAcMeBDjb6FySoAb8";
const FX_REF_MISSING = "11111111111111111111111111111112";
const FX_SYS = DEFAULTS.systemProgram;
const FX_SPL = DEFAULTS.splTokenProgram;
const FX_ATA_PROG = DEFAULTS.associatedTokenProgram;

function makeSig(digitChar) {
  return "2" + String(digitChar).repeat(87);
}

const FIXTURE_CASES_V1 = Object.freeze([
  {
    id: "case_01_valid_sol_with_reference",
    title: "Valid native SOL payment with reference key (attestation-grade)",
    category: "valid",
    expected: {
      signature: makeSig("2"),
      recipient: FX_RECIPIENT,
      asset: "SOL",
      mint: null,
      amount_atomic: "15000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574001,
      blockTime: 1796213001,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_RECIPIENT, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_SYS, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "system",
              programId: FX_SYS,
              parsed: {
                type: "transfer",
                info: { source: FX_SENDER, destination: FX_RECIPIENT, lamports: 15000000 },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [500000000, 56025790, 0, 1],
        postBalances: [484995000, 71025790, 0, 1],
        preTokenBalances: [],
        postTokenBalances: [],
      },
    },
    expected_outcome: {
      status: "verified",
      attestation_grade: true,
      amount_atomic: "15000000",
      reference_verified: true,
      mismatch_reasons: [],
    },
  },
  {
    id: "case_02_valid_usdt_transfer_checked",
    title: "Valid SPL USDT transferChecked with reference key",
    category: "valid",
    expected: {
      signature: makeSig("3"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574002,
      blockTime: 1796213002,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_SENDER_ATA, signer: false, writable: true },
            { pubkey: FX_USDT_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_USDT_ATA,
                  authority: FX_SENDER,
                  mint: FX_USDT,
                  tokenAmount: { amount: "2000000", decimals: 6, uiAmountString: "2" },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 2039280, 2039280, 0, 1],
        postBalances: [49995000, 2039280, 2039280, 0, 1],
        preTokenBalances: [
          { accountIndex: 2, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "1985630", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 2, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "3985630", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "verified",
      attestation_grade: true,
      amount_atomic: "2000000",
      reference_verified: true,
      mismatch_reasons: [],
    },
  },
  {
    id: "case_03_valid_usdc_ata_create_and_transfer_checked",
    title: "Valid first-time USDC payment with ATA CreateIdempotent + transferChecked",
    category: "valid",
    expected: {
      signature: makeSig("4"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDC,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574003,
      blockTime: 1796213003,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_SENDER_ATA, signer: false, writable: true },
            { pubkey: FX_USDC_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_ATA_PROG, signer: false, writable: false },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-associated-token-account",
              programId: FX_ATA_PROG,
              parsed: {
                type: "createIdempotent",
                info: {
                  payer: FX_SENDER,
                  account: FX_USDC_ATA,
                  wallet: FX_RECIPIENT,
                  mint: FX_USDC,
                },
              },
            },
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_USDC_ATA,
                  authority: FX_SENDER,
                  mint: FX_USDC,
                  tokenAmount: { amount: "2000000", decimals: 6, uiAmountString: "2" },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 1488440, 0, 0, 1, 1],
        postBalances: [48506560, 1488440, 1488440, 0, 1, 1],
        preTokenBalances: [],
        postTokenBalances: [
          { accountIndex: 2, mint: FX_USDC, owner: FX_RECIPIENT, uiTokenAmount: { amount: "2000000", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "verified",
      attestation_grade: true,
      amount_atomic: "2000000",
      ata_created: true,
      reference_verified: true,
      mismatch_reasons: [],
    },
  },
  {
    id: "case_04_underpayment",
    title: "Underpayment mismatch (received 1.50 USDT vs expected 2.00 USDT)",
    category: "mismatch",
    expected: {
      signature: makeSig("5"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574004,
      blockTime: 1796213004,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_USDT_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_USDT_ATA,
                  mint: FX_USDT,
                  tokenAmount: { amount: "1500000", decimals: 6 },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 2039280, 0, 1],
        postBalances: [49995000, 2039280, 0, 1],
        preTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "1000000", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "2500000", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "mismatch",
      attestation_grade: false,
      amount_atomic: "1500000",
      reference_verified: true,
      mismatch_reasons: ["underpayment"],
    },
  },
  {
    id: "case_05_wrong_recipient",
    title: "Wrong recipient wallet credited instead of merchant wallet",
    category: "mismatch",
    expected: {
      signature: makeSig("6"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574005,
      blockTime: 1796213005,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_OTHER_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_OTHER_ATA,
                  mint: FX_USDT,
                  tokenAmount: { amount: "2000000", decimals: 6 },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 2039280, 0, 1],
        postBalances: [49995000, 2039280, 0, 1],
        preTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_WRONG_RECIPIENT, uiTokenAmount: { amount: "0", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_WRONG_RECIPIENT, uiTokenAmount: { amount: "2000000", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "mismatch",
      attestation_grade: false,
      amount_atomic: "0",
      reference_verified: true,
      mismatch_reasons: ["wrong_recipient"],
    },
  },
  {
    id: "case_06_wrong_mint",
    title: "Wrong SPL mint delivered (USDC sent where USDT expected)",
    category: "mismatch",
    expected: {
      signature: makeSig("7"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574006,
      blockTime: 1796213006,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_USDC_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_USDC_ATA,
                  mint: FX_USDC,
                  tokenAmount: { amount: "2000000", decimals: 6 },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 1488440, 0, 1],
        postBalances: [49995000, 1488440, 0, 1],
        preTokenBalances: [
          { accountIndex: 1, mint: FX_USDC, owner: FX_RECIPIENT, uiTokenAmount: { amount: "0", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 1, mint: FX_USDC, owner: FX_RECIPIENT, uiTokenAmount: { amount: "2000000", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "mismatch",
      attestation_grade: false,
      amount_atomic: "0",
      reference_verified: true,
      mismatch_reasons: ["wrong_mint"],
    },
  },
  {
    id: "case_07_failed_on_chain",
    title: "Finalized transaction that failed on-chain (non-null meta.err)",
    category: "failed",
    expected: {
      signature: makeSig("8"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574007,
      blockTime: 1796213007,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_USDT_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
          ],
          instructions: [],
        },
      },
      meta: {
        err: { InstructionError: [0, { Custom: 1 }] },
        preBalances: [50000000, 2039280, 0],
        postBalances: [49995000, 2039280, 0],
        preTokenBalances: [],
        postTokenBalances: [],
      },
    },
    expected_outcome: {
      status: "failed_on_chain",
      attestation_grade: false,
      reference_verified: null,
      mismatch_reasons: [],
    },
  },
  {
    id: "case_08_not_found_or_unfinalized",
    title: "Unfinalized or unknown transaction (RPC finalized getTransaction returns null)",
    category: "unfinalized",
    expected: {
      signature: makeSig("9"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: null,
    expected_outcome: {
      status: "not_found_or_unfinalized",
      attestation_grade: false,
      reference_verified: null,
      mismatch_reasons: [],
    },
  },
  {
    id: "case_09_missing_reference",
    title: "Valid transfer amount & recipient but missing expected invoice reference key",
    category: "mismatch",
    expected: {
      signature: makeSig("A"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_MISSING,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574009,
      blockTime: 1796213009,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_USDT_ATA, signer: false, writable: true },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_USDT_ATA,
                  mint: FX_USDT,
                  tokenAmount: { amount: "2000000", decimals: 6 },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 2039280, 1],
        postBalances: [49995000, 2039280, 1],
        preTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "0", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "2000000", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "mismatch",
      attestation_grade: false,
      amount_atomic: "2000000",
      reference_verified: false,
      mismatch_reasons: ["missing_reference"],
    },
  },
  {
    id: "case_10_replay_duplicate_signature",
    title: "Replay / duplicate signature reuse attempt against already-redeemed ledger",
    category: "replay",
    expected: {
      signature: makeSig("3"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [makeSig("3")],
    rpc_response: {
      slot: 476574002,
      blockTime: 1796213002,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_USDT_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 2039280, 0, 1],
        postBalances: [49995000, 2039280, 0, 1],
        preTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "1985630", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 1, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "3985630", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "replay_detected",
      attestation_grade: false,
      mismatch_reasons: ["duplicate_signature"],
    },
  },
  {
    id: "case_11_unsupported_program_non_transfer",
    title: "Unsupported custom / Memo-only instruction with zero value transferred",
    category: "unsupported",
    expected: {
      signature: makeSig("B"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574011,
      blockTime: 1796213011,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: MEMO_PROGRAM_V2, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-memo",
              programId: MEMO_PROGRAM_V2,
              parsed: "fake-payment-receipt-memo",
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 0, 1],
        postBalances: [49995000, 0, 1],
        preTokenBalances: [],
        postTokenBalances: [],
      },
    },
    expected_outcome: {
      status: "mismatch",
      attestation_grade: false,
      amount_atomic: "0",
      reference_verified: true,
      mismatch_reasons: ["no_matching_transfer", "unsupported_program"],
    },
  },
  {
    id: "case_12_split_multi_transfer_same_recipient",
    title: "Split / multi-transfer (1.20 + 0.80 = 2.00 USDT) into the same recipient",
    category: "valid",
    expected: {
      signature: makeSig("C"),
      recipient: FX_RECIPIENT,
      asset: "SPL",
      mint: FX_USDT,
      amount_atomic: "2000000",
      reference: FX_REF_1,
    },
    prior_redeemed_signatures: [],
    rpc_response: {
      slot: 476574012,
      blockTime: 1796213012,
      transaction: {
        message: {
          accountKeys: [
            { pubkey: FX_SENDER, signer: true, writable: true },
            { pubkey: FX_SENDER_ATA, signer: false, writable: true },
            { pubkey: FX_USDT_ATA, signer: false, writable: true },
            { pubkey: FX_REF_1, signer: false, writable: false },
            { pubkey: FX_SPL, signer: false, writable: false },
          ],
          instructions: [
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_USDT_ATA,
                  mint: FX_USDT,
                  tokenAmount: { amount: "1200000", decimals: 6 },
                },
              },
            },
            {
              program: "spl-token",
              programId: FX_SPL,
              parsed: {
                type: "transferChecked",
                info: {
                  source: FX_SENDER_ATA,
                  destination: FX_USDT_ATA,
                  mint: FX_USDT,
                  tokenAmount: { amount: "800000", decimals: 6 },
                },
              },
            },
          ],
        },
      },
      meta: {
        err: null,
        preBalances: [50000000, 2039280, 2039280, 0, 1],
        postBalances: [49995000, 2039280, 2039280, 0, 1],
        preTokenBalances: [
          { accountIndex: 2, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "500000", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 2, mint: FX_USDT, owner: FX_RECIPIENT, uiTokenAmount: { amount: "2500000", decimals: 6 } },
        ],
      },
    },
    expected_outcome: {
      status: "verified",
      attestation_grade: true,
      amount_atomic: "2000000",
      transfer_count: 2,
      reference_verified: true,
      mismatch_reasons: [],
    },
  },
]);

export const VERIFIER_HARNESS_JS = `#!/usr/bin/env node
// Self-contained Solana Payment Receipt & Reconciliation Fixture Verifier (Node.js >= 20)
// Usage: node verify_fixtures.mjs fixtures.jsonl
import fs from "node:fs";
import assert from "node:assert/strict";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SUPPORTED_TRANSFER = new Set([SYSTEM_PROGRAM, SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);

export function verifyFixtureCase(fixture) {
  const { expected, rpc_response: tx, prior_redeemed_signatures: prior = [] } = fixture;
  if (prior.includes(expected.signature)) {
    return { status: "replay_detected", attestation_grade: false, mismatch_reasons: ["duplicate_signature"] };
  }
  if (!tx) {
    return { status: "not_found_or_unfinalized", attestation_grade: false, reference_verified: null, mismatch_reasons: [] };
  }
  if (!tx.meta || tx.meta.err !== null) {
    return { status: "failed_on_chain", attestation_grade: false, reference_verified: null, mismatch_reasons: [] };
  }
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === "string" ? k : k?.pubkey || ""));
  const ixs = [
    ...(tx.transaction?.message?.instructions || []),
    ...(tx.meta.innerInstructions || []).flatMap((g) => g.instructions || []),
  ];
  const programIds = [...new Set(ixs.map((ix) => ix?.programId).filter(Boolean))];
  const refVerified = expected.reference ? keys.includes(expected.reference) : null;

  const preBal = tx.meta.preBalances || [];
  const postBal = tx.meta.postBalances || [];
  const rIdx = keys.indexOf(expected.recipient);
  const solDelta = rIdx >= 0 && postBal[rIdx] > preBal[rIdx] ? BigInt(postBal[rIdx]) - BigInt(preBal[rIdx]) : 0n;

  const preTok = new Map();
  for (const e of tx.meta.preTokenBalances || []) preTok.set(String(e.accountIndex), BigInt(e?.uiTokenAmount?.amount || "0"));
  const splDeltas = new Map();
  const tokAcctOwnerMint = new Map();
  let ataCreated = false;
  for (const e of tx.meta.postTokenBalances || []) {
    const k = String(e.accountIndex);
    const ta = keys[e.accountIndex] || null;
    const preAmt = preTok.has(k) ? preTok.get(k) : 0n;
    const postAmt = BigInt(e?.uiTokenAmount?.amount || "0");
    if (ta && e.owner && e.mint) tokAcctOwnerMint.set(ta, { owner: e.owner, mint: e.mint });
    if (e.owner === expected.recipient && !preTok.has(k) && postAmt > 0n) ataCreated = true;
    if (postAmt > preAmt && e.owner && e.mint) {
      const om = e.owner + "::" + e.mint;
      splDeltas.set(om, (splDeltas.get(om) || 0n) + (postAmt - preAmt));
    }
  }
  let transferCount = 0;
  for (const ix of ixs) {
    const t = ix?.parsed?.type;
    const info = ix?.parsed?.info || {};
    if (ix.programId === ATA_PROGRAM && (t === "create" || t === "createIdempotent") && info.wallet === expected.recipient) ataCreated = true;
    if (expected.asset === "SOL" && ix.programId === SYSTEM_PROGRAM && t === "transfer" && info.destination === expected.recipient) transferCount += 1;
    if (expected.asset === "SPL" && (t === "transfer" || t === "transferChecked")) {
      const m = tokAcctOwnerMint.get(info.destination);
      if (m && m.owner === expected.recipient && (info.mint || m.mint) === expected.mint) transferCount += 1;
    }
  }

  const reasons = [];
  let matched = 0n;
  const recipientSpls = [...splDeltas.entries()].filter(([k]) => k.startsWith(expected.recipient + "::"));
  if (expected.asset === "SOL") {
    matched = solDelta;
    if (matched === 0n) reasons.push(recipientSpls.length ? "wrong_mint" : "no_matching_transfer");
  } else {
    matched = splDeltas.get(expected.recipient + "::" + expected.mint) || 0n;
    if (matched === 0n) {
      if (recipientSpls.length > 0 || solDelta > 0n) reasons.push("wrong_mint");
      else if ([...splDeltas.keys()].some((k) => k.endsWith("::" + expected.mint))) reasons.push("wrong_recipient");
      else {
        reasons.push("no_matching_transfer");
        if (!programIds.some((p) => SUPPORTED_TRANSFER.has(p))) reasons.push("unsupported_program");
      }
    }
  }
  if (expected.amount_atomic && matched > 0n && matched < BigInt(expected.amount_atomic)) reasons.push("underpayment");
  if (expected.reference && refVerified !== true) reasons.push("missing_reference");

  const verified = reasons.length === 0 && matched > 0n;
  return {
    status: verified ? "verified" : "mismatch",
    attestation_grade: Boolean(verified && expected.reference && refVerified === true),
    amount_atomic: matched.toString(),
    transfer_count: transferCount || (matched > 0n ? 1 : 0),
    ata_created: ataCreated,
    reference_verified: refVerified,
    mismatch_reasons: [...new Set(reasons)],
  };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const input = process.argv[2] ? fs.readFileSync(process.argv[2], "utf8") : fs.readFileSync(0, "utf8");
  const lines = input.trim().split(/\\r?\\n/).filter(Boolean);
  let passed = 0;
  for (const line of lines) {
    const fx = JSON.parse(line);
    const actual = verifyFixtureCase(fx);
    const exp = fx.expected_outcome;
    assert.equal(actual.status, exp.status, fx.id + " status");
    assert.equal(actual.attestation_grade, exp.attestation_grade, fx.id + " attestation_grade");
    if (exp.amount_atomic !== undefined) assert.equal(actual.amount_atomic, exp.amount_atomic, fx.id + " amount_atomic");
    if (exp.transfer_count !== undefined) assert.equal(actual.transfer_count, exp.transfer_count, fx.id + " transfer_count");
    if (exp.ata_created !== undefined) assert.equal(actual.ata_created, exp.ata_created, fx.id + " ata_created");
    if (exp.reference_verified !== undefined) assert.equal(actual.reference_verified, exp.reference_verified, fx.id + " reference_verified");
    assert.deepEqual(actual.mismatch_reasons, exp.mismatch_reasons, fx.id + " mismatch_reasons");
    passed += 1;
  }
  console.log("PASS " + passed + "/" + lines.length + " Solana payment receipt fixtures verified.");
}
`;

export async function buildPaymentFixturePack(version = "1", env = {}) {
  const normalizedVersion = String(version || "1").trim();
  if (normalizedVersion !== "1") {
    throw new ForensicsError(
      `Unsupported fixture pack version '${normalizedVersion}'. Supported versions: 1`,
      400,
      "UNSUPPORTED_FIXTURE_VERSION"
    );
  }

  const config = getConfig(env);
  const jsonlLines = FIXTURE_CASES_V1.map((c) => JSON.stringify(c));
  const jsonl = `${jsonlLines.join("\n")}\n`;

  const [jsonlSha256, verifierSha256, caseDigests] = await Promise.all([
    sha256Hex(jsonl),
    sha256Hex(VERIFIER_HARNESS_JS),
    Promise.all(
      FIXTURE_CASES_V1.map(async (c, idx) => ({
        index: idx + 1,
        id: c.id,
        category: c.category,
        sha256: await sha256Hex(jsonlLines[idx]),
      }))
    ),
  ]);

  return {
    mode: "payment_fixture_pack",
    pack_id: "solana-payment-receipt-fixtures-v1",
    version: "1",
    service_version: config.serviceVersion,
    network: config.solanaNetworkCaip2,
    case_count: FIXTURE_CASES_V1.length,
    schema: NORMALIZED_RECEIPT_SCHEMA,
    manifest: {
      algorithm: "SHA-256",
      jsonl_sha256: jsonlSha256,
      jsonl_bytes: new TextEncoder().encode(jsonl).byteLength,
      verifier_filename: "verify_fixtures.mjs",
      verifier_sha256: verifierSha256,
      cases: caseDigests,
    },
    cases: FIXTURE_CASES_V1,
    jsonl,
    verifier_harness_js: VERIFIER_HARNESS_JS,
    usage: {
      run_locally:
        "Save 'jsonl' as fixtures.jsonl and 'verifier_harness_js' as verify_fixtures.mjs, then run: node verify_fixtures.mjs fixtures.jsonl",
    },
  };
}
