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

const expected = { left: 0, right: 0, zones: new Map(), rightByZone: new Map(), joined: 0 }
{
  const r = random(1)
  const matches = new Uint8Array(RIGHT_KEYS * 2)
  const rightCents = []
  const rr = random(2)
  // About one key in five is there twice.
  const rightRows = []
  for (let k = 0; k < RIGHT_KEYS; k += 1) {
    for (let copy = rr() < 0.2 ? 2 : 1; copy > 0; copy -= 1) {
      const cents = Math.floor(rr() * 5_000_00)
      rightRows.push([k, cents])
      rightCents.push(cents)
      matches[k] += 1
    }
  }
  writeCsv('couts.csv', 'Tournee;Cout;Fournisseur', rightRows.length, (i) =>
    [`T${rightRows[i][0]}`, euros(rightRows[i][1]), `Société n° ${i % 900}`].join(';'),
  )
  /** For each key, one bit per zone that asked for it. */
  const used = new Uint8Array(RIGHT_KEYS)
  writeCsv('ventes.csv', 'Id;Date;Tournee;Zone;Km;Montant;Quantite;Libelle', ROWS, (i) => {
    const key = Math.floor(r() * RIGHT_KEYS * 1.1) // one row in eleven finds nothing
    const z = Math.floor(r() * ZONES.length)
    const zone = ZONES[z]
    const cents = Math.floor(r() * 2_000_00)
    expected.left += cents
    expected.zones.set(zone, (expected.zones.get(zone) ?? 0) + cents)
    expected.joined += key < RIGHT_KEYS ? matches[key] : 1
    if (key < RIGHT_KEYS) used[key] |= 1 << z
    const day = Math.floor(r() * 365)
    const date = `${two(1 + (day % 28))}/${two(1 + (day % 12))}/${2020 + (day % 6)}`
    return [i, date, `T${key}`, zone, String((r() * 900).toFixed(1)).replace('.', ','), euros(cents), Math.floor(r() * 50), `Livraison à domicile ${i % 5000}`].join(';')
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
  try {
    note = (await work()) ?? ''
  } catch (error) {
    ok = false
    note = error instanceof Error ? error.message : String(error)
  }
  const ms = Math.round(performance.now() - start)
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
  FROM read_csv('${csv}', all_varchar = true, delim = ';', header = true)`
const importLeft = async () => {
  const copy = await ask({ op: 'toUtf8', from: file('ventes.csv'), to: file('ventes.utf8') })
  if (!copy.ok) throw new Error(copy.error)
  await run(load('ventes', file('ventes.utf8'), ['Km', 'Montant', 'Quantite'], ['Date']))
}
// To calculate, a joined table only needs the numbers of the rows it is made of. To be scrolled, a
// table is written whole in its order: a window is then read in a few ms instead of 70 to 250.
const JOIN = `CREATE OR REPLACE TABLE golden AS
  SELECT v.rowid AS v_row, c.rowid AS c_row
  FROM ventes v LEFT JOIN couts c ON v.Tournee = c.Tournee ORDER BY v_row, c_row`
const SORT = `CREATE OR REPLACE TABLE sorted AS
  SELECT rowid AS v_row, * FROM ventes ORDER BY Montant_n DESC, v_row`
/** A row copied by the join counts once. Cents, to compare exactly. */
const once = (table, value, id) =>
  `SELECT CAST(sum(round(${value} * 100)) AS BIGINT) FROM ${table} WHERE rowid IN (SELECT ${id} FROM golden)`

for (const f of ['engine.duckdb', 'engine.duckdb.wal', 'projet.cutknot']) fs.rmSync(file(f), { force: true })
await step('open the engine', 3000, async () => {
  const reply = await ask({ op: 'open', path: file('engine.duckdb'), tempDir: file('tmp'), memoryLimit: args.memory, threads: Number(args.threads) })
  if (!reply.ok) throw new Error(reply.error)
  const [[version]] = await run('SELECT version()')
  return `DuckDB ${version}`
})
await step('import CSV, numbers and dates read', 15000, async () => {
  await importLeft()
  const [[rows, cents, dates, zones]] = await run(
    `SELECT count(*), CAST(sum(round(Montant_n * 100)) AS BIGINT), count(Date_d), count(DISTINCT Zone) FROM ventes`,
  )
  same('rows', rows, ROWS)
  same('total', cents, expected.left)
  same('dates', dates, ROWS)
  const [[moved]] = await run('SELECT count(*) FROM ventes WHERE CAST(Id AS BIGINT) <> rowid')
  same('rows out of order', moved, 0)
  same('zones', zones, ZONES.length)
})
{
  await ask({ op: 'toUtf8', from: file('couts.csv'), to: file('couts.utf8') })
  await run(load('couts', file('couts.utf8'), ['Cout'], []))
}
await step('join + KPI + chart, each source row counted once', 2000, async () => {
  await run(JOIN)
  const [[left]] = await run(once('ventes', 'Montant_n', 'v_row'))
  const [[right]] = await run(once('couts', 'Cout_n', 'c_row'))
  const chart = await run(
    `SELECT Zone, CAST(sum(round(Montant_n * 100)) AS BIGINT) FROM ventes
     WHERE rowid IN (SELECT v_row FROM golden) GROUP BY Zone`,
  )
  // Column of one file by a column of the other: once per group.
  const mixed = await run(
    `SELECT Zone, CAST(sum(round(Cout_n * 100)) AS BIGINT)
     FROM (SELECT DISTINCT v.Zone, g.c_row FROM golden g JOIN ventes v ON v.rowid = g.v_row) k
     JOIN couts c ON c.rowid = k.c_row GROUP BY Zone`,
  )
  const [[rows]] = await run('SELECT count(*) FROM golden')
  same('joined rows', rows, expected.joined)
  same('left total', left, expected.left)
  same('right total', right, expected.right)
  same('chart groups', chart.length + mixed.length, 2 * ZONES.length)
  for (const [zone, cents] of chart) same(zone, cents, expected.zones.get(zone))
  for (const [zone, cents] of mixed) same(`costs, ${zone}`, cents, expected.rightByZone.get(zone))
  return `${rows} rows`
})
await step('sort', 5000, () => run(SORT))
await step('next window of 200 sorted rows', 100, async () => {
  const from = Math.floor(ROWS * 0.7)
  const rows = await run(
    `SELECT Montant_n, * FROM sorted WHERE rowid BETWEEN ${from} AND ${from + 199} ORDER BY rowid`,
  )
  same('window', rows.length, 200)
  if (rows.some((row, i) => i > 0 && row[0] > rows[i - 1][0])) throw new Error('not sorted')
})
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
await stopped('a join', 200, () => run(JOIN))
await stopped('a sort', 100, () => run(SORT))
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
  await run(JOIN)
  const [[left]] = await run(once('ventes', 'Montant_n', 'v_row'))
  const [[right]] = await run(once('couts', 'Cout_n', 'c_row'))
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
