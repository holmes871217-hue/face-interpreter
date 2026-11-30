// Local production preview (vite preview, localhost only): first-visit service worker, cross-origin isolation after one
// reload, same-origin paths the diagnostic needs, CSP, and the diagnostic UI entry. No external address is opened.
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-'));          // fresh profile = first visit
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
  const p = ctx.pages()[0] || await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const base = 'http://localhost:4173/';
  const first = await p.goto(base, { waitUntil: 'load' });
  const r = { firstDocHeaders: { coop: first.headers()['cross-origin-opener-policy'] ?? null, coep: first.headers()['cross-origin-embedder-policy'] ?? null } };
  r.first = await p.evaluate(async () => ({ isolated: crossOriginIsolated, sw: !!navigator.serviceWorker,
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? null }));
  await p.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready, null, { timeout: 30000 });
  await p.waitForTimeout(1500);
  await p.reload({ waitUntil: 'load' });                                 // the step the owner does once
  await p.waitForTimeout(1500);
  r.afterReload = await p.evaluate(async () => {
    const st = async (u, init) => { try { const x = await fetch(u, init); return { status: x.status, type: x.headers.get('content-type'), coep: x.headers.get('cross-origin-embedder-policy') }; } catch (e) { return { error: String(e) }; } };
    const refs = await fetch('./diag/refs.json', { cache: 'no-cache' }).then(x => x.json());
    return {
      isolated: crossOriginIsolated,
      controlled: !!navigator.serviceWorker.controller,
      swScope: (await navigator.serviceWorker.getRegistration())?.scope ?? null,
      refs: { where: refs.where, engine: refs.engine, cases: Object.fromEntries(Object.entries(refs.cases).map(([k, v]) => [k, v.events.length])) },
      engineJs: await st('./zonos3-engine/engine.js'),
      workerJs: await st('./zonos3-engine/worker.js'),
      ortWasm: await st('./ort/ort-wasm-simd-threaded.asyncify.wasm'),
      version: await fetch('./version.json', { cache: 'no-cache' }).then(x => x.json()).catch(e => String(e)),
      blockedExternal: await st('https://example.com/'),                // must be refused by the SW / CSP
      buttons: [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /계산 비교 진단|원클릭|결과 복사/.test(t)),
    };
  });
  // the diagnostic button lives in the TTS tab
  await p.getByRole('button', { name: '합성·음성', exact: true }).click();
  r.diagButton = await p.getByRole('button', { name: /계산 비교 진단/ }).count();
  r.errors = errors;
  console.log(JSON.stringify(r, null, 1));
  await ctx.close();
  fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
