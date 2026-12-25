/** Encrypted Groq API key via Electron safeStorage (main process only). */

import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

const KEY_FILE = 'groq-api-key.bin'

function keyPath(): string {
  return path.join(app.getPath('userData'), KEY_FILE)
}

export function hasGroqApiKey(): boolean {
  if (process.env.CUT_KNOT_AI_FIXTURE === '1') return false
  if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.length > 0) return true
  try {
    return fs.existsSync(keyPath()) && fs.statSync(keyPath()).size > 0
  } catch {
    return false
  }
}

export function readGroqApiKey(): string | null {
  if (process.env.CUT_KNOT_AI_FIXTURE === '1') return null
  if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.length > 0) {
    return process.env.GROQ_API_KEY
  }
  try {
    const file = keyPath()
    if (!fs.existsSync(file)) return null
    const buf = fs.readFileSync(file)
    if (buf.length === 0) return null
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(buf)
    }
    // Fallback (CI / headless): store as utf8 when encryption is unavailable.
    return buf.toString('utf8')
  } catch {
    return null
  }
}

export function writeGroqApiKey(key: string): void {
  const trimmed = key.trim()
  if (!trimmed) {
    clearGroqApiKey()
    return
  }
  const file = keyPath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (safeStorage.isEncryptionAvailable()) {
    fs.writeFileSync(file, safeStorage.encryptString(trimmed))
  } else {
    fs.writeFileSync(file, trimmed, 'utf8')
  }
}

export function clearGroqApiKey(): void {
  try {
    const file = keyPath()
    if (fs.existsSync(file)) fs.unlinkSync(file)
  } catch {
    // ignore
  }
}
