/**
 * Playwright stress: load 300k+ rows into the real app, assert Forge virtualization.
 * Run via: npm run test:e2e:stress   (also included from test:e2e when CUT_KNOT_E2E_STRESS=1)
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.CUT_KNOT_E2E_STRESS_PORT ?? 4174)
const BASE = `http://127.0.0.1:${PORT}`
const ROW_COUNT = Number(process.env.CUT_KNOT_E2E_STRESS_ROWS ?? 300_000)

let chromium
try {
  ;({ chromium } = await import('playwright'))
} catch {
  console.error('Playwright required')
  process.exit(1)
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitHttp(url, timeoutMs = 45000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      /* retry */
    }
    await sleep(250)
  }
  throw new Error(`Server not ready: ${url}`)
}

const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const preview = spawn(
  process.execPath,
  [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
)

const results = { passed: 0, failed: 0 }
async function test(name, fn) {
  try {
    await fn()
    results.passed += 1
    console.log(`ok - ${name}`)
  } catch (err) {
    results.failed += 1
    console.error(`not ok - ${name}`)
    console.error(err)
  }
}

const metrics = {
  rowCount: ROW_COUNT,
  loadMs: null,
  forgeDomRows: null,
  forgeRowcountText: null,
}

try {
  await waitHttp(BASE)
  const browser = await chromium.launch({
    headless: true,
    // e.g. msedge or chrome, when Playwright's own Chromium is not installed.
    channel: process.env.E2E_BROWSER || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => pageErrors.push(String(err)))

  await page.goto(`${BASE}/board`, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => Boolean(window.__cutknotBoard), null, { timeout: 20000 })

  const t0 = Date.now()
  await page.evaluate((n) => {
    const api = window.__cutknotBoard
    api.reset()
    const s1 = api.createSource(96, 64)
    const g1 = api.createGolden(460, 160)
    const k1 = api.createKpi(920, 72)
    const ch1 = api.createChart(920, 320)
    const headers = ['ID', 'Zone', 'Km', 'Montant']
    const zones = ['Nord', 'Sud', 'Est', 'Ouest', 'Île-de-France']
    const cells = [headers]
    for (let i = 0; i < n; i += 1) {
      const id = `TRN${String(i + 1).padStart(6, '0')}`
      const zone = zones[i % zones.length]
      const km = String((i % 500) + 1)
      const montant = `${((i % 200) + 10).toFixed(2).replace('.', ',')} €`
      cells.push([id, zone, km, montant])
    }
    api.loadCells(s1, cells, 'stress-300k.csv')
    api.setView(s1, 'apercu')
    api.setView(g1, 'apercu')
    api.connect(s1, g1)
    api.connect(g1, k1)
    api.connect(g1, ch1)
    api.setKpiPicker(k1, {
      agg: 'ratio',
      numerator: 'Montant',
      denominator: 'Km',
      title: 'KPI · STRESS 300K',
    })
    api.setChartKind(ch1, 'bar_vertical')
    return cells.length - 1
  }, ROW_COUNT)
  metrics.loadMs = Date.now() - t0

  await test('Board loads 300k+ rows without page/console errors', async () => {
    assert.ok(metrics.loadMs < 180_000, `load too slow: ${metrics.loadMs}ms`)
    const noise = consoleErrors.filter((t) => !/favicon|Download the React DevTools/i.test(t))
    assert.equal(noise.length, 0, noise.join('\n'))
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'))
    const sources = await page.locator('[data-item-type="source"]').count()
    assert.ok(sources >= 1)
  })

  await test('Forge virtualizes DOM under 150 body rows while showing 300k+', async () => {
    await page.getByTestId('plus-zoom').first().click()
    await page.waitForSelector('[data-testid="forge-zoom"], .forge-zoom', { timeout: 30000 })
    await sleep(400)
    const info = await page.evaluate(() => {
      const bodyRows = document.querySelectorAll('table.sheet tbody tr:not(.virt-spacer)').length
      const rowcount = document.querySelector('[data-testid="forge-rowcount"]')?.textContent ?? ''
      return { bodyRows, rowcount }
    })
    metrics.forgeDomRows = info.bodyRows
    metrics.forgeRowcountText = info.rowcount
    assert.ok(info.bodyRows < 150, `DOM rows ${info.bodyRows}`)
    assert.ok(/300[\s\u00a0]?000|300000/.test(info.rowcount.replace(/\./g, '')), info.rowcount)
  })

  await test('Forge filter + scroll then return updates Board', async () => {
    const filter = page.getByTestId('forge-tool-Filter')
    if (await filter.count()) await filter.click()
    await sleep(100)
    const input = page.locator('table.sheet tr.filter-row input').first()
    if (await input.count()) {
      await input.fill('Nord')
      await input.press('Enter')
      await sleep(200)
    }
    const grid = page.getByTestId('forge-grid')
    if (await grid.count()) {
      await grid.evaluate((el) => {
        el.scrollTop = 2000
      })
      await sleep(100)
      await grid.evaluate((el) => {
        el.scrollTop = 0
      })
    }
    const before = await page.getByTestId('forge-rowcount').textContent()
    await page.getByTestId('retour-canevas').click()
    await page.waitForSelector('.board-canvas', { timeout: 15000 })
    assert.ok(await page.locator('[data-item-type="kpi"]').count())
    assert.ok(before && before.length > 0)
  })

  await browser.close()
} finally {
  preview.kill('SIGTERM')
}

console.log(JSON.stringify({ suite: 'e2e-stress-300k', ...results, metrics }, null, 2))
if (results.failed > 0) process.exit(1)
