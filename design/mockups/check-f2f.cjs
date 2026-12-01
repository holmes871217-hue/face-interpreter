// Layout check for face-to-face.html: every state × viewport in full-screen mode (?state=<id>&full=1).
// Reports, per half: text block (.big/.orig/.play) overlapping the talk button, text spilling out of its area,
// pieces cut off by the phone edge, and horizontal overflow of the page. Exit code 1 if anything is found.
// Run: node design/mockups/check-f2f.cjs [out-dir]   (pre-installed Playwright Chromium, local file, no network)
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const VIEWPORTS = [[320, 560], [360, 640], [384, 824]];
const STATES = ['idle', 'a-listen', 'a-translate', 'a-play', 'b-listen', 'b-play', 'b-retry'];
const out = process.argv[2] || path.join(require('os').tmpdir(), 'f2f-check');
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  const rows = [];
  for (const [w, h] of VIEWPORTS) {
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
    p.on('pageerror', e => { console.error('pageerror', e.message); process.exitCode = 1; });
    for (const st of STATES) {
      await p.goto('file://' + path.join(__dirname, 'face-to-face.html') + `?state=${st}&full=1`);
      const r = await p.evaluate(() => {
        const box = el => el.getBoundingClientRect();
        const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        const vw = innerWidth, vh = innerHeight, issues = [];
        const phone = box(document.querySelector('.phone'));
        for (const half of document.querySelectorAll('.half')) {
          const side = half.classList.contains('a') ? 'A(아래)' : 'B(위·180°)';
          const btn = half.querySelector('.talk'), hb = box(half), bb = box(btn);
          const parts = [...half.querySelectorAll('.who, .big, .orig, .play')];
          for (const el of parts) {
            const eb = box(el), name = el.className.split(' ')[0];
            if (el !== btn && hit(eb, bb)) issues.push(`${side} ${name}↔버튼 겹침`);
            if (eb.top < hb.top - 0.5 || eb.bottom > hb.bottom + 0.5) issues.push(`${side} ${name} 절반 밖으로 넘침`);
            if (el.scrollWidth > el.clientWidth + 1) issues.push(`${side} ${name} 가로 넘침`);
          }
          if (bb.top < hb.top - 0.5 || bb.bottom > hb.bottom + 0.5) issues.push(`${side} 버튼이 절반 밖`);
          const main = half.querySelector('.main');
          if (main.scrollHeight > main.clientHeight + 1) issues.push(`${side} 본문이 영역보다 큼(${main.scrollHeight}>${main.clientHeight})`);
        }
        const strip = box(document.querySelector('.strip'));
        if (document.querySelector('.strip').scrollWidth > document.querySelector('.strip').clientWidth + 1) issues.push('가운데 줄 가로 넘침');
        if (document.documentElement.scrollWidth > vw) issues.push(`페이지 가로 넘침(${document.documentElement.scrollWidth}>${vw})`);
        if (phone.bottom > vh + 0.5) issues.push('화면 아래 넘침');
        const talks = [...document.querySelectorAll('.talk')].map(t => Math.round(box(t).height));
        return { issues, talks, strip: Math.round(strip.height) };
      });
      const shot = `${w}x${h}-${st}.png`;
      await p.screenshot({ path: path.join(out, shot) });
      rows.push({ vp: `${w}×${h}`, state: st, ...r, shot });
      if (r.issues.length) process.exitCode = 1;
    }
    await p.close();
  }
  await b.close();
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(rows, null, 1));
  for (const r of rows) console.log(`${r.vp.padEnd(8)} ${r.state.padEnd(12)} ${r.issues.length ? '✗ ' + r.issues.join(', ') : '✓'}  (버튼 ${r.talks.join('/')}px)`);
  console.log(`문제 있는 경우 ${rows.filter(r => r.issues.length).length}/${rows.length}`);
})();
