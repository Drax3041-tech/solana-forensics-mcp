import qrcode from "qrcode-generator";
import { USDC_ATA_RENT_DISCLOSURE } from "./config.js";

export function solanaPayUri(wallet, amount, mint) {
  const query = new URLSearchParams({ amount: String(amount) });
  if (mint) query.set("spl-token", mint);
  return "solana:" + wallet + "?" + query;
}

export function qrSvg(value) {
  const qr = qrcode(0, "M");
  qr.addData(value, "Byte");
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true,
    title: { text: "Solana Pay payment URI", id: "payment-qr-title" } });
}

function bindConversion(config) {
  const id = (name) => document.getElementById("wave6-" + name);
  const set = (name, value) => { id(name).textContent = value; };
  const packs = config.packs;
  for (const pack of packs) {
    const option = document.createElement("option");
    option.value = pack.id;
    option.textContent = pack.name + " • $" + pack.usd + " • " + pack.calls + " credits";
    id("pack").append(option);
  }
  const selection = () => packs.find((p) => p.id === id("pack").value);
  function refreshQuote() {
    const pack = selection();
    const quote = pack.quotes[id("asset").value];
    id("qr").replaceChildren();
    const tpl = id("qr-" + pack.id + "-" + id("asset").value);
    if (tpl) id("qr").append(tpl.content.cloneNode(true));
    set("uri", quote || "SOL quote unavailable. Select USDT or USDC.");
    id("copy-uri").disabled = !quote;
    set("copy-status", "");
  }
  for (const name of ["pack", "asset"]) id(name).addEventListener("change", refreshQuote);
  set("wallet", config.wallet);
  refreshQuote();

  async function copy(value, status) {
    try { await navigator.clipboard.writeText(value); set(status, "Copied."); }
    catch { set(status, "Clipboard unavailable. Select and copy the text manually."); }
  }
  id("copy-wallet").onclick = () => copy(config.wallet, "copy-status");
  id("copy-uri").onclick = () => copy(selection().quotes[id("asset").value], "copy-status");
  id("copy-key").onclick = () => copy(id("key").textContent, "redeem-status");

  async function api(path, options) {
    const response = await fetch(path, { credentials: "omit", cache: "no-store", redirect: "error", ...options });
    let data;
    try { data = await response.json(); }
    catch { throw new Error("Unexpected API response (HTTP " + response.status + ")."); }
    if (!response.ok || data.ok === false) {
      throw new Error([data.code, data.error || data.message || "HTTP " + response.status].filter(Boolean).join(": "));
    }
    return data;
  }
  const mintPath = "/v1/preview/mint/";
  function row(parent, title, value) {
    const li = document.createElement("li");
    const strong = document.createElement("strong");
    strong.textContent = title + ": ";
    li.append(strong, document.createTextNode(String(value ?? "Not reported")));
    parent.append(li);
    return li;
  }
  function link(row, raw) {
    try {
      const url = new URL(raw);
      if (url.origin !== "https://www.sec.gov") return;
      const a = document.createElement("a");
      a.href = url.href;
      a.textContent = " EDGAR filing";
      a.rel = "noopener noreferrer";
      row.append(a);
    } catch {}
  }
  function describe(value) {
    if (!Array.isArray(value) || value.length === 0) return "None reported";
    return value.map(x => typeof x === "string" ? x : x.name || x.type || x.message || x.description || JSON.stringify(x)).join("; ");
  }
  let previewRequest = 0;
  async function preview(mint) {
    const n = ++previewRequest;
    id("preview-data").replaceChildren();
    if (config.mint && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
      set("preview-status", "Enter a valid Solana mint address."); return;
    }
    set("preview-status", "Loading live preview…");
    try {
      const data = await api(config.mint ? mintPath + encodeURIComponent(mint) : "/v1/preview");
      if (n !== previewRequest) return;
      const list = id("preview-data");
      if (config.mint) {
        row(list, "Program", data.program);
        row(list, "Risk score", data.riskScore);
        row(list, "Risk level", data.riskLevel);
        row(list, "Token-2022 extensions", describe(data.extensions ?? data.token2022Extensions));
        row(list, "Findings", describe(data.findings));
        set("preview-status", "Live mint preview");
      } else {
        const filings = Array.isArray(data.filings) ? data.filings : [];
        for (const f of filings) {
          const raised = typeof f.totalAmountSold === "number" ? new Intl.NumberFormat("en-US", {style:"currency",currency:"USD",maximumFractionDigits:0}).format(f.totalAmountSold) : "Not reported";
          const item = row(list, f.entityName ?? "Unnamed issuer", [raised, f.industryGroup ?? "Industry not reported", f.filingDate ?? "Date not reported", "CIK " + (f.cik ?? "not reported")].join(" • "));
          link(item, f.secUrl);
        }
        set("preview-status", filings.length ? "Recent operating-startup filings from SEC EDGAR" : "No matching filings returned.");
      }
    } catch (error) {
      if (n === previewRequest) set("preview-status", error.message);
    }
  }
  id("preview").addEventListener("submit", (event) => { event.preventDefault(); preview(id("mint")?.value.trim()); });
  for (const button of id("preview").querySelectorAll("[data-mint]")) button.onclick = () => {
    id("mint").value = button.dataset.mint; preview(button.dataset.mint);
  };
  if (id("receipt-sample")) {
    id("receipt-sample").onclick = async () => {
      const out = id("receipt-sample-out");
      set("receipt-sample-status", "Loading $2 Receipt Kit free sample…");
      out.hidden = true;
      try {
        const data = await api("/v1/payment-receipts/sample");
        out.textContent = JSON.stringify({
          sample_receipt: data.sample_receipt,
          schema_required_fields: data.schema?.required || [],
          paid_kit: data.paid_kit,
        }, null, 2);
        out.hidden = false;
        set("receipt-sample-status", "Loaded normalized receipt sample, JSON schema, and $2 Receipt Kit metadata.");
      } catch (error) {
        set("receipt-sample-status", error.message);
      }
    };
  }

  id("redeem").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (id("issue").disabled) return;
    const signature = id("signature").value.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
      set("redeem-status", "Enter a confirmed Solana transaction signature."); return;
    }
    id("issue").disabled = true;
    id("pack").disabled = true;
    set("redeem-status", "Verifying payment…");
    try {
      const data = await api("/v1/keys/redeem", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signature, [config.mint ? "pack" : "tier"]: selection().id }),
      });
      const key = data.apiKey;
      if (typeof key !== "string" || !/^[A-Za-z0-9_-]+$/.test(key)) throw new Error("No usable key was returned.");
      const record = config.mint ? (data.pack || {}) : data;
      set("key", key);
      set("balance", "Credits remaining: " + (record.callsRemaining ?? record.remainingCalls ?? record.remaining ?? "Not reported") +
        " • Expiry: " + (record.expiresAt ?? (record.expiresAt === null ? "No expiry" : "Not reported")));
      set("curl", "curl -H 'X-API-Key: " + key + "' '" + location.origin + config.paid + "'");
      set("mcp", JSON.stringify({ mcpServers: { [config.service]: {
        type: "streamable-http", url: location.origin + "/mcp", headers: { "X-API-Key": key },
      } } }, null, 2));
      id("issued").hidden = false;
      id("signature").value = "";
      set("redeem-status", "API key issued. Save it before leaving this page.");
    } catch (error) {
      set("redeem-status", error.message);
    } finally {
      id("issue").disabled = false; id("pack").disabled = false;
    }
  });
}

export function conversionPanel({ wallet, usdcMint, usdtMint, packs, mint = false, service, paid, usdcAtaInitialized = false }) {
  const usdcInit = Boolean(usdcAtaInitialized);
  const assetOptions = usdcInit
    ? '<option>USDC</option><option>USDT</option><option>SOL</option>'
    : '<option>USDT</option><option>USDC</option><option>SOL</option>';
  const ataNotice = usdcInit
    ? '<p>Canonical USDC and USDT token accounts are initialized on-chain (zero recipient ATA creation rent). Both USDC and USDT are active on x402 v2 and direct Solana Pay; SOL amounts are estimates based on the quoted exchange rate.</p>'
    : '<p>' + USDC_ATA_RENT_DISCLOSURE + ' This is separate from x402 availability (x402 uses USDT until the canonical USDC ATA is initialized). SOL amounts are estimates based on the quoted exchange rate.</p>';
  let templates = "";
  const config = { wallet, mint, service, paid, packs: packs.map(({id, name, usd, calls, sol}) => {
    const quotes = {
      USDC: solanaPayUri(wallet, usd, usdcMint), USDT: solanaPayUri(wallet, usd, usdtMint),
      SOL: sol ? solanaPayUri(wallet, sol) : null,
    };
    if (!/^[a-z0-9_]+$/.test(id)) throw new Error("Invalid pack identifier");
    for (const [asset, quote] of Object.entries(quotes)) if (quote) {
      templates += '<template id="wave6-qr-' + id + '-' + asset + '">' + qrSvg(quote) + '</template>';
    }
    return {id, name, usd, calls, quotes};
  }) };
  const serialized = JSON.stringify(config).replace(/</g, "\\u003c");
  return [
    '<style>#wave6-panel{margin:2rem 0}#wave6-panel fieldset{border:1px solid currentColor;border-radius:.5rem;padding:1rem;margin:1rem 0;min-width:0}#wave6-panel input,#wave6-panel select,#wave6-panel button{font:inherit;margin:.25rem;padding:.4rem}#wave6-panel input{width:min(30rem,95%)}#wave6-panel code{overflow-wrap:anywhere}#wave6-qr svg{display:block;width:min(16rem,100%);height:auto;background:white;margin:.75rem 0}</style>',
    '<section id="wave6-panel"><h2>Try it live, then get an API key</h2>',
    '<form id="wave6-preview" action="/"><fieldset><legend>Live free preview</legend>',
    mint ? '<label>Mint <input id="wave6-mint" autocomplete="off" spellcheck="false" maxlength="44"></label><button type="button" data-mint="2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo">PYUSD</button><button type="button" data-mint="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v">USDC</button>' : '',
    '<button type="submit">Run live preview</button>',
    mint ? ' <button type="button" id="wave6-receipt-sample">Preview $2 Receipt Kit Sample</button>' : '',
    '<p id="wave6-preview-status" role="status"></p><ul id="wave6-preview-data"></ul>',
    mint ? '<p id="wave6-receipt-sample-status" role="status"></p><pre id="wave6-receipt-sample-out" hidden></pre>' : '',
    '</fieldset></form>',
    '<fieldset><legend>1. Select a credit pack and pay on Solana mainnet</legend><label>Credit pack <select id="wave6-pack"></select></label><label>Asset <select id="wave6-asset">' + assetOptions + '</select></label>',
    ataNotice,
    '<p>Wallet: <code id="wave6-wallet"></code> <button type="button" id="wave6-copy-wallet">Copy wallet address</button></p>',
    '<div id="wave6-qr"></div><p><code id="wave6-uri"></code> <button type="button" id="wave6-copy-uri">Copy Solana Pay URI</button></p><p id="wave6-copy-status" role="status"></p>',
    templates, '</fieldset>',
    '<form id="wave6-redeem" action="/v1/keys/redeem" method="post" autocomplete="off"><fieldset><legend>2. Redeem confirmed payment</legend><label>Transaction signature <input id="wave6-signature" required maxlength="88" spellcheck="false"></label><button id="wave6-issue" type="submit">Verify Payment &amp; Issue API Key</button><p id="wave6-redeem-status" role="status"></p>',
    '<div id="wave6-issued" hidden><p><strong>X-API-Key:</strong> <code id="wave6-key"></code> <button type="button" id="wave6-copy-key">Copy key</button></p><p id="wave6-balance"></p><p>curl:</p><pre id="wave6-curl"></pre><p>MCP client JSON:</p><pre id="wave6-mcp"></pre></div>',
    '</fieldset></form><noscript>Enable JavaScript to run the interactive preview or redeem a key here.</noscript></section>',
    '<script>(' + bindConversion.toString() + ')(' + serialized + ');</script>',
  ].join("");
}
