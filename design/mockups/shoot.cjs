// Screenshots of the mockup page, one PNG per screen row (3 concepts side by side) plus the header.
// Run: node design/mockups/shoot.cjs   (uses the pre-installed Playwright Chromium; no network)
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2 });
  await p.goto('file://' + path.join(__dirname, 'index.html'));
  const out = path.join(__dirname, 'shots');
  await p.locator('header.page').screenshot({ path: path.join(out, '00-legend.png') });
  const rows = await p.$$eval('.row-title', els => els.map(e => e.id.slice(4)));
  for (const [i, s] of rows.entries()) {
    const box = await p.evaluate(id => {
      const t = document.getElementById('row-' + id), g = t.nextElementSibling;
      const a = t.getBoundingClientRect(), c = g.getBoundingClientRect();
      return { x: 0, y: a.top + scrollY - 4, width: 1180, height: c.bottom - a.top + 16 };
    }, s);
    await p.screenshot({ path: path.join(out, `${String(i + 1).padStart(2, '0')}-${s}.png`), clip: box, fullPage: true });
  }
  await b.close();
  console.log('ok', rows.length + 1);
})();
