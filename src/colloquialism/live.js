import { readFileSync, statSync } from 'node:fs'

const MAX_LINES = 80
const MAX_LINE = 400
const STALE_MS = 24 * 3600e3

let cached = { file: null, mtimeMs: -1, lines: [] }

function clean(line) {
  return String(line).replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE)
}

export function liveColloquialismLines(env = process.env, nowMs = Date.now()) {
  const file = String(env.CASEY_COLLOQUIALISM_FILE || '').trim()
  if (!file) return []
  try {
    const st = statSync(file)
    if (nowMs - st.mtimeMs > STALE_MS) return []
    if (cached.file === file && cached.mtimeMs === st.mtimeMs) return cached.lines
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    const lines = Array.isArray(doc.lines) ? doc.lines.filter((l) => typeof l === 'string').map(clean).filter(Boolean).slice(0, MAX_LINES) : []
    cached = { file, mtimeMs: st.mtimeMs, lines }
    return lines
  } catch {
    return []
  }
}

export function colloquialismSection(env = process.env, nowMs = Date.now()) {
  const lines = liveColloquialismLines(env, nowMs)
  return lines.length ? ['', ...lines] : []
}
