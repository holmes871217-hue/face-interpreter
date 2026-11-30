// Reproduce the Galaxy en/zh one-tap takes in the container: same sentence, voices and seeds as the phone
// (seed 1234 + 7919*i, LACI on, frame cap), 4 attempts each, with the on-device content check.
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = __dirname + '/samples';
(async () => {
  const ctx = await chromium.launchPersistentContext(__dirname + '/profile', { headless: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', e => console.log('[pageerror]', e.message));
  p.on('console', m => { const t = m.text(); if (t.startsWith('[repro]')) console.log(t); });
  await p.goto('http://localhost:4173/', { waitUntil: 'load' });
  await p.waitForTimeout(3000);
  await p.exposeFunction('saveWav', (name, b64) => fs.writeFileSync(`${OUT}/${name}.wav`, Buffer.from(b64, 'base64')));
  const plan = [['en', 'default_de4d191ca7574982', 'Savannah'], ['en', 'default_b7a257a5b1478493', 'Seoyeon'],
                ['zh', 'default_eaee7325255d4783', 'Meilin'], ['zh', 'default_b7a257a5b1478493', 'Seoyeon']];
  const rows = await p.evaluate(async (plan) => {
    const tts = await import('/src/lib/tts.ts');
    const iq = await import('/src/lib/intelligibility.ts');
    const audio = await import('/src/lib/audio.ts');
    const { SENTENCES } = await import('/src/data/sentences.ts');
    const t0 = performance.now();
    await tts.loadTts(() => {}, undefined, s => console.log('[repro] stage ' + s));
    console.log(`[repro] engine ${((performance.now() - t0) / 1000).toFixed(0)}s`);
    for (const l of ['en', 'zh']) await iq.ensureChecker(l);
    const out = [];
    for (const [lang, id, name] of plan) {
      const text = SENTENCES[4][lang];
      for (let i = 0; i < 4; i++) {
        const seed = 1234 + i * 7919;
        const r = await tts.synthesize(text, lang, { kind: 'default', id }, { play: false, keepPcm: true, laci: true, seed });
        const prob = tts.takeProblem(r, text, lang);
        const h = await iq.checkTake(r.pcm, text, lang);
        const row = { lang, voice: name, attempt: i + 1, seed, sec: +r.audioSec.toFixed(2), db: Math.round(r.rmsDb), capped: r.capped,
          totalS: +(r.totalMs / 1000).toFixed(1), problem: prob, cer: +h.cer.toFixed(2), heard: h.text };
        console.log('[repro] ' + JSON.stringify(row));
        const wav = audio.encodeWav(r.pcm, tts.SAMPLE_RATE);
        const u8 = new Uint8Array(wav instanceof Blob ? await wav.arrayBuffer() : wav.buffer ?? wav);
        let s = ''; for (let k = 0; k < u8.length; k += 0x8000) s += String.fromCharCode(...u8.subarray(k, k + 0x8000));
        await window.saveWav(`${lang}_${name}_try${i + 1}_seed${seed}`, btoa(s));
        out.push(row);
      }
    }
    return out;
  }, plan);
  fs.writeFileSync(OUT + '/results.json', JSON.stringify(rows, null, 1));
  console.log('DONE');
  await ctx.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
