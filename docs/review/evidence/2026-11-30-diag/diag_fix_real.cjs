// Real engine (dev server, SwiftShader): after the PR #5 fixes, (1) lock refuses/recovers, (2) a diagnostic run still
// matches the committed reference, (3) diag cannot start while an ordinary synthesis is streaming.
const { chromium } = require('playwright');
(async () => {
  const ctx = await chromium.launchPersistentContext(__dirname + '/profile', { headless: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', e => console.log('[pageerror]', e.message));
  await p.goto('http://localhost:4173/?engine=fixed', { waitUntil: 'load' });
  await p.waitForTimeout(1500);
  const r = await p.evaluate(async () => {
    const D = await import('/src/lib/diag.ts'); const tts = await import('/src/lib/tts.ts');
    await tts.loadTts(() => {});
    const out = {};
    await tts.engineDiag(true);
    try { await tts.synthesize('안녕하세요.', 'ko', { kind: 'auto' }, { play: false }); out.refusedWhileTracing = false; } catch (e) { out.refusedWhileTracing = String(e).slice(0, 40); }
    out.events = (await tts.engineDiag(false)).length;
    out.activeAfterOff = tts.diagIsActive();
    // ordinary synthesis streaming -> diagnostic must refuse
    const running = tts.synthesize('네, 알겠습니다.', 'ko', { kind: 'auto' }, { play: false, laci: false });
    await new Promise(r => setTimeout(r, 50));
    try { await D.runDiagCase('ko-seoyeon'); out.diagDuringSynth = 'started'; } catch (e) { out.diagDuringSynth = String(e).slice(0, 40); }
    await running;
    out.activeAfterRefusal = tts.diagIsActive();
    // the real diagnostic still matches the committed reference
    const ref = await D.loadReference();
    const t = await D.runDiagCase('ko-seoyeon');
    out.koVsRef = D.describe(D.compareTraces(ref.cases['ko-seoyeon'].events, D.compactTrace(t.events)));
    out.activeAtEnd = tts.diagIsActive();
    return out;
  });
  console.log(JSON.stringify(r));
  await ctx.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
