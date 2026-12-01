// Local production preview (vite preview, localhost only): first-visit service worker, cross-origin isolation after one
// reload, same-origin paths the diagnostic needs, CSP, and the diagnostic UI entry. No external address is opened
// (the one external request is a CSP check that must be refused).
// Exit code: 0 = every required condition holds, 1 = at least one failed (each printed as PASS/FAIL), 2 = script error.
// Usage: node preview_check.cjs [--base http://localhost:4173/] [--refs ./diag/refs.json]
//   --refs <path>  path of the reference file to require (pass a missing path to check that a failure is reported)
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
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const base = arg('--base', 'http://localhost:4173/');
  const refsPath = arg('--refs', './diag/refs.json');
  const first = await p.goto(base, { waitUntil: 'load' });
  const r = { firstDocHeaders: { coop: first.headers()['cross-origin-opener-policy'] ?? null, coep: first.headers()['cross-origin-embedder-policy'] ?? null } };
  r.first = await p.evaluate(async () => ({ isolated: crossOriginIsolated, sw: !!navigator.serviceWorker,
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? null }));
  await p.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready, null, { timeout: 30000 });
  await p.waitForTimeout(1500);
  await p.reload({ waitUntil: 'load' });                                 // the step the owner does once
  await p.waitForTimeout(1500);
  r.afterReload = await p.evaluate(async (refsPath) => {
    const st = async (u, init) => { try { const x = await fetch(u, init); return { status: x.status, type: x.headers.get('content-type'), coep: x.headers.get('cross-origin-embedder-policy') }; } catch (e) { return { error: String(e) }; } };
    const refsRes = await fetch(refsPath, { cache: 'no-cache' });
    const refs = refsRes.ok ? await refsRes.json().catch(() => null) : null;
    return {
      isolated: crossOriginIsolated,
      controlled: !!navigator.serviceWorker.controller,
      swScope: (await navigator.serviceWorker.getRegistration())?.scope ?? null,
      refs: refs && refs.cases ? { status: refsRes.status, type: refsRes.headers.get('content-type'), where: refs.where, engine: refs.engine, cases: Object.fromEntries(Object.entries(refs.cases).map(([k, v]) => [k, v.events.length])) } : { status: refsRes.status, type: refsRes.headers.get('content-type') },
      engineJs: await st('./zonos3-engine/engine.js'),
      workerJs: await st('./zonos3-engine/worker.js'),
      ortWasm: await st('./ort/ort-wasm-simd-threaded.asyncify.wasm'),
      version: await fetch('./version.json', { cache: 'no-cache' }).then(x => x.json()).catch(e => String(e)),
      blockedExternal: await st('https://example.com/'),                // must be refused by the SW / CSP
      buttons: [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /계산 비교 진단|원클릭|결과 복사/.test(t)),
    };
  }, refsPath);
  // the diagnostic button lives in the TTS tab
  await p.getByRole('button', { name: '합성·음성', exact: true }).click();
  r.diagButton = await p.getByRole('button', { name: /계산 비교 진단/ }).count();
  r.errors = errors;
  console.log(JSON.stringify(r, null, 1));
  await ctx.close();
  fs.rmSync(dir, { recursive: true, force: true });

  // required conditions (the device test depends on every one of them)
  const a = r.afterReload;
  // status alone is not enough: the preview server answers a missing path with index.html and HTTP 200
  const ok = (x, type) => !!x && x.status === 200 && type.test(x.type ?? '');
  const unexpected = errors.filter(e => !/example\.com/.test(e));   // the deliberate CSP check logs two expected errors
  const EXPECTED_CASES = ['en-savannah', 'zh-meilin', 'ko-seoyeon'];
  const checks = [
    ['isolated after one reload', a.isolated === true],
    ['page controlled by the service worker', a.controlled === true],
    ['service worker scope is the site root', a.swScope === new URL(base).href],
    ['reference file is JSON (HTTP 200, application/json)', ok(a.refs, /json/)],
    ['reference has the 3 fixed cases, each non-empty', !!a.refs.cases && EXPECTED_CASES.every(k => a.refs.cases[k] > 0) && Object.keys(a.refs.cases).length === 3],
    ['engine.js is JavaScript (200)', ok(a.engineJs, /javascript/)],
    ['worker.js is JavaScript (200)', ok(a.workerJs, /javascript/)],
    ['ORT WASM is WebAssembly (200)', ok(a.ortWasm, /wasm/)],
    ['external request refused (CSP)', !!a.blockedExternal.error],
    ['diagnostic button present in the TTS tab', r.diagButton === 1],
    ['no unexpected page errors', unexpected.length === 0],
  ];
  for (const [name, pass] of checks) console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
  const failed = checks.filter(c => !c[1]).length;
  console.log(failed ? `RESULT: FAIL (${failed}/${checks.length})` : `RESULT: PASS (${checks.length}/${checks.length})`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('SCRIPT ERROR', e.message); process.exit(2); });
