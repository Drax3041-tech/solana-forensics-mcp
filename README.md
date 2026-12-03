# Solana Forensics MCP

[![Drax3041-tech/solana-forensics-mcp MCP server](https://glama.ai/mcp/servers/Drax3041-tech/solana-forensics-mcp/badges/score.svg)](https://glama.ai/mcp/servers/Drax3041-tech/solana-forensics-mcp)
[![Solana Forensics MCP connector](https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp)

Real-time **Solana SPL & Token-2022 security forensics + deterministic Solana Payment Receipt & Reconciliation Kit API & Remote Streamable HTTP MCP Server** (`v1.1.0`) running on Cloudflare Workers.

Inspect any Solana Mainnet-Beta mint or wallet for rug-pull mechanics, verify finalized Solana SOL/SPL payment receipts, or unlock the **$2 Solana Payment Receipt & Reconciliation Kit** (12 deterministic edge-case fixtures + runnable Node.js verifier harness + 100 live API calls) — no signup required to start.

- **Live Base URL:** `https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev`
- **Remote MCP Endpoint (Streamable HTTP):** `https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/mcp`
- **Glama MCP Connector:** [io.github.Drax3041-tech/solana-forensics-mcp](https://glama.ai/mcp/connectors/io.github.Drax3041-tech/solana-forensics-mcp) ([Glama Server Listing](https://glama.ai/mcp/servers/@Drax3041-tech/solana-forensics-mcp)) — browse tools, check the connector score, or test online with [MCP Inspector](https://glama.ai/mcp/inspector)
- **Agent Directory (`llms.txt`):** `https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/llms.txt`
- **OpenAPI 3.1 Spec:** `https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/openapi.json`
- **MCP Server Card:** `https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/.well-known/mcp/server-card.json`
- **x402 Discovery:** `https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/.well-known/x402.json` (and `/.well-known/x402`)

---

## New in v1.1.0: $2 Solana Payment Receipt & Reconciliation Kit

Built for developers and autonomous agents accepting Solana Pay / x402 / direct SOL & SPL payments who need fail-closed, deterministic on-chain verification:

- **Free Receipt Sample & Reconciliation Snippet (`GET /v1/payment-receipts/sample` / MCP `payment_receipt_sample`):** Inspect the exact normalized receipt JSON schema, a complete sample response, and a copyable fail-closed Node.js verification snippet with zero signup.
- **Live Finalized Receipt Check (`GET /v1/payment-receipts/check` / MCP `check_solana_payment_receipt`, `$0.02`):** Read-only finalized `getTransaction` verification (`jsonParsed`, `maxSupportedTransactionVersion: 0`) supporting SOL and SPL (`transfer` & `transferChecked`). Classifies `verified`, `mismatch` (with exact `mismatch_reasons`), `failed_on_chain`, `not_found_or_unfinalized`, and fails closed with HTTP `503` `rpc_unavailable` when upstream RPCs are unreachable. Sets `attestation_grade: true` only when `status === "verified"` and a supplied `reference` key is verified in transaction `accountKeys`.
- **12-Case Deterministic Fixture Pack & Runnable Verifier (`GET /v1/payment-receipts/fixtures?version=1` / MCP `get_payment_fixture_pack`, `$2.00` or included free with any prepaid API key pack):** 12 synthetic edge-case fixtures in JSONL (`valid_sol_with_reference`, `valid_usdt_transfer_checked`, `valid_usdc_ata_create_plus_transfer_checked`, `underpayment`, `wrong_recipient`, `wrong_mint`, `failed_on_chain`, `not_found_or_unfinalized`, `missing_reference`, `replay_duplicate_signature`, `unsupported_program_memo_only`, `split_multi_transfer_same_recipient`), a self-contained runnable Node.js verifier harness (`verifier_harness_js`), and SHA-256 content manifest.

## Token-2022 & Wallet Forensics

- **Token-2022 Dangerous Extensions:** `PermanentDelegate` (arbitrary burn/transfer authority), `TransferHook` (custom execution on transfer), `TransferFeeConfig` (hidden fee extraction / bps caps), `ConfidentialTransferMint`, `DefaultAccountState` (frozen-by-default traps), `MintCloseAuthority`, `Pausable`, and `NonTransferable`.
- **Classic SPL & Token-2022 Authorities:** Active `mintAuthority` (infinite mint risk) and `freezeAuthority` (honeypot / blacklist risk).
- **Top-20 Holder Concentration:** Exact supply shares for Top-1, Top-5, Top-10, and Top-20 token accounts plus whale concentration flags.
- **Wallet Exposure Audits:** SOL balance, executable/program flags, SPL vs Token-2022 token counts, top holdings, frozen/delegated accounts, and dust exposure.
- **Deterministic 0–100 Risk Score:** Transparent rule-based scoring (`low`, `medium`, `high`, `critical`) grounded directly in on-chain RPC state — zero LLM hallucination.

---

## Instant Zero-Signup Usage

### 1. Free REST Endpoints (`curl`)

Preview the **$2 Payment Receipt & Reconciliation Kit** schema and fail-closed Node.js snippet immediately:

```bash
curl -s https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/v1/payment-receipts/sample | jq .
```

Test real Token-2022 detection immediately on **PYUSD** (`2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo`), which exposes 8 Token-2022 extensions including `permanentDelegate`, `transferHook`, and `transferFeeConfig`:

```bash
curl -s https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/v1/preview/mint/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo | jq .
```

Compare with classic SPL **USDC** (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`):

```bash
curl -s https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/v1/preview/mint/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v | jq .
```

### 2. Connect as a Remote MCP Server

The server implements **MCP Streamable HTTP** (`POST /mcp`) with **7 tools**:

- `preview_solana_mint` — **Free** (20/day/IP)
- `payment_receipt_sample` — **Free** (schema, normalized sample receipt, copyable Node.js snippet)
- `check_solana_payment_receipt` — Paid (`$0.02`, live finalized Solana SOL/SPL payment receipt verification)
- `get_payment_fixture_pack` — Paid (`$2.00` or unlocked with any prepaid pack including `$2` `receipt_kit`)
- `audit_solana_mint` — Paid (`$0.02`)
- `audit_solana_wallet` — Paid (`$0.02`)
- `batch_audit_solana_mints` — Paid (`$0.05`, up to 10 mints)

#### Claude Code

```bash
claude mcp add --transport http solana-forensics https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/mcp
```

With a prepaid API key (optional for free tools, required for paid tools unless using x402):

```bash
claude mcp add --transport http solana-forensics https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/mcp \
  --header "X-API-Key: sf_live_YOUR_API_KEY"
```

#### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "solana-forensics": {
      "url": "https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/mcp"
    }
  }
}
```

#### Cline (`cline_mcp_settings.json`)

```json
{
  "mcpServers": {
    "solana-forensics": {
      "url": "https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/mcp",
      "transportType": "streamableHttp"
    }
  }
}
```

#### OpenAI Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.solana_forensics]
url = "https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/mcp"
```

#### VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "solana-forensics": {
      "type": "http",
      "url": "https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/mcp"
    }
  }
}
```

---

## Transparent Pricing & Self-Serve Solana Settlement

Start free, pay per call autonomously with **x402 v2**, or redeem a prepaid **API key pack** directly on Solana Mainnet-Beta — no accounts, forms, or KYC.

| Endpoint | MCP Tool | Price | Notes |
| --- | --- | --- | --- |
| `GET /v1/preview/mint/:mint` | `preview_solana_mint` | **Free** (20/day/IP) | Authorities, Token-2022 extensions, preview risk score |
| `GET /v1/payment-receipts/sample` | `payment_receipt_sample` | **Free** | Normalized receipt schema, sample output, Node.js reconciliation snippet |
| `GET /v1/payment-receipts/check` | `check_solana_payment_receipt` | **$0.02** | Live finalized SOL/SPL payment receipt check & mismatch diagnostics |
| `GET /v1/payment-receipts/fixtures?version=1` | `get_payment_fixture_pack` | **$2.00** (or pack unlock) | 12 edge-case JSONL fixtures + runnable Node.js verifier + SHA-256 manifest |
| `GET /v1/audit/mint/:mint` | `audit_solana_mint` | **$0.02** | Full mint audit, top-20 holder concentration, recent signatures, 0–100 score |
| `GET /v1/audit/wallet/:address` | `audit_solana_wallet` | **$0.02** | SOL balance, SPL/Token-2022 holdings, frozen/delegated & dust flags |
| `POST /v1/audit/batch` | `batch_audit_solana_mints` | **$0.05** | Deep mint audit for up to 10 mints in one call |

### Option A: Pay-Per-Call with x402 v2 (Autonomous Agents)

Unauthenticated requests to paid REST endpoints return `HTTP 402` with a base64 `PAYMENT-REQUIRED` header (and unpaid MCP tool calls return structured x402 v2 payment challenges). Active x402 v2 settlement accepts **USDC** (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) and **USDT** (`Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB`) on `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` via **PayAI x402 v2** (`https://facilitator.payai.network`) with **Dexter** (`https://x402.dexter.cash`) secondary facilitator routing for USDC.

### Option B: Instant Prepaid API Key Packs (Solana Pay / Direct Transfer)

Send **SOL**, **USDT** (`Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB`), or **USDC** (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) on Solana Mainnet-Beta directly to the settlement wallet:

```text
CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt
```

> **USDC & USDT Accounts Ready:** Both the canonical USDC (`B1vzGkmrQSQhEBb9HBsuC7DpcwdeXUZLVZZYZd8kBjQr`) and USDT (`B3wn5B19BwAyV2Zeimb5nQKNEHqyzeebJ5WbG12AanTo`) associated token accounts are initialized on-chain (zero extra recipient account-creation rent for buyers).

| Pack ID | Price (USD) | Calls Included | Fixture Pack Included | Expiration |
| --- | --- | --- | --- | --- |
| `receipt_kit` | **$2.00** | 100 calls | **Yes** (12-case pack + Node.js verifier) | None |
| `starter` | **$2.00** | 150 calls | **Yes** | None |
| `builder` | **$5.00** | 500 calls | **Yes** | None |
| `pro_30d` | **$15.00** | 5,000 calls | **Yes** | 30 days |

#### Solana Pay Checkout Links

- **Payment Receipt Kit ($2 — Recommended):**
  - USDT: `solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt?amount=2&spl-token=Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB&label=Solana%20Forensics%20MCP%20-%20Receipt%20Kit`
  - USDC: `solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt?amount=2&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&label=Solana%20Forensics%20MCP%20-%20Receipt%20Kit`
  - SOL: `solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt?label=Solana%20Forensics%20MCP%20-%20Receipt%20Kit`
- **Builder ($5):**
  - USDT: `solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt?amount=5&spl-token=Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB&label=Solana%20Forensics%20MCP%20-%20Builder`
  - USDC: `solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt?amount=5&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&label=Solana%20Forensics%20MCP%20-%20Builder`
- **Pro 30-Day Pass ($15):**
  - USDT: `solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt?amount=15&spl-token=Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB&label=Solana%20Forensics%20MCP%20-%20Pro%2030d`
  - USDC: `solana:CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt?amount=15&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&label=Solana%20Forensics%20MCP%20-%20Pro%2030d`

#### Redeem Immediately

Once your Solana transaction confirms, redeem it immediately for a live API key:

```bash
curl -s -X POST https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/v1/keys/redeem \
  -H "Content-Type: application/json" \
  -d '{"txSignature":"<CONFIRMED_MAINNET_TX_SIG>","pack":"receipt_kit"}' | jq .
```

Then pass the returned key via `X-API-Key: sf_live_...` or `Authorization: Bearer sf_live_...` on any REST or `/mcp` request (or pass a single-call payment proof directly via `X-Solana-Tx: <TX_SIG>`).

---

## Machine Discovery Endpoints

- **Agent Directory (`llms.txt`):** `GET https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/llms.txt`
- **OpenAPI 3.1 Spec:** `GET https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/openapi.json`
- **MCP Server Card:** `GET https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/.well-known/mcp/server-card.json`
- **x402 Resource Discovery:** `GET https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/.well-known/x402.json` & `GET https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/.well-known/x402`
- **Service Health:** `GET https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/health`
- **Credit Packs Catalog:** `GET https://solana-forensics-mcp.nguyenthanhnam-pye.workers.dev/v1/packs`

---

## Self-Hosting & Testing

```bash
# Install dependencies and run deterministic unit tests (Node.js >= 20)
npm ci
npm test

# Configure your own Cloudflare Worker + KV namespaces
cp wrangler.example.toml wrangler.toml
# Replace placeholder KV IDs and settlement wallet in wrangler.toml, then deploy:
npx wrangler deploy
```

## License

[MIT](LICENSE)
