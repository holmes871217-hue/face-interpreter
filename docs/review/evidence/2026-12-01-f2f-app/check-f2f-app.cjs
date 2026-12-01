// Layout check of the real app's 마주보기 screen (bench build, `vite preview`), using its demo states (?f2f=<state>,
// example text only). Per half: text overlapping the talk button, text clipped in its area, horizontal overflow;
// also page errors and requests to other origins. Run: node check-f2f-app.cjs <base-url> <out-dir>
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const [base = 'http://localhost:4179/', out = '.'] = process.argv.slice(2);
const VIEWPORTS = [[320, 560], [360, 640], [384, 824]];
const STATES = ['idle', 'a-listen', 'a-translate', 'a-play', 'b-listen', 'b-play', 'b-retry', 'not-ready'];
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  const rows = []; let bad = 0;
  for (const [w, h] of VIEWPORTS) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, serviceWorkers: 'block' });
    const p = await ctx.newPage();
    const errors = [], foreign = [];
    p.on('pageerror', e => errors.push(e.message));
    p.on('request', r => { if (!r.url().startsWith(base) && !r.url().startsWith('data:')) foreign.push(r.url()); });
    for (const st of STATES) {
      await p.goto(base + `?f2f=${st}`);
      await p.waitForSelector('.f2f-half');
      const r = await p.evaluate(() => {
        const box = el => el.getBoundingClientRect();
        const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        const issues = [];
        for (const half of document.querySelectorAll('.f2f-half')) {
          const side = half.classList.contains('a') ? 'A(아래)' : 'B(위·180°)';
          const btn = half.querySelector('.f2f-talk'), hb = box(half), bb = box(btn);
          for (const el of half.querySelectorAll('.f2f-who, .f2f-big, .f2f-small, .f2f-play')) {
            const eb = box(el), name = el.className.split(' ')[0];
            if (hit(eb, bb)) issues.push(`${side} ${name}↔버튼 겹침`);
            if (eb.top < hb.top - 0.5 || eb.bottom > hb.bottom + 0.5) issues.push(`${side} ${name} 절반 밖`);
            if (el.scrollWidth > el.clientWidth + 1) issues.push(`${side} ${name} 가로 넘침`);
          }
          const main = half.querySelector('.f2f-main');
          if (main.scrollHeight > main.clientHeight + 1) issues.push(`${side} 본문 잘림(${main.scrollHeight}>${main.clientHeight})`);
          if (bb.top < hb.top - 0.5 || bb.bottom > hb.bottom + 0.5) issues.push(`${side} 버튼이 절반 밖`);
        }
        const strip = document.querySelector('.f2f-strip');
        if (strip.scrollWidth > strip.clientWidth + 1) issues.push('가운데 줄 가로 넘침');
        if (document.documentElement.scrollWidth > innerWidth) issues.push('페이지 가로 넘침');
        const f = box(document.querySelector('.f2f'));
        if (f.bottom > innerHeight + 0.5 || f.right > innerWidth + 0.5) issues.push('화면 밖으로 넘침');
        return { issues, talk: [...document.querySelectorAll('.f2f-talk')].map(t => Math.round(box(t).height)) };
      });
      const shot = `${w}x${h}-${st}.png`;
      await p.screenshot({ path: path.join(out, shot) });
      if (r.issues.length) bad++;
      rows.push({ vp: `${w}×${h}`, state: st, ...r, shot });
    }
    rows.push({ vp: `${w}×${h}`, state: '(전체)', pageErrors: errors, foreignRequests: foreign });
    if (errors.length || foreign.length) bad++;
    await ctx.close();
  }
  await b.close();
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(rows, null, 1));
  for (const r of rows) console.log(r.state === '(전체)'
    ? `${r.vp.padEnd(8)} 페이지 오류 ${r.pageErrors.length} · 다른 출처 요청 ${r.foreignRequests.length}`
    : `${r.vp.padEnd(8)} ${r.state.padEnd(12)} ${r.issues.length ? '✗ ' + r.issues.join(', ') : '✓'}  (버튼 ${r.talk.join('/')}px)`);
  console.log(`문제 ${bad}`);
  process.exitCode = bad ? 1 : 0;
})();
