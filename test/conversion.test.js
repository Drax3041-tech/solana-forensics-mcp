import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import jsQR from "jsqr";
import { qrSvg, solanaPayUri } from "../src/conversion.js";
import { renderLandingPage } from "../src/discovery.js";
const forensics = true;
const base = "https://test.example";
const wallet = "CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt";
const mints = ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", null];
test("landing retains Glama and renders standalone checkout and preview controls", async () => {
 const html = forensics ? renderLandingPage(base, {config:(await import("../src/config.js")).getConfig({}), facilitatorInfo:{name:"test",url:base,feePayer:wallet}, usdcAtaInitialized:false, solPriceUsd:150}) : renderLandingPage(base, {}, {solUsdPrice:150});
 assert.ok(html.includes("glama.ai/mcp/connectors/"));
 for (const id of ["preview","pack","asset","copy-wallet","copy-uri","copy-key","redeem","signature","qr"]) assert.ok(html.includes('id="wave6-'+id+'"'),id);
 assert.match(html, /action="\/v1\/keys\/redeem"/);
 assert.match(html, /<template id="wave6-qr-starter-USDT"><svg/);
 assert.match(html, /<template id="wave6-qr-receipt_kit-USDT"><svg/);
 assert.ok(html.includes('id="wave6-receipt-sample"'));
 assert.ok(html.includes("Preview $2 Receipt Kit Sample"));
 assert.ok(html.includes("~0.00149 SOL refundable token-account rent funded by sender plus network fees"));
 assert.doesNotMatch(html, /Phantom|Solflare/i);
 const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
 assert.equal(scripts.length,1);
 assert.doesNotThrow(() => new vm.Script(scripts[0][1]));
 assert.doesNotMatch(html, /<script[^>]+src=/i);
});
test("landing puts USDC first and omits uninitialized rent warning when USDC ATA is initialized", async () => {
 const html = renderLandingPage(base, {config:(await import("../src/config.js")).getConfig({}), facilitatorInfo:{name:"test",url:base,feePayer:wallet}, usdcAtaInitialized:true, solPriceUsd:150});
 assert.ok(html.includes('<select id="wave6-asset"><option>USDC</option><option>USDT</option><option>SOL</option></select>'));
 assert.ok(html.includes("Canonical USDC and USDT token accounts are initialized on-chain (zero recipient ATA creation rent)."));
 assert.ok(!html.includes("0.00149 SOL"));
 assert.ok(!html.includes("x402 uses USDT until"));
});
test("independent decoder recovers exact stablecoin and native SOL URIs from SVG", () => {
 for (const mint of mints){
  const value = solanaPayUri(wallet,mint?"15.00":"0.100000001",mint);
  const svg = qrSvg(value);
  const dim = Number(/viewBox="0 0 (\d+) \d+"/.exec(svg)[1]);
  const image = new Uint8ClampedArray(dim*dim*4).fill(255);
  const cells=[...svg.matchAll(/M(\d+),(\d+)l4,0 0,4 -4,0 0,-4z/g)];
  assert.ok(cells.length>100);
  for(const [,x,y] of cells) for(let i=0;i<4;i++) for(let j=0;j<4;j++){
   const p=(dim*(Number(y)+i)+Number(x)+j)*4; image[p]=image[p+1]=image[p+2]=0;
  }
  assert.equal(jsQR(image,dim,dim,{inversionAttempts:"dontInvert"})?.data,value);
 }
});
