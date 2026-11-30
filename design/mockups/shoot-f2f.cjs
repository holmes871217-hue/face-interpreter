// Screenshots of face-to-face.html: one PNG per state (Galaxy portrait frame) and one sheet with all states.
// Run: node design/mockups/shoot-f2f.cjs   (pre-installed Playwright Chromium, no network)
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: 2 });
  p.on('pageerror', e => { console.error('pageerror', e.message); process.exitCode = 1; });
  await p.goto('file://' + path.join(__dirname, 'face-to-face.html'));
  const out = path.join(__dirname, 'shots');
  const ids = await p.$$eval('.cell', els => els.map(e => e.dataset.state));
  for (const [i, id] of ids.entries()) await p.locator(`.cell[data-state="${id}"]`).screenshot({ path: path.join(out, `f2f-${i + 1}-${id}.png`) });
  await p.screenshot({ path: path.join(out, 'f2f-all.png'), fullPage: true });
  await b.close();
  console.log('ok', ids.length);
})();
