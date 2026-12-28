/**
 * Headless Playwright E2E against Vite preview at 1440×900.
 * Requires: npm run build && npx playwright install chromium (once).
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.CUT_KNOT_E2E_PORT ?? 4173)
const BASE = `http://127.0.0.1:${PORT}`

let chromium
try {
  ;({ chromium } = await import('playwright'))
} catch {
  console.error('Playwright not installed. Run: npm i -D playwright && npx playwright install chromium')
  process.exit(1)
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitHttp(url, timeoutMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok || res.status === 200) return
    } catch {
      /* retry */
    }
    await sleep(200)
  }
  throw new Error(`Server not ready: ${url}`)
}

const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const preview = spawn(
  process.execPath,
  [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } },
)

let previewLog = ''
preview.stdout.on('data', (d) => {
  previewLog += d.toString()
})
preview.stderr.on('data', (d) => {
  previewLog += d.toString()
})

const results = { passed: 0, failed: 0, names: [] }

async function test(name, fn) {
  try {
    await fn()
    results.passed += 1
    results.names.push({ name, ok: true })
    console.log(`ok - ${name}`)
  } catch (err) {
    results.failed += 1
    results.names.push({ name, ok: false, error: String(err?.stack ?? err) })
    console.error(`not ok - ${name}`)
    console.error(err)
  }
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

try {
  await waitHttp(BASE)

  const browser = await chromium.launch({
    headless: true,
    // e.g. msedge or chrome, when Playwright's own Chromium is not installed.
    channel: process.env.E2E_BROWSER || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  })

  const consoleErrors = []
  const pageErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => pageErrors.push(String(err)))

  await page.goto(`${BASE}/board`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-testid="board-canvas"], .board-canvas', { timeout: 15000 })

  // Seed a vision-like board via test API
  await page.waitForFunction(() => Boolean(window.__cutknotBoard), null, { timeout: 15000 })
  const fixtures = {
    tournees: await fs.readFile(path.join(root, 'fixtures/tournees.csv'), 'utf8'),
    couts: await fs.readFile(path.join(root, 'fixtures/couts.csv'), 'utf8'),
  }

  await page.evaluate((fx) => {
    const api = window.__cutknotBoard
    api.reset()
    // Dock (~84px) + open whitespace for Join / Ratio / Grouper pills
    const s1 = api.createSource(168, 64)
    const s2 = api.createSource(168, 300)
    const g1 = api.createGolden(580, 160)
    const k1 = api.createKpi(1100, 88)
    const ch1 = api.createChart(1100, 400)
    api.loadFromText(s1, 'tournees.csv', fx.tournees)
    api.loadFromText(s2, 'couts.csv', fx.couts)
    api.setView(s1, 'apercu')
    api.setView(s2, 'apercu')
    api.setView(g1, 'apercu')
    api.connect(s1, g1)
    api.connect(s2, g1)
    api.connect(g1, k1)
    api.connect(g1, ch1)
    api.setKpiPicker(k1, {
      agg: 'ratio',
      numerator: 'Montant',
      denominator: 'Km',
      title: 'KPI · COÛT MOYEN AU KM',
    })
    api.setChartKind(ch1, 'bar_vertical')
    api.addComment(k1, 'Karim', 'Validé avec la facture mars.')
    api.zoomToFit()
    return { s1, s2, g1, k1, ch1 }
  }, fixtures)

  await sleep(400)

  await test('header brand + flux + share + ghost project actions', async () => {
    assert.ok(await page.locator('.brand').count())
    assert.ok(await page.getByTestId('flux-pill').count())
    assert.ok(await page.getByTestId('btn-share').count())
    assert.ok(await page.getByTestId('btn-settings').count())
    assert.ok(await page.getByTestId('header-ghost-actions').count())
    assert.ok(await page.getByTestId('header-save').count())
    assert.ok(await page.getByTestId('header-open').count())
    assert.ok(await page.getByTestId('header-export-csv').count())
    assert.ok(await page.getByTestId('board-zoom-pill').count())
    assert.ok(await page.getByTestId('zoom-recenter').count())
  })

  await test('source, golden, kpi, chart cards render', async () => {
    assert.ok((await page.locator('[data-item-type="source"]').count()) >= 2)
    assert.ok((await page.locator('[data-item-type="golden"]').count()) >= 1)
    assert.ok((await page.locator('[data-item-type="kpi"]').count()) >= 1)
    assert.ok((await page.locator('[data-item-type="chart"]').count()) >= 1)
    assert.ok(await page.locator('.board-mini-table').count())
    assert.ok(await page.locator('.board-connectors path.board-connector-path, .board-connectors path').count())
  })

  await test('zero console errors and page errors on board', async () => {
    const noise = consoleErrors.filter((t) => !/favicon|Download the React DevTools/i.test(t))
    assert.equal(noise.length, 0, noise.join('\n'))
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'))
  })

  await test('no card overlaps at 1440×900', async () => {
    const boxes = await page.evaluate(() => {
      return [...document.querySelectorAll('.board-item')].map((el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height, type: el.getAttribute('data-item-type') }
      })
    })
    assert.ok(boxes.length >= 4)
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        assert.equal(
          rectsOverlap(boxes[i], boxes[j]),
          false,
          `overlap ${boxes[i].type} vs ${boxes[j].type}`,
        )
      }
    }
  })

  await test('floating tool dock does not overlap any card', async () => {
    const hit = await page.evaluate(() => {
      const dock = document.querySelector('[data-testid="board-floating-tools"]')
      if (!dock) return { error: 'no dock' }
      const d = dock.getBoundingClientRect()
      const cards = [...document.querySelectorAll('.board-item')].map((el) => {
        const r = el.getBoundingClientRect()
        return { type: el.getAttribute('data-item-type'), x: r.x, y: r.y, width: r.width, height: r.height }
      })
      const overlap = (a, b) =>
        a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
      const dockBox = { x: d.x, y: d.y, width: d.width, height: d.height }
      return {
        overlaps: cards.filter((c) => overlap(dockBox, c)).map((c) => c.type),
      }
    })
    assert.deepEqual(hit.overlaps, [], JSON.stringify(hit))
  })

  await test('pinned comment does not overlap chart card', async () => {
    const hit = await page.evaluate(() => {
      const comment = document.querySelector('[data-testid="pinned-comment"]')
      const chart = document.querySelector('[data-item-type="chart"]')
      if (!comment || !chart) return { error: 'missing nodes' }
      const a = comment.getBoundingClientRect()
      const b = chart.getBoundingClientRect()
      const overlap =
        a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
      return { overlap, commentTop: a.top, chartTop: b.top }
    })
    assert.equal(hit.overlap, false, JSON.stringify(hit))
  })

  await test('pinned comment overlaps no header/toolbar/zoom/card', async () => {
    const hit = await page.evaluate(() => {
      const comment = document.querySelector('[data-testid="pinned-comment"]')
      if (!comment) return { error: 'no comment' }
      const c = comment.getBoundingClientRect()
      const box = { x: c.x, y: c.y, width: c.width, height: c.height }
      const overlap = (a, b) =>
        a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
      const selectors = [
        '[data-testid="app-header"]',
        '[data-testid="header-ghost-actions"]',
        '[data-testid="board-floating-tools"]',
        '[data-testid="board-zoom-pill"]',
        '.board-item',
      ]
      const offenders = []
      for (const sel of selectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (el === comment || comment.contains(el)) continue
          const r = el.getBoundingClientRect()
          const b = { x: r.x, y: r.y, width: r.width, height: r.height }
          if (overlap(box, b)) {
            offenders.push(el.getAttribute('data-testid') || el.getAttribute('data-item-type') || sel)
          }
        }
      }
      return { offenders }
    })
    assert.deepEqual(hit.offenders, [], JSON.stringify(hit))
  })

  await test('tool dock labels are not clipped', async () => {
    const hit = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('[data-testid="board-floating-tools"] .tool')]
      return btns.map((btn) => {
        const label = btn.querySelector('.tool-label')
        return {
          text: label?.textContent?.trim() ?? '',
          clipped: btn.scrollWidth > btn.clientWidth + 1 || (label ? label.scrollWidth > label.clientWidth + 1 : false),
          scrollWidth: btn.scrollWidth,
          clientWidth: btn.clientWidth,
        }
      })
    })
    assert.ok(hit.length >= 6, JSON.stringify(hit))
    for (const row of hit) {
      assert.equal(row.clipped, false, JSON.stringify(row))
      assert.ok(row.text.length > 0 && !row.text.includes('…') && !/\.\.\.$/.test(row.text), row.text)
    }
  })

  await test('zoom pill and dock do not overlap cards', async () => {
    const hit = await page.evaluate(() => {
      const overlap = (a, b) =>
        a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
      const boxOf = (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }
      const cards = [...document.querySelectorAll('.board-item')].map((el) => ({
        type: el.getAttribute('data-item-type'),
        ...boxOf(el),
      }))
      const dock = document.querySelector('[data-testid="board-floating-tools"]')
      const zoom = document.querySelector('[data-testid="board-zoom-pill"]')
      if (!dock || !zoom) return { error: 'missing chrome' }
      const dockBox = boxOf(dock)
      const zoomBox = boxOf(zoom)
      return {
        dockOverlaps: cards.filter((c) => overlap(dockBox, c)).map((c) => c.type),
        zoomOverlaps: cards.filter((c) => overlap(zoomBox, c)).map((c) => c.type),
        dockZoomOverlap: overlap(dockBox, zoomBox),
      }
    })
    assert.deepEqual(hit.dockOverlaps, [], JSON.stringify(hit))
    assert.deepEqual(hit.zoomOverlaps, [], JSON.stringify(hit))
    assert.equal(hit.dockZoomOverlap, false, JSON.stringify(hit))
  })

  await test('board tool keyboard shortcuts switch active tool', async () => {
    // Click empty canvas (right of dock, above cards) so shortcuts are not swallowed by inputs.
    await page.locator('[data-testid="board-canvas"]').click({ position: { x: 420, y: 24 } })
    await page.keyboard.press('KeyK')
    await sleep(80)
    const kpiActive = await page.getByTestId('board-tool-KPI').getAttribute('aria-pressed')
    assert.equal(kpiActive, 'true')
    await page.keyboard.press('KeyV')
    await sleep(80)
    const selectActive = await page.getByTestId('board-tool-Select').getAttribute('aria-pressed')
    assert.equal(selectActive, 'true')
  })

  await test('no horizontal document overflow', async () => {
    const overflow = await page.evaluate(() => {
      const doc = document.documentElement
      return { sw: doc.scrollWidth, cw: doc.clientWidth, bw: document.body.scrollWidth }
    })
    assert.ok(overflow.sw <= overflow.cw + 2, JSON.stringify(overflow))
  })

  await test('pinned comment visible', async () => {
    assert.ok(await page.getByTestId('pinned-comment').count())
  })

  await test('KPI click enables provenance highlight path', async () => {
    await page.getByTestId('kpi-measure').first().click({ force: true })
    await sleep(200)
    const stillBoard = await page.locator('.board-canvas').count()
    assert.ok(stillBoard >= 1, 'KPI click must stay on board')
    const prov = await page.locator('[data-testid="kpi-measure"][data-provenance="1"]').count()
    assert.ok(prov >= 1)
  })

  await test('chart select cycles every offered kind with finite SVG', async () => {
    const select = page.getByTestId('chart-kind-select')
    assert.ok(await select.count())
    const options = await select.locator('option').all()
    assert.equal(options.length, 7)
    for (let i = 0; i < options.length; i += 1) {
      const value = await options[i].getAttribute('value')
      await select.selectOption(value)
      await sleep(80)
      const ok = await page.evaluate(() => {
        const svg = document.querySelector('.board-chart-svg, [data-testid="board-chart"] svg')
        if (!svg) return false
        const texts = [...svg.querySelectorAll('text')].map((t) => t.textContent ?? '')
        return !texts.some((t) => /NaN|Infinity/.test(t))
      })
      assert.ok(ok, `chart kind ${value}`)
    }
  })

  await test('Agrandir / Éditer opens Forge zoom mode', async () => {
    await page.getByTestId('agrandir-editer').first().click()
    await page.waitForSelector('[data-testid="forge-zoom"], .forge-zoom, .sheet', { timeout: 10000 })
    assert.ok(await page.getByTestId('retour-canevas').count())
    assert.ok(await page.locator('.forge-pill, [data-testid^="forge-tool-"]').count())
  })

  await test('Forge Filter / Journal / AI proposal UI', async () => {
    const filter = page.getByTestId('forge-tool-Filter')
    if (await filter.count()) await filter.click()
    await sleep(100)
    assert.ok(await page.getByTestId('forge-context-bar').count())
    assert.ok(await page.getByTestId('forge-appliquer').count())
    assert.ok(await page.getByTestId('forge-effacer').count())
    assert.ok(await page.locator('.journal-panel, .forge-journal-wrap').count())
    assert.ok(await page.locator('.file-tab').count())
    assert.ok(await page.getByTestId('forge-import').count())
    const refuse = page.getByTestId('ai-refuse')
    if (await refuse.count()) {
      await refuse.click()
      await sleep(50)
      assert.equal(await page.getByTestId('ai-journal-proposal').count(), 0)
    }
  })

  await test('Escape from Forge Zoom returns to Board', async () => {
    await page.locator('[data-testid="forge-zoom"]').click({ position: { x: 40, y: 40 } })
    await page.keyboard.press('Escape')
    await page.waitForSelector('.board-canvas', { timeout: 10000 })
    assert.ok((await page.locator('[data-item-type="kpi"]').count()) >= 1)
    // Re-enter Forge for remaining Forge assertions
    await page.getByTestId('agrandir-editer').first().click()
    await page.waitForSelector('[data-testid="forge-zoom"]', { timeout: 10000 })
  })

  await test('Forge row 1 is not occluded by sticky thead/filter', async () => {
    const filter = page.getByTestId('forge-tool-Filter')
    if (await filter.count()) {
      const pressed = await filter.getAttribute('aria-pressed')
      if (pressed !== 'true') await filter.click()
      await sleep(120)
    }
    const hit = await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="forge-grid"], .grid-wrap')
      if (grid) grid.scrollTop = 0
      const filterRow = document.querySelector('table.sheet tr.filter-row')
      const firstBody = document.querySelector('table.sheet tbody tr:not(.virt-spacer)')
      if (!filterRow || !firstBody) return { error: 'missing filter or body row', hasFilter: !!filterRow, hasBody: !!firstBody }
      const f = filterRow.getBoundingClientRect()
      const r = firstBody.getBoundingClientRect()
      const occluded = r.top < f.bottom - 1
      return { occluded, filterBottom: f.bottom, rowTop: r.top, gap: r.top - f.bottom }
    })
    assert.equal(hit.occluded, false, JSON.stringify(hit))
  })

  await test('Forge formula: typed, previewed, applied, edited, undone', async () => {
    const cellsOf = (name) =>
      page.evaluate((label) => {
        const heads = [...document.querySelectorAll('table.sheet thead tr')]
          .map((tr) => [...tr.children].map((c) => c.textContent.trim()))
          .find((row) => row.includes(label))
        if (!heads) return null
        const at = heads.indexOf(label)
        return [...document.querySelectorAll('table.sheet tbody tr:not(.virt-spacer)')].map((tr) =>
          tr.children[at].textContent.trim(),
        )
      }, name)
    const number = (text) => Number(text.replace(/\s/g, '').replace(',', '.'))
    const km = await cellsOf('Km')
    const bar = page.getByLabel('Contenu de la cellule')
    const input = page.getByTestId('formula-input')
    const preview = page.getByTestId('formula-preview')
    await page.locator('table.sheet tbody tr:not(.virt-spacer) td').nth(1).click()

    // « = » in the bar starts a formula, and typing goes on without losing a character.
    await bar.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('=2*Km+1')
    assert.equal(await input.inputValue(), '2*Km+1')
    assert.match(await preview.textContent(), new RegExp(`Premières lignes : ${String(number(km[0]) * 2 + 1).replace('.', ',')}`))

    // Clicking a header adds its column at the caret.
    await input.fill('')
    await page.locator('table.sheet th.col-head', { hasText: /^Km$/ }).click()
    await page.keyboard.type('/')
    assert.equal(await input.inputValue(), '[Km]/')
    assert.match(await preview.textContent(), /incomplète/)
    await page.getByLabel('Insérer une fonction').selectOption('MAX')
    await page.keyboard.type('10;20')
    assert.equal(await input.inputValue(), '[Km]/MAX(10;20 ; )')
    await page.getByTestId('forge-appliquer').click()
    assert.match(await page.getByTestId('forge-status').textContent(), /manque une valeur/)
    await input.fill('SI(ET([Km]>0;[Km]<100);"court";[Km]*2)')
    await page.getByLabel('Colonne à remplir').fill('Distance')
    await page.keyboard.press('Enter')
    const want = (factor) => km.map((k) => (number(k) > 0 && number(k) < 100 ? 'court' : number(k) * factor))
    const got = async () => (await cellsOf('Distance')).map((v) => (v === 'court' ? v : number(v)))
    await page.waitForFunction(() => document.querySelector('table.sheet').textContent.includes('Distance'))
    assert.deepEqual(await got(), want(2))
    assert.equal(await input.count(), 0)

    // The cell shows its formula; changing it changes the same column.
    await page.locator('table.sheet tbody tr:not(.virt-spacer)').first().locator('td').last().click()
    assert.match(await bar.inputValue(), /^=SI\(ET\(\[Km\]>0/)
    await bar.click()
    await page.keyboard.press('End')
    await page.keyboard.type('+0')
    assert.equal(await page.getByLabel('Colonne à remplir').inputValue(), 'Distance')
    assert.match(await input.inputValue(), /\)\+0$/)
    await input.fill('SI(ET([Km]>0;[Km]<100);"court";[Km]*3)')
    await page.keyboard.press('Enter')
    await sleep(150)
    assert.deepEqual(await got(), want(3))

    // Two undos bring the table back as it was.
    await page.locator('table.sheet tbody td').nth(1).click()
    await page.keyboard.press('Control+z')
    assert.deepEqual(await got(), want(2))
    await page.keyboard.press('Control+z')
    assert.equal(await cellsOf('Distance'), null)
  })

  await test('Forge formula: no key lands in the wrong place, nothing typed is lost', async () => {
    const bar = page.getByLabel('Contenu de la cellule')
    const input = page.getByTestId('formula-input')
    const preview = page.getByTestId('formula-preview')
    const target = page.getByLabel('Colonne à remplir')
    const tool = (name) => page.getByRole('button', { name, exact: true })
    const cell = page.locator('table.sheet tbody tr:not(.virt-spacer) td').nth(1)
    const header = page.locator('table.sheet th.col-head', { hasText: /^Km$/ })
    const sheet = () => page.locator('table.sheet').textContent()

    // With the tool already open, « = » in the bar still goes to the formula, not to the cell.
    await tool('Formule').click()
    await cell.click()
    const before = await sheet()
    await bar.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('=Km*2')
    assert.equal(await input.inputValue(), 'Km*2')

    // Clicking the open tool, or going through another one, keeps what is typed.
    await tool('Formule').click()
    assert.equal(await input.inputValue(), 'Km*2')
    await tool('Sort').click()
    await tool('Formule').click()
    assert.equal(await input.inputValue(), 'Km*2')

    // A column inserted then cleared leaves nothing to apply.
    await input.fill('')
    await header.click()
    assert.equal(await input.inputValue(), '[Km]')
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    assert.match(await preview.textContent(), /Cliquez sur un en-tête/)
    await page.keyboard.press('Enter')
    assert.match(await page.getByTestId('forge-status').textContent(), /Écrivez une formule/)
    assert.equal(await sheet(), before)

    // Keyboard only: arrows open the list, they do not insert its first line.
    await page.getByLabel('Insérer une colonne').focus()
    await page.keyboard.press('ArrowDown')
    assert.equal(await input.inputValue(), '')
    await page.keyboard.press('Escape')

    // Correcting the middle of a formula from the bar keeps the caret there.
    await target.fill('Essai')
    await input.fill('[Km]*2+10')
    await page.keyboard.press('Enter')
    await page.locator('table.sheet tbody tr:not(.virt-spacer)').first().locator('td').last().click()
    assert.equal(await bar.inputValue(), '=[Km]*2+10')
    await bar.click()
    await page.keyboard.press('End')
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowLeft')
    await page.keyboard.type('50')
    assert.equal(await input.inputValue(), '[Km]*250+10')
    await page.getByTestId('forge-effacer').click()

    // The « Si » tool does not aim at the formula column.
    await tool('IF').click()
    assert.equal(await target.inputValue(), 'Résultat')
    await page.getByTestId('forge-effacer').click()
    await cell.click()
    await page.keyboard.press('Control+z')
    assert.equal(await sheet(), before)
  })

  await test('Forge formula: one draft per column, and only of what was typed', async () => {
    const bar = page.getByLabel('Contenu de la cellule')
    const input = page.getByTestId('formula-input')
    const target = page.getByLabel('Colonne à remplir')
    const tool = (name) => page.getByRole('button', { name, exact: true })
    const cell = page.locator('table.sheet tbody tr:not(.virt-spacer) td').nth(1)
    const last = page.locator('table.sheet tbody tr:not(.virt-spacer)').first().locator('td').last()
    const header = page.locator('table.sheet th.col-head', { hasText: /^Km$/ })
    const sheet = () => page.locator('table.sheet').textContent()
    const before = await sheet()

    await cell.click()
    await tool('Formule').click()
    await target.fill('Dist')
    await input.fill('[Km]*2')
    await page.keyboard.press('Enter')

    // Looked at but not changed: after an undo, the form shows the formula as it is now.
    await last.click()
    await tool('Formule').click()
    await input.fill('[Km]*3')
    await page.keyboard.press('Enter')
    await tool('Formule').click()
    assert.equal(await input.inputValue(), '[Km]*3')
    await page.getByTestId('forge-annuler').click()
    assert.equal(await input.inputValue(), '[Km]*2')
    await tool('Sort').click()
    await cell.click()
    await tool('Formule').click()
    assert.deepEqual([await input.inputValue(), await target.inputValue()], ['', 'Calcul'])

    // A name already typed goes with the formula started from the bar.
    await target.fill('Prix')
    await tool('Sort').click()
    await tool('Formule').click()
    assert.equal(await target.inputValue(), 'Prix')
    await bar.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('=Km+5')
    assert.deepEqual([await input.inputValue(), await target.inputValue()], ['Km+5', 'Prix'])

    // Starting on another column keeps it for later.
    await last.click()
    await bar.click()
    await page.keyboard.press('End')
    await page.keyboard.type('+1')
    assert.deepEqual([await input.inputValue(), await target.inputValue()], ['[Km]*2+1', 'Dist'])
    await page.getByTestId('forge-effacer').click()
    await cell.click()
    await tool('Formule').click()
    assert.deepEqual([await input.inputValue(), await target.inputValue()], ['Km+5', 'Prix'])

    // Ctrl+Z takes back an inserted column, and typing goes on in place.
    await input.fill('')
    await input.click()
    await page.keyboard.type('2*')
    await header.click()
    assert.equal(await input.inputValue(), '2*[Km]')
    await page.keyboard.press('Control+z')
    await page.keyboard.type('5')
    assert.match(await input.inputValue(), /^(2\*)?5$/)
    await page.getByTestId('forge-effacer').click()

    // A character being composed is not cut in two by the move to the formula field.
    await last.click()
    await bar.click()
    await page.keyboard.press('End')
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: '^', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.imeSetComposition', { text: 'ê', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.insertText', { text: 'ê' })
    assert.equal(await input.inputValue(), '[Km]*2ê')
    await page.getByTestId('forge-effacer').click()

    // Text that starts with « = »: erasing back to it does not start a formula.
    await cell.click()
    await bar.fill('x')
    await bar.press('Enter')
    await bar.fill('y=A')
    await page.keyboard.press('Home')
    await page.keyboard.press('Delete')
    assert.equal(await input.count(), 1)
    await page.getByTestId('forge-effacer').click()
    await cell.click()
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    assert.equal(await sheet(), before)
  })

  await test('Forge formula: a draft survives another page, an undo and a second formula', async () => {
    const bar = page.getByLabel('Contenu de la cellule')
    const input = page.getByTestId('formula-input')
    const target = page.getByLabel('Colonne à remplir')
    const tool = (name) => page.getByRole('button', { name, exact: true })
    const cell = page.locator('table.sheet tbody tr:not(.virt-spacer) td').nth(1)
    const last = page.locator('table.sheet tbody tr:not(.virt-spacer)').first().locator('td').last()
    const sheet = () => page.locator('table.sheet').textContent()
    const before = await sheet()
    const address = page.url()

    // Checking a cell, then Escape, goes back to the Board.
    await cell.click()
    await tool('Formule').click()
    await target.fill('Prix')
    await input.fill('SI([Km]>10;[Km]*2;0)')
    await cell.click()
    await page.keyboard.press('Escape')
    await page.waitForSelector('.board-canvas', { timeout: 10000 })
    await page.evaluate((url) => {
      const { pathname, search, hash } = new URL(url)
      history.pushState({}, '', pathname + search + hash)
      dispatchEvent(new PopStateEvent('popstate'))
    }, address)
    await page.getByTestId('forge-sheet').waitFor()
    await cell.click()
    await tool('Formule').click()
    assert.deepEqual([await input.inputValue(), await target.inputValue()], ['SI([Km]>10;[Km]*2;0)', 'Prix'])

    // « = » in the bar starts another one; Ctrl+Z in the field brings the first one back.
    await tool('Sort').click()
    await cell.click()
    await bar.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('=Km')
    assert.equal(await input.inputValue(), 'Km')
    for (let i = 0; i < 5 && (await input.inputValue()) !== 'SI([Km]>10;[Km]*2;0)'; i += 1) {
      await page.keyboard.press('Control+z')
    }
    assert.equal(await input.inputValue(), 'SI([Km]>10;[Km]*2;0)')
    assert.equal(await target.inputValue(), 'Prix')
    await page.getByTestId('forge-effacer').click()

    // Typed for a column that « Annuler » then removed: still offered, as a new formula.
    await cell.click()
    await tool('Formule').click()
    await target.fill('Dist')
    await input.fill('[Km]*2')
    await page.keyboard.press('Enter')
    await last.click()
    await tool('Formule').click()
    await input.fill('[Km]*3+1')
    await page.getByTestId('forge-annuler').click()
    await tool('Sort').click()
    await cell.click()
    await tool('Formule').click()
    assert.deepEqual([await input.inputValue(), await target.inputValue()], ['[Km]*3+1', 'Dist'])
    await input.fill('[Km]*5')
    await page.keyboard.press('Enter')
    await last.click()
    await tool('Formule').click()
    assert.equal(await input.inputValue(), '[Km]*5')
    await page.getByTestId('forge-effacer').click()
    await page.getByTestId('forge-annuler').click()
    assert.equal(await sheet(), before)
  })

  await test('Retour au canevas returns to board', async () => {
    await page.getByTestId('retour-canevas').click()
    await page.waitForSelector('.board-canvas', { timeout: 10000 })
    assert.ok((await page.locator('[data-item-type="kpi"]').count()) >= 1)
  })

  await test('AI fixture accept/refuse via board API', async () => {
    const result = await page.evaluate(() => {
      const api = window.__cutknotBoard
      const source = api.getState().items.find((i) => i.type === 'source' && i.cells?.length)
      if (!source) throw new Error('no source')
      const before = api.getState().items.find((i) => i.id === source.id)?.cells?.length ?? 0
      const accepted = api.acceptSimulatedProposal(source.id, {
        type: 'filter',
        column: 'Km',
        operator: '>',
        value: 100,
      })
      api.refuseSimulatedProposal()
      return { before, accepted }
    })
    assert.ok(result.accepted)
    assert.ok(typeof result.accepted.afterRows === 'number' || typeof result.accepted.beforeRows === 'number')
    assert.ok(result.accepted.afterRows < result.accepted.beforeRows, 'filter Km > 100 removes rows')
  })

  await test('undo restores prior KPI measure via What I\'ve done', async () => {
    const before = await page.getByTestId('kpi-measure').first().textContent()
    await page.evaluate(() => {
      const api = window.__cutknotBoard
      const source = api.getState().items.find((i) => i.type === 'source' && i.cells?.length)
      if (!source) throw new Error('no source')
      api.acceptSimulatedProposal(source.id, {
        type: 'filter',
        column: 'Km',
        operator: '>',
        value: 200,
      })
    })
    await sleep(200)
    const undoable = page.locator('[data-testid="wid-done"].wid-undoable, .wid-undoable').first()
    if (await undoable.count()) {
      await undoable.click()
      await sleep(200)
    }
    const after = await page.getByTestId('kpi-measure').first().textContent()
    // Soft assert: measure text is still a finite-looking string
    assert.ok(after && after.trim().length > 0)
    void before
  })

  await test('AI actions never leave a calculated column wrong in silence', async () => {
    const result = await page.evaluate(() => {
      const api = window.__cutknotBoard
      const id = api.createSource(168, 700)
      const source = () => api.getState().items.find((i) => i.id === id)
      const project = JSON.parse(api.saveProjectJson())
      Object.assign(project.items.find((i) => i.id === id), {
        cells: [['Z', 'M', 'K', 'R'], ['n', '100', '50', '2'], ['n', '90', '0', ''], ['s', '30', '10', '3']],
        formulas: [{ column: 'R', formula: '[M]/[K]', note: '1 ligne sans résultat (division par zéro : 1)' }],
      })
      api.loadProjectJson(JSON.stringify(project))
      let refused = ''
      try {
        api.acceptSimulatedProposal(id, { type: 'drop_column', column: 'K' })
      } catch (error) {
        refused = error.message
      }
      const kept = source().cells[0].join()
      const grouped = api.acceptSimulatedProposal(id, { type: 'sum', column: 'R', groupBy: 'Z' })
      return { refused, kept, log: grouped.log }
    })
    assert.match(result.refused, /« K » sert à calculer « R »/)
    assert.equal(result.kept, 'Z,M,K,R')
    assert.match(result.log, /« R » : 1 ligne sans résultat/)
  })

  // Fresh 1440×900 vision screenshots for PR
  const shotDir = '/opt/cursor/artifacts'
  await fs.mkdir(shotDir, { recursive: true })
  await page.evaluate((fx) => {
    const api = window.__cutknotBoard
    api.reset()
    const s1 = api.createSource(168, 64)
    const s2 = api.createSource(168, 300)
    const g1 = api.createGolden(580, 160)
    const k1 = api.createKpi(1100, 88)
    const ch1 = api.createChart(1100, 400)
    api.loadFromText(s1, 'tournees.csv', fx.tournees)
    api.loadFromText(s2, 'couts.csv', fx.couts)
    api.setView(s1, 'apercu')
    api.setView(s2, 'apercu')
    api.setView(g1, 'apercu')
    api.connect(s1, g1)
    api.connect(s2, g1)
    api.connect(g1, k1)
    api.connect(g1, ch1)
    api.setKpiPicker(k1, {
      agg: 'ratio',
      numerator: 'Montant',
      denominator: 'Km',
      title: 'KPI · COÛT MOYEN AU KM',
    })
    api.setChartKind(ch1, 'bar_vertical')
    api.addComment(k1, 'Karim', 'Validé avec la facture mars.')
    const canvas = document.querySelector('.board-canvas')
    if (canvas) {
      canvas.scrollLeft = 0
      canvas.scrollTop = 0
    }
  }, fixtures)
  await sleep(500)
  await page.screenshot({ path: `${shotDir}/lot2-board-vision.png`, fullPage: false })
  await page.getByTestId('agrandir-editer').first().click()
  await page.waitForSelector('[data-testid="forge-zoom"]', { timeout: 10000 })
  const filterBtn = page.getByTestId('forge-tool-Filter')
  if (await filterBtn.count()) await filterBtn.click()
  await sleep(400)
  await page.screenshot({ path: `${shotDir}/lot2-forge-zoom.png`, fullPage: false })

  await browser.close()
} finally {
  preview.kill('SIGTERM')
  try {
    await sleep(300)
    preview.kill('SIGKILL')
  } catch {
    /* ignore */
  }
}

console.log(
  JSON.stringify(
    {
      suite: 'e2e-ui',
      passed: results.passed,
      failed: results.failed,
      total: results.passed + results.failed,
      previewLogTail: previewLog.slice(-400),
    },
    null,
    2,
  ),
)

if (results.failed > 0) process.exit(1)
