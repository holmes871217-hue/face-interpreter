// End-to-end: TTS tab -> "🔬 계산 비교 진단" -> wait -> "📋 결과 복사" -> print the report (dev server, fixed codec plan).
const { chromium } = require('playwright');
(async () => {
  const ctx = await chromium.launchPersistentContext(__dirname + '/profile', { headless: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'], viewport: { width: 384, height: 824 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost:4173' });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', e => console.log('[pageerror]', e.message));
  await p.goto('http://localhost:4173/?engine=fixed', { waitUntil: 'load' });
  await p.waitForTimeout(2000);
  await p.getByRole('button', { name: '합성·음성', exact: true }).click();
  const page_btn = p.getByRole('button', { name: /계산 비교 진단/ });
  await page_btn.click();
  await p.waitForTimeout(3000);
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some(b => /계산 비교 진단/.test(b.textContent || '') && !b.disabled), null, { timeout: 3600000, polling: 5000 });
  await p.locator('table.diag').screenshot({ path: __dirname + '/diag_ui_table.png' }).catch(e => console.log('no table', e.message));
  await p.getByRole('button', { name: /결과 복사/ }).click();
  await p.waitForTimeout(500);
  console.log(await p.evaluate(() => navigator.clipboard.readText()));
  await ctx.close();
})().catch(e => { console.error('FAILED', e.message); process.exit(1); });
