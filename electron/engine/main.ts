/**
 * Engine process: DuckDB runs here, not in the window, so a long calculation never freezes the
 * screen and can be stopped. Only the main process can talk to it.
 */
import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'

export type EngineRequest = { id: number } & (
  | { op: 'open'; path: string; tempDir: string; memoryLimit: string; threads: number }
  | { op: 'run'; sql: string }
  /** Writes a UTF-8 copy of a Windows-1252 file: DuckDB cannot read that encoding on its own. */
  | { op: 'toUtf8'; from: string; to: string }
  | { op: 'cancel' }
  | { op: 'close' }
)

export type EngineReply = { id: number; ms: number; peakMb: number } & (
  | { ok: true; rows: unknown[][] }
  | { ok: false; error: string }
)

let instance: DuckDBInstance | null = null
let connection: DuckDBConnection | null = null

let stopCopy: AbortController | null = null

async function toUtf8(from: string, to: string) {
  const decoder = new TextDecoder('windows-1252')
  stopCopy = new AbortController()
  await pipeline(
    fs.createReadStream(from, { highWaterMark: 1 << 22 }),
    async function* (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) yield Buffer.from(decoder.decode(chunk, { stream: true }), 'utf8')
    },
    fs.createWriteStream(to),
    { signal: stopCopy.signal },
  )
}

async function handle(request: EngineRequest): Promise<unknown[][]> {
  switch (request.op) {
    case 'open': {
      instance = await DuckDBInstance.create(request.path, {
        memory_limit: request.memoryLimit,
        threads: String(request.threads),
        temp_directory: request.tempDir,
        // Everything needed is in the binary: never look for more on the Internet.
        autoinstall_known_extensions: 'false',
        autoload_known_extensions: 'false',
      })
      connection = await instance.connect()
      return []
    }
    case 'run': {
      if (!connection) throw new Error('No database is open')
      const reader = await connection.runAndReadAll(request.sql)
      return reader.getRowsJson() as unknown[][]
    }
    case 'toUtf8':
      await toUtf8(request.from, request.to)
      return []
    case 'cancel':
      stopCopy?.abort()
      connection?.interrupt()
      return []
    case 'close':
      connection?.closeSync()
      instance?.closeSync()
      connection = null
      instance = null
      return []
  }
}

process.parentPort.on('message', ({ data }: { data: EngineRequest }) => {
  const start = performance.now()
  const reply = (result: { ok: true; rows: unknown[][] } | { ok: false; error: string }) => {
    const message: EngineReply = {
      id: data.id,
      ms: Math.round(performance.now() - start),
      peakMb: Math.round(process.resourceUsage().maxRSS / 1024),
      ...result,
    }
    process.parentPort.postMessage(message)
  }
  handle(data).then(
    (rows) => reply({ ok: true, rows }),
    (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : String(error) }),
  )
})
