// Dev-server checks for the diagnostic (patch 0002 + bench/src/lib/diag.ts). Codec plan fixed in both engines.
// 1) diag-off output of the new engine == old engine (byte-identical PCM)  2) diag-on PCM == diag-off PCM
// 3) same input+seed twice -> traces identical (reference build)  4) forced differences are located correctly.
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.argv[2];
const REFS = process.argv[3];
const log = (...a) => console.log('[diag-test]', ...a);
(async () => {
  const ctx = await chromium.launchPersistentContext(__dirname + '/profile', { headless: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
  const results = {};
  const raw = `async (m, lang, voice, seed) => {
    const tts = await import('/src/lib/tts.ts'); const { CODES } = await import('/src/data/languages.ts');
    const { SENTENCES } = await import('/src/data/sentences.ts'); const text = SENTENCES[4][lang];
    const body = { text, language: CODES.zonos[lang], stream: true, format: 'pcm', seed, speaker_mode: 'embedding',
      max_tokens: tts.frameCap(text, lang), laci: true, speaker_embedding_id: voice };
    const r = await m.localFetch('/v2/generate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-tts-session-id': 'diagtest' }, body: JSON.stringify(body) });
    const buf = await r.arrayBuffer();
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
    return { status: r.status, samples: buf.byteLength / 4, sha: h.slice(0, 16) };
  }`;
  const CASES = [['en', 'default_de4d191ca7574982'], ['zh', 'default_eaee7325255d4783']];

  // steps 1-2 measured in the first run (diag_test_part1.log): old engine and new engine with diagnostics off
  results.old = { en: { status: 200, samples: 185220, sha: 'c96f5f795398fb3e' }, zh: { status: 200, samples: 152880, sha: 'd4fabbaf2afc423f' } };
  const OFF = { en: { status: 200, samples: 185220, sha: 'c96f5f795398fb3e' }, zh: { status: 200, samples: 152880, sha: 'd4fabbaf2afc423f' } };
  // ---- new engine ----
  const p = await ctx.newPage();
  p.on('pageerror', e => log('pageerror(new)', e.message));
  p.on('console', m => { const t = m.text(); if (t.startsWith('[diag-test]')) log(t.slice(12)); });
  await p.exposeFunction('saveFile', (path, text) => fs.writeFileSync(path, text));
  await p.goto('http://localhost:4173/?engine=fixed', { waitUntil: 'load' });
  await p.waitForTimeout(2000);
  const r = await p.evaluate(async ([rawSrc, CASES, REFS, OFF]) => {
    const say = (...a) => console.log('[diag-test]', ...a);
    const raw = eval(rawSrc);
    const D = await import('/src/lib/diag.ts');
    const tts = await import('/src/lib/tts.ts');
    await tts.loadTts(() => {});
    const m = await import(new URL('./zonos3-engine/engine.js', document.baseURI).href);
    const sha = async pcm => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Float32Array(pcm).buffer))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    const res = { off: {}, onSha: {}, ref: null, rerun: {}, seed: null, crafted: {} };
    Object.assign(res.off, OFF);
    // reference = first diag-on run of every case; diag-on PCM kept to compare with diag-off
    const cases = {};
    const first = {};
    for (const c of D.DIAG_CASES) {
      const t = await D.runDiagCase(c.id, { keepPcm: true });
      first[c.id] = t.events;
      cases[c.id] = { events: D.compactTrace(t.events), audioSec: t.audioSec };
      res.onSha[c.id] = { sha: await sha(t.pcm), samples: t.pcm.length, events: t.events.length,
        frames: t.events.filter(e => e.k === 'f').length, prefills: t.events.filter(e => e.k === 'p').length };
      say('diag-on', c.id, JSON.stringify(res.onSha[c.id]));
    }
    const refs = { made: new Date().toISOString(), engine: 'ZONOS3 a50e141 + patch 0001 + 0002', where: '개발 서버(SwiftShader WebGPU, Chromium 158)', cases };
    await window.saveFile(REFS, JSON.stringify(refs));
    res.ref = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, { events: v.events.length, audioSec: v.audioSec }]));
    // same input + seed again: no difference expected
    for (const c of D.DIAG_CASES) {
      const t = await D.runDiagCase(c.id);
      res.rerun[c.id] = { vsRef: D.compareTraces(cases[c.id].events, D.compactTrace(t.events)), vsFirstRaw: D.compareTraces(first[c.id], t.events) };
      say('rerun', c.id, D.describe(res.rerun[c.id].vsRef), '| raw:', D.describe(res.rerun[c.id].vsFirstRaw));
    }
    // a real difference: another seed
    const t2 = await D.runDiagCase('en-savannah', { seed: 1235 });
    const firstFrame = cases['en-savannah'].events.findIndex(e => e.k === 'f') + 1;
    res.seed = { cmp: D.compareTraces(cases['en-savannah'].events, D.compactTrace(t2.events)), firstFrameStage: firstFrame };
    say('seed 1235 vs ref', D.describe(res.seed.cmp), '| first frame stage', firstFrame);
    // crafted differences on a copy of the reference
    const base = cases['en-savannah'].events;
    const clone = () => JSON.parse(JSON.stringify(base));
    const fIdx = base.map((e, i) => e.k === 'f' ? i : -1).filter(i => i >= 0);
    const k = fIdx[10];
    let x = clone(); x[k].ids[3] += 1; res.crafted.ids = { expectStage: k + 1, expectCb: 3, got: D.compareTraces(base, x) };
    x = clone(); x[0].ids ^= 1; res.crafted.prefill = { expectStage: 1, got: D.compareTraces(base, x) };
    x = clone(); x.pop(); res.crafted.length = { expectStage: base.length, got: D.compareTraces(base, x) };
    x = clone(); x[fIdx[5]].top[1] += 0.5; res.crafted.drift = { expectSame: true, expectDriftStage: fIdx[5] + 1, got: D.compareTraces(base, x) };
    const pk = fIdx.find(i => base[i].probe >= 0);
    x = clone(); if (pk !== undefined) { x[pk].probe += 1; res.crafted.probe = { expectStage: pk + 1, got: D.compareTraces(base, x) }; }
    return res;
  }, [raw, CASES, REFS, OFF]);
  results.new = r;
  // verdicts
  const v = {};
  for (const [lang] of CASES) v[`off_equals_old_${lang}`] = results.old[lang].sha === r.off[lang].sha;
  v.on_equals_off_en = r.onSha['en-savannah'].sha === r.off.en.sha;
  v.on_equals_off_zh = r.onSha['zh-meilin'].sha === r.off.zh.sha;
  for (const id of Object.keys(r.rerun)) { v[`rerun_same_${id}`] = r.rerun[id].vsRef.same; v[`rerun_raw_same_${id}`] = r.rerun[id].vsFirstRaw.same; }
  v.seed_detected = !r.seed.cmp.same && r.seed.cmp.kind === 'ids';
  const c = r.crafted;
  v.crafted_ids = c.ids.got.stage === c.ids.expectStage && c.ids.got.kind === 'ids' && c.ids.got.codebook === 3;
  v.crafted_prefill = c.prefill.got.stage === 1 && c.prefill.got.kind === 'prefill';
  v.crafted_length = c.length.got.stage === c.length.expectStage && c.length.got.kind === 'length';
  v.crafted_drift = c.drift.got.same && c.drift.got.driftStage === c.drift.expectDriftStage;
  if (c.probe) v.crafted_probe = c.probe.got.stage === c.probe.expectStage && c.probe.got.kind === 'probe';
  results.verdicts = v;
  fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
  log('VERDICTS', JSON.stringify(v));
  log('DONE');
  await ctx.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
