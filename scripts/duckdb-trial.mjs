/**
 * Lot 1 trial: can DuckDB, inside the packaged Windows app, hold several million rows?
 * Every step runs in the engine process of the real app and is compared to a limit.
 *
 *   npm run dist:win && npm run trial:duckdb [-- --rows 5000000 --threads 4 --memory 1GB]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { values: args } = parseArgs({
  options: {
    rows: { type: 'string', default: '5000000' },
    threads: { type: 'string', default: '4' },
    memory: { type: 'string', default: '1GB' },
    app: { type: 'string', default: path.join(root, 'release', 'win-unpacked', 'Cut Knot.exe') },
    dir: { type: 'string', default: path.join(os.tmpdir(), 'cut-knot-trial') },
  },
})
const ROWS = Number(args.rows)
const RIGHT_KEYS = Math.round(ROWS / 10)
const file = (name) => path.join(args.dir, name).replaceAll('\\', '/')
fs.mkdirSync(args.dir, { recursive: true })

/** Same rows every time. Totals are added up here in whole cents, without DuckDB. */
function random(seed) {
  let s = seed
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}
const ZONES = ['Nord', 'Sud', 'Est', 'Ouest', 'Île-de-France', 'Côte d’Azur', 'Rhône', 'Bœuf']
const euros = (cents) => {
  const whole = String(Math.trunc(cents / 100)).replace(/\B(?=(\d{3})+$)/g, '\u00a0')
  return `${whole},${String(cents % 100).padStart(2, '0')} €`
}
const two = (n) => String(n).padStart(2, '0')

/** Windows-1252: Latin-1, plus the few signs Windows puts in 0x80-0x9f. */
const toWindows = (text) =>
  Buffer.from(text.replace(/€/g, '\x80').replace(/’/g, '\x92').replace(/œ/g, '\x9c'), 'latin1')

function writeCsv(name, header, count, line) {
  const out = fs.openSync(file(name), 'w')
  let block = `${header}\r\n`
  for (let i = 0; i < count; i += 1) {
    block += line(i) + '\r\n'
    if (block.length > 1 << 22) {
      fs.writeSync(out, toWindows(block))
      block = ''
    }
  }
  fs.writeSync(out, toWindows(block))
  fs.closeSync(out)
}

/** Labels as people type them: about 100 characters, hardly ever the same. */
const WORDS = 'livraison domicile rendez-vous étage colis fragile retour client dépôt palette tournée matin après-midi signature absent relivraison Lyon Marseille Villeurbanne express standard'.split(' ')
const label = (r) => Array.from({ length: 13 }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ')
/** A key left blank by many people: on one sale in ten and on 400 costs, 200 million pairs. */
const FREQUENT = 'INCONNU'
const FREQUENT_COSTS = 400
/** Quotes first appear far into the file, where a guess made on its first lines has missed them. */
const QUOTES_FROM = 25_000

const expected = { left: 0, right: 0, zones: new Map(), rightByZone: new Map(), joined: 0, twoLines: 0 }
{
  const r = random(1)
  const matches = new Uint8Array(RIGHT_KEYS)
  const rr = random(2)
  // About one key in five is there twice.
  const rightRows = []
  for (let k = 0; k < RIGHT_KEYS; k += 1) {
    for (let copy = rr() < 0.2 ? 2 : 1; copy > 0; copy -= 1) {
      const cents = Math.floor(rr() * 5_000_00)
      rightRows.push([k, cents])
      matches[k] += 1
    }
  }
  // The last key is the frequent one.
  for (let i = 0; i < FREQUENT_COSTS; i += 1) rightRows.push([RIGHT_KEYS, Math.floor(rr() * 5_000_00)])
  const name = (key) => (key === RIGHT_KEYS ? FREQUENT : `T${key}`)
  writeCsv('couts.csv', 'Tournee;Cout;Fournisseur', rightRows.length, (i) =>
    [name(rightRows[i][0]), euros(rightRows[i][1]), `Société n° ${i % 900}`].join(';'),
  )
  /** For each key, one bit per zone that asked for it. */
  const used = new Uint8Array(RIGHT_KEYS + 1)
  writeCsv('ventes.csv', 'Id;Date;Tournee;Zone;Km;Montant;Quantite;Libelle', ROWS, (i) => {
    const missing = RIGHT_KEYS + 1 + i
    const draw = r()
    // One sale in ten has the frequent key, one in ten finds nothing.
    const key = draw < 0.1 ? RIGHT_KEYS : draw < 0.2 ? missing : Math.floor(r() * RIGHT_KEYS)
    const z = Math.floor(r() * ZONES.length)
    const zone = ZONES[z]
    const cents = Math.floor(r() * 2_000_00)
    expected.left += cents
    expected.zones.set(zone, (expected.zones.get(zone) ?? 0) + cents)
    expected.joined += key < RIGHT_KEYS ? matches[key] : key === RIGHT_KEYS ? FREQUENT_COSTS : 1
    if (key <= RIGHT_KEYS) used[key] |= 1 << z
    const day = Math.floor(r() * 365)
    const date = `${two(1 + (day % 28))}/${two(1 + (day % 12))}/${2020 + (day % 6)}`
    const quoted = i > QUOTES_FROM && i % 4 === 0
    const q = (text) => (quoted ? `"${text}"` : text)
    const twoLines = quoted && i % 100 === 0
    if (twoLines) expected.twoLines += 1
    const text = twoLines ? `${label(r)} ; ""urgent""\r\nà rappeler` : label(r)
    return [i, date, q(name(key)), zone, String((r() * 900).toFixed(1)).replace('.', ','), q(euros(cents)), Math.floor(r() * 50), q(text)].join(';')
  })
  rightRows.forEach(([k, cents]) => {
    if (used[k]) expected.right += cents
    ZONES.forEach((zone, z) => {
      if (used[k] & (1 << z)) expected.rightByZone.set(zone, (expected.rightByZone.get(zone) ?? 0) + cents)
    })
  })
}
console.log(`files: ${(fs.statSync(file('ventes.csv')).size / 1e6).toFixed(0)} MB, ${ROWS} rows`)

const app = await _electron.launch({
  executablePath: args.app,
  // Nothing but Windows itself on the path.
  env: { ...process.env, Path: undefined, PATH: `${process.env.SystemRoot}\\System32` },
})
await app.firstWindow()
await app.evaluate(({ app, utilityProcess }) => {
  const child = utilityProcess.fork(`${app.getAppPath()}/dist-electron/engine.cjs`)
  const waiting = new Map()
  let next = 0
  child.on('message', (reply) => {
    waiting.get(reply.id)?.(reply)
    waiting.delete(reply.id)
  })
  child.on('exit', (code) => {
    for (const done of waiting.values()) done({ ok: false, error: `engine process ended (${code})` })
  })
  globalThis.engine = (request) =>
    new Promise((resolve) => {
      const id = ++next
      waiting.set(id, resolve)
      child.postMessage({ ...request, id })
    })
})
let peakMb = 0
const ask = async (request) => {
  const reply = await app.evaluate((_electron, r) => globalThis.engine(r), request)
  peakMb = Math.max(peakMb, reply.peakMb ?? 0)
  return reply
}
const run = async (sql) => {
  const reply = await ask({ op: 'run', sql })
  if (!reply.ok) throw new Error(`${reply.error}\n${sql}`)
  return reply.rows
}

const results = []
async function step(name, limitMs, work) {
  const start = performance.now()
  let note = ''
  let ok = true
  let ms = null
  try {
    note = (await work()) ?? ''
    if (typeof note === 'object') ({ ms, note } = note)
  } catch (error) {
    ok = false
    note = error instanceof Error ? error.message : String(error)
  }
  ms ??= Math.round(performance.now() - start)
  results.push({ name, ms, limitMs, ok: ok && ms <= limitMs, note })
  console.log(`${ok && ms <= limitMs ? 'ok  ' : 'FAIL'} ${name}: ${ms} ms (limit ${limitMs}) ${note}`)
}
const same = (what, actual, wanted) => {
  if (Number(actual) !== wanted) throw new Error(`${what}: ${actual} instead of ${wanted}`)
}

// Text kept as it was read; numbers and dates next to it. `rowid` is the line in the file:
// numbering the rows with row_number() would load them on one thread, twice as slowly.
const number = (column) => {
  const clean = `replace(translate(${column}, ' €' || chr(160) || chr(8239), ''), ',', '.')`
  return `CASE WHEN regexp_full_match(${clean}, '[+-]?[0-9]+([.][0-9]+)?') THEN try_cast(${clean} AS DOUBLE) END`
}
const load = (table, csv, numbers, dates) => `CREATE OR REPLACE TABLE ${table} AS
  SELECT *, ${[
    ...numbers.map((c) => `${number(c)} AS ${c}_n`),
    ...dates.map((c) => `CAST(try_strptime(${c}, '%d/%m/%Y') AS DATE) AS ${c}_d`),
  ].join(', ')}
  FROM read_csv('${csv}', all_varchar = true, delim = ';', header = true, quote = '"', escape = '"')`
const importLeft = async () => {
  const copy = await ask({ op: 'toUtf8', from: file('ventes.csv'), to: file('ventes.utf8') })
  if (!copy.ok) throw new Error(copy.error)
  await run(load('ventes', file('ventes.utf8'), ['Km', 'Montant', 'Quantite'], ['Date']))
}
// One line per key of the right file, then one line per sale. Writing every pair of rows instead makes
// 200 million of them here for a single frequent key: they are counted, never needed for a total.
const KEYS = `CREATE OR REPLACE TABLE cles AS
  SELECT Tournee, count(*) AS n, sum(Cout_n) AS Cout_n, any_value(Fournisseur) AS Fournisseur
  FROM couts GROUP BY Tournee`
const JOIN = `CREATE OR REPLACE TABLE golden AS
  SELECT v.rowid AS v_row, k.rowid AS k_row
  FROM ventes v LEFT JOIN cles k ON v.Tournee = k.Tournee ORDER BY v_row`
const PAIRS = `CREATE OR REPLACE TABLE pairs AS
  SELECT v.rowid AS v_row, c.rowid AS c_row FROM ventes v LEFT JOIN couts c ON v.Tournee = c.Tournee`
/** Only the row numbers are sorted: ten times faster than writing the whole table in its new order. */
const sort = (by) => `CREATE OR REPLACE TABLE sorted AS
  SELECT g.v_row, g.k_row
  FROM golden g JOIN ventes v ON v.rowid = g.v_row LEFT JOIN cles k ON k.rowid = g.k_row
  ORDER BY ${by}, g.v_row`
const readWindow = (table, from) =>
  run(`SELECT v.Id, v.Date, v.Tournee, v.Zone, v.Km, v.Montant, v.Quantite, v.Libelle, k.Cout_n, k.Fournisseur
    FROM (SELECT rowid AS place, v_row, k_row FROM ${table} WHERE rowid BETWEEN ${from} AND ${from + 199}) g
    JOIN ventes v ON v.rowid = g.v_row LEFT JOIN cles k ON k.rowid = g.k_row ORDER BY g.place`)
/** Whole cents, to compare exactly. Each row of a file counts once, however often it is matched. */
const cents = (column) => `CAST(sum(round(${column} * 100)) AS BIGINT)`
const leftTotal = `SELECT ${cents('Montant_n')} FROM ventes`
const rightTotal = `SELECT ${cents('Cout_n')} FROM couts WHERE Tournee IN (SELECT Tournee FROM ventes)`

for (const f of ['engine.duckdb', 'engine.duckdb.wal', 'projet.cutknot']) fs.rmSync(file(f), { force: true })
await step('open the engine', 3000, async () => {
  const reply = await ask({ op: 'open', path: file('engine.duckdb'), tempDir: file('tmp'), memoryLimit: args.memory, threads: Number(args.threads) })
  if (!reply.ok) throw new Error(reply.error)
  const [[version]] = await run('SELECT version()')
  return `DuckDB ${version}`
})
const importAndCheck = async () => {
  await importLeft()
  const [[rows, total, dates, zones, late]] = await run(
    `SELECT count(*), ${cents('Montant_n')}, count(Date_d), count(DISTINCT Zone),
       count(*) FILTER (WHERE Libelle LIKE '% ; "urgent"' || chr(13) || chr(10) || 'à rappeler') FROM ventes`,
  )
  same('rows', rows, ROWS)
  same('total', total, expected.left)
  same('dates', dates, ROWS)
  same('zones', zones, ZONES.length)
  same('labels on two lines', late, expected.twoLines)
  const [[moved]] = await run('SELECT count(*) FROM ventes WHERE CAST(Id AS BIGINT) <> rowid')
  same('rows out of order', moved, 0)
}
const joinAndCheck = async () => {
  await run(KEYS)
  await run(JOIN)
  const [[left]] = await run(leftTotal)
  // Costs are read through the joined table: a sale matched to the wrong cost must show.
  const [[right]] = await run(`SELECT ${cents('Cout_n')} FROM cles WHERE rowid IN (SELECT k_row FROM golden)`)
  const chart = await run(`SELECT Zone, ${cents('Montant_n')} FROM ventes GROUP BY Zone`)
  // Column of one file by a column of the other: once per group.
  const mixed = await run(
    `SELECT Zone, ${cents('Cout_n')}
     FROM (SELECT DISTINCT v.Zone, g.k_row FROM golden g JOIN ventes v ON v.rowid = g.v_row) d
     JOIN cles k ON k.rowid = d.k_row GROUP BY Zone`,
  )
  const [[pairs]] = await run('SELECT sum(coalesce(k.n, 1)) FROM golden g LEFT JOIN cles k ON k.rowid = g.k_row')
  same('pairs', pairs, expected.joined)
  same('left total', left, expected.left)
  same('right total', right, expected.right)
  same('chart groups', chart.length + mixed.length, 2 * ZONES.length)
  for (const [zone, total] of chart) same(zone, total, expected.zones.get(zone))
  for (const [zone, total] of mixed) same(`costs, ${zone}`, total, expected.rightByZone.get(zone))
  return `${ROWS} rows, ${pairs} pairs`
}
/** Not timed: every sale is there once, with its own key. */
const checkJoin = async () => {
  const [[wrong]] = await run(
    `SELECT count(*) FROM ventes v LEFT JOIN golden g ON g.v_row = v.rowid LEFT JOIN cles k ON k.rowid = g.k_row
     WHERE g.v_row IS NULL OR (g.k_row IS NOT NULL AND k.Tournee IS DISTINCT FROM v.Tournee)`,
  )
  same('wrong matches', wrong, 0)
}
/** Not timed: no row lost, and the whole table in order, blanks last. */
const checkSort = async (column, direction) => {
  const [[rows, sales, breaks]] = await run(
    `SELECT count(*), count(DISTINCT v_row), count(*) FILTER (WHERE place > 0 AND (
         (before IS NULL AND x IS NOT NULL) OR before ${direction} x
         OR (before IS NOT DISTINCT FROM x AND row_before > v_row)))
     FROM (SELECT s.rowid AS place, s.v_row, ${column} AS x, lag(${column}) OVER w AS before, lag(s.v_row) OVER w AS row_before
       FROM sorted s JOIN ventes v ON v.rowid = s.v_row LEFT JOIN cles k ON k.rowid = s.k_row
       WINDOW w AS (ORDER BY s.rowid))`,
  )
  same('sorted rows', rows, ROWS)
  same('sales in the sorted table', sales, ROWS)
  same('rows out of order', breaks, 0)
}
/** The middle one of seven windows, spread over the table. */
const windows = (name, table, check) =>
  step(name, 100, async () => {
    const times = []
    for (let i = 1; i <= 7; i += 1) {
      const start = performance.now()
      const rows = await readWindow(table, Math.floor((ROWS * i) / 9))
      times.push(Math.round(performance.now() - start))
      same('window', rows.length, 200)
      if (rows.some((row, j) => j > 0 && !check(rows[j - 1], row))) throw new Error('not in order')
    }
    times.sort((a, b) => a - b)
    return { ms: times[3], note: `slowest of 7: ${times[6]} ms` }
  })
const byCost = sort('k.Cout_n DESC NULLS LAST')

await step('import CSV, numbers and dates read', 15000, importAndCheck)
{
  await ask({ op: 'toUtf8', from: file('couts.csv'), to: file('couts.utf8') })
  await run(load('couts', file('couts.utf8'), ['Cout'], []))
}
await step('join + KPI + chart, each source row counted once', 2000, joinAndCheck)
await checkJoin()
await windows('next window of 200 joined rows', 'golden', (a, b) => Number(a[0]) + 1 === Number(b[0]))
await step('sort the joined table by a number', 5000, () => run(byCost).then(() => ''))
await checkSort('k.Cout_n', '<')
await windows('next window of 200 sorted rows', 'sorted', (a, b) => (a[8] ?? -1) >= (b[8] ?? -1))
await step('sort the joined table by a long text', 5000, () => run(sort('v.Libelle')).then(() => ''))
await checkSort('v.Libelle', '>')

// Windows slows down an app that is not in front, unless the engine asks it not to.
const place = (how) =>
  app.evaluate(({ BrowserWindow }, how) => BrowserWindow.getAllWindows()[0][how](), how).then(
    () => new Promise((resolve) => setTimeout(resolve, 1500)),
  )
await place('minimize')
await step('minimized: import', 15000, importAndCheck)
await step('minimized: join + KPI + chart', 2000, joinAndCheck)
await step('minimized: sort', 5000, () => run(byCost).then(() => ''))
await checkSort('k.Cout_n', '<')
await place('restore')

const stopped = (name, afterMs, work) =>
  step(`stop ${name}`, 2000 + afterMs, async () => {
    const running = work()
    await new Promise((resolve) => setTimeout(resolve, afterMs))
    const asked = performance.now()
    await ask({ op: 'cancel' })
    const reply = await running.then(() => null, (error) => error)
    const ms = Math.round(performance.now() - asked)
    if (!reply) throw new Error('finished before it was stopped')
    if (!/interrupt|abort/i.test(reply.message)) throw reply
    if (ms > 2000) throw new Error(`stopped after ${ms} ms`)
    const [[rows]] = await run('SELECT count(*) FROM ventes')
    same('rows left', rows, ROWS)
    return `stopped in ${ms} ms, data intact`
  })
await stopped('an import', 500, () => run(load('ventes', file('ventes.utf8'), ['Km', 'Montant', 'Quantite'], ['Date'])))
await stopped('a join that writes every pair', 3000, () => run(PAIRS))
await stopped('a sort', 500, () => run(sort('v.Libelle')))
await stopped('a file copy', 200, importLeft)
await step('save the project', 15000, async () => {
  await run(`ATTACH '${file('projet.cutknot')}' AS projet`)
  await run('CREATE TABLE projet.ventes AS FROM ventes')
  await run('CREATE TABLE projet.couts AS FROM couts')
  await run('CHECKPOINT projet')
  await run('DETACH projet')
  return `${(fs.statSync(file('projet.cutknot')).size / 1e6).toFixed(0)} MB`
})
await step('open it again, same totals', 15000, async () => {
  await run(`ATTACH '${file('projet.cutknot')}' AS projet (READ_ONLY)`)
  await run('CREATE OR REPLACE TABLE ventes AS FROM projet.ventes')
  await run('CREATE OR REPLACE TABLE couts AS FROM projet.couts')
  await run('DETACH projet')
  const [[left]] = await run(leftTotal)
  const [[right]] = await run(rightTotal)
  const [[moved]] = await run('SELECT count(*) FROM ventes WHERE CAST(Id AS BIGINT) <> rowid')
  same('rows out of order', moved, 0)
  same('left total', left, expected.left)
  same('right total', right, expected.right)
})
results.push({ name: 'memory of the engine process', mb: peakMb, limitMb: 2048, ok: peakMb < 2048 })
console.log(`${peakMb < 2048 ? 'ok  ' : 'FAIL'} memory of the engine process: ${peakMb} MB at most (limit 2048)`)
await ask({ op: 'close' })
await app.close()
fs.writeFileSync(file('results.json'), JSON.stringify({ args, cpu: os.cpus()[0].model, results }, null, 2))
process.exit(results.every((r) => r.ok) ? 0 : 1)
