const { chromium } = require('playwright');
(async () => {
  const ctx = await chromium.launchPersistentContext(__dirname + '/profile', { headless: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
  const p = ctx.pages()[0] || await ctx.newPage();
  await p.goto('http://localhost:4173/?engine=fixed', { waitUntil: 'load' });
  await p.waitForTimeout(1500);
  const r = await p.evaluate(async () => {
    const D = await import('/src/lib/diag.ts'); const tts = await import('/src/lib/tts.ts');
    await tts.loadTts(() => {});
    await tts.engineDiag(true);
    let refused = null;
    try { await tts.synthesize('안녕하세요.', 'ko', { kind: 'auto' }, { play: false }); refused = false; } catch (e) { refused = String(e); }
    const ev = await tts.engineDiag(false);
    let after = null;
    try { await tts.synthesize('네.', 'ko', { kind: 'auto' }, { play: false, laci: false }); after = 'ok'; } catch (e) { after = String(e); }
    return { refused, eventsWhileRefused: ev.length, afterOff: after, cases: D.DIAG_CASES.map(c => c.id) };
  });
  console.log(JSON.stringify(r));
  await ctx.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
