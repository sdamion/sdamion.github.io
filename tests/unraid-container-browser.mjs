import assert from 'node:assert/strict';
const { chromium } = await import(process.argv[2] || 'playwright');
const base = process.env.TDSP_CONTAINER_URL || 'http://127.0.0.1:18088';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const page = await browser.newPage();
    const errors = [];
    const directApiRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname === 'api.tdsp.online') directApiRequests.push(url.href);
        return url.origin === base ? route.continue() : route.abort();
    });
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.TDSPRuntime?.isLocalPreview === true);
    assert.equal(await page.evaluate(() => window.TDSPSiteConfig.proxyApi), true);
    const statuses = await page.evaluate(async () => Promise.all([
        '/__health_proxy__', '/__prices_proxy__', '/__dashboard_compact_proxy__'
    ].map(async path => (await fetch(path)).status)));
    assert.deepEqual(statuses, [200, 200, 200]);
    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: `/tmp/tdsp-unraid-${width}.png`, fullPage: true });
    }
    assert.deepEqual(directApiRequests, []);
    assert.deepEqual(errors, []);
    console.log('Container browser checks passed on desktop and mobile');
} finally {
    await browser.close();
}
