import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const DRIVE = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
const FOLDER_ID = /^[A-Za-z0-9_-]{10,80}$/
const FILE_NAME = /^[A-Za-z0-9._-]{1,100}$/
const REQUEST_MS = 120000
const SQLITE_MIME = 'application/x-sqlite3'
const WRITE_METHODS = new Set(['create', 'update', 'delete', 'remove', 'bulkCreate'])
const RETRY_MAX_ATTEMPTS = 8
const RETRY_CEILING_MS = 2000
const RETRY_BASE_MS = 200
const FAILURE_RETRY_MAX_MS = 60000

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

export function driveStoreConfig(env = process.env) {
  const folder = env.CASEY_STORE_DRIVE_FOLDER || ''
  if (!folder) return null
  if (!FOLDER_ID.test(folder)) throw new Error('CASEY_STORE_DRIVE_FOLDER is not a Drive folder id')
  const name = env.CASEY_STORE_DRIVE_FILE || 'casey-store.sqlite'
  if (!FILE_NAME.test(name)) throw new Error('CASEY_STORE_DRIVE_FILE is not a plain file name')
  for (const key of ['DRIVE_CLIENT_ID', 'DRIVE_CLIENT_SECRET', 'DRIVE_REFRESH_TOKEN']) {
    if (!env[key]) throw new Error(`CASEY_STORE_DRIVE_FOLDER is set but ${key} is missing; the store cannot be restored or backed up`)
  }
  return { folder, name, env }
}

export function createDriveClient({ env, fetchImpl = null }) {
  const doFetch = (...args) => (fetchImpl || globalThis.fetch)(...args)
  let token = null
  let tokenExpiresAt = 0

  const accessToken = async () => {
    if (token && Date.now() < tokenExpiresAt) return token
    const res = await doFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.DRIVE_CLIENT_ID,
        client_secret: env.DRIVE_CLIENT_SECRET,
        refresh_token: env.DRIVE_REFRESH_TOKEN,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(20000),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || !body.access_token) throw new Error(`drive token refused: HTTP ${res.status} ${body.error || ''}`.trim())
    token = body.access_token
    tokenExpiresAt = Date.now() + Math.max(60, (body.expires_in || 3600) - 120) * 1000
    return token
  }

  const call = async (url, init, label) => {
    const auth = { authorization: `Bearer ${await accessToken()}` }
    const res = await doFetch(url, { ...init, headers: { ...auth, ...(init.headers || {}) }, signal: AbortSignal.timeout(REQUEST_MS) })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(`${label}: Drive HTTP ${res.status} ${body.error?.message || ''}`.trim())
    }
    return res
  }

  const findStoreFile = async (folder, name) => {
    const q = `name='${name}' and '${folder}' in parents and trashed=false`
    const params = new URLSearchParams({
      q,
      fields: 'files(id,name,size,md5Checksum,appProperties,modifiedTime)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      corpora: 'allDrives',
    })
    const res = await call(`${DRIVE}/files?${params}`, { method: 'GET' }, 'find store file')
    const files = (await res.json().catch(() => ({}))).files || []
    if (files.length > 1) throw new Error(`${files.length} files named ${name} are in the store folder; refusing to choose one`)
    return files[0] || null
  }

  const download = async (id) => {
    const res = await call(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { method: 'GET' }, 'download store file')
    return Buffer.from(await res.arrayBuffer())
  }

  const upload = async ({ folder, name, id, buf, appProperties }) => {
    const metadata = { appProperties }
    const params = 'uploadType=resumable&supportsAllDrives=true&fields=id,size,md5Checksum'
    const start = id
      ? await call(`${UPLOAD}/${encodeURIComponent(id)}?${params}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': SQLITE_MIME, 'x-upload-content-length': String(buf.length) },
        body: JSON.stringify(metadata),
      }, 'start store upload')
      : await call(`${UPLOAD}?${params}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': SQLITE_MIME, 'x-upload-content-length': String(buf.length) },
        body: JSON.stringify({ name, parents: [folder], ...metadata }),
      }, 'start store upload')
    const location = start.headers.get('location')
    if (!location) throw new Error('start store upload: Drive gave no upload location')
    const res = await doFetch(location, {
      method: 'PUT',
      headers: { 'content-type': SQLITE_MIME, 'content-length': String(buf.length) },
      body: buf,
      signal: AbortSignal.timeout(REQUEST_MS),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(`store upload: Drive HTTP ${res.status} ${body.error?.message || ''}`.trim())
    }
    const done = await res.json()
    if (Number(done.size) !== buf.length) throw new Error(`store upload: Drive stored ${done.size} bytes, expected ${buf.length}`)
    return done
  }

  return { findStoreFile, download, upload }
}

export function isBusy(err) {
  return /SQLITE_BUSY|database is locked/i.test(String(err?.message || err))
}

export async function snapshotTo(dbPath, destPath, createClientImpl = null) {
  const createClient = createClientImpl || (await import('@libsql/client')).createClient
  fs.rmSync(destPath, { force: true })
  const client = createClient({ url: `file:${dbPath}` })
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await client.execute(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`)
        return fs.statSync(destPath).size
      } catch (err) {
        if (!isBusy(err) || attempt + 1 >= RETRY_MAX_ATTEMPTS) throw err
        await new Promise((r) => setTimeout(r, Math.min(RETRY_CEILING_MS, RETRY_BASE_MS * 2 ** attempt)))
      }
    }
  } finally {
    try { await client.close?.() } catch { }
  }
}

export async function checkIntegrity(filePath, createClientImpl = null) {
  const createClient = createClientImpl || (await import('@libsql/client')).createClient
  const client = createClient({ url: `file:${filePath}` })
  try {
    const res = await client.execute('PRAGMA integrity_check')
    const first = res.rows?.[0]?.[0]
    if (first !== 'ok') throw new Error(`restored store failed PRAGMA integrity_check: ${first}`)
  } finally {
    try { await client.close?.() } catch { }
  }
}

export async function restoreStore({ client, folder, name, dbPath, log = null, createClientImpl = null }) {
  const found = await client.findStoreFile(folder, name)
  if (!found) {
    log?.warn?.('[casey] no store backup on Drive yet; starting with an empty store', { name })
    return { restored: false, reason: 'no-backup', gen: 0 }
  }
  const buf = await client.download(found.id)
  const digest = sha256(buf)
  const expected = found.appProperties?.sha256
  if (!expected || digest !== expected) throw new Error('store backup on Drive failed its checksum; not restored')
  if (buf.length !== Number(found.appProperties?.bytes)) throw new Error('store backup on Drive has the wrong byte count; not restored')
  const tmp = `${dbPath}.restore`
  fs.rmSync(tmp, { force: true })
  fs.writeFileSync(tmp, buf)
  await checkIntegrity(tmp, createClientImpl)
  if (fs.existsSync(dbPath)) {
    const aside = `${dbPath}.before-restore`
    fs.rmSync(aside, { force: true })
    fs.renameSync(dbPath, aside)
    log?.warn?.('[casey] a local store existed before the Drive restore; kept the last one aside', { aside })
  }
  for (const suffix of ['-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true })
  fs.renameSync(tmp, dbPath)
  const gen = Number(found.appProperties?.gen || 0)
  log?.info?.('[casey] store restored from Drive', { bytes: buf.length, sha256: digest, revision: found.id, modifiedTime: found.modifiedTime, gen })
  return { restored: true, bytes: buf.length, sha256: digest, revision: found.id, gen }
}

export function createBackupQueue({ client, folder, name, dbPath, dataDir, gen = 0, log = null, snapshot = snapshotTo, now = () => Date.now() }) {
  let writeSeq = 0
  let durableSeq = 0
  let pending = []
  let inflight = null
  let retryTimer = null
  let closed = false
  let fenced = false
  let failures = 0
  let lastError = null
  let backups = 0
  let generation = gen
  const windows = []

  const runCycle = async () => {
    const coverSeq = writeSeq
    const tmp = path.join(dataDir, `.store-snapshot-${process.pid}.sqlite`)
    try {
      await snapshot(dbPath, tmp)
      const buf = fs.readFileSync(tmp)
      const remote = await client.findStoreFile(folder, name)
      const remoteGen = remote ? Number(remote.appProperties?.gen || 0) : 0
      if (remoteGen !== generation) {
        fenced = true
        throw new Error(`store on Drive is at generation ${remoteGen}, this instance restored generation ${generation}: another instance wrote it; backups stopped, restart to restore`)
      }
      const done = await client.upload({
        folder,
        name,
        id: remote?.id || null,
        buf,
        appProperties: { sha256: sha256(buf), bytes: String(buf.length), writes: String(coverSeq), gen: String(generation + 1) },
      })
      generation += 1
      const at = now()
      const covered = pending.filter((w) => w.seq <= coverSeq)
      pending = pending.filter((w) => w.seq > coverSeq)
      for (const w of covered) windows.push(at - w.at)
      durableSeq = coverSeq
      backups += 1
      failures = 0
      lastError = null
      return done
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  }

  const scheduleRetry = () => {
    if (closed || retryTimer) return
    const waitMs = Math.min(FAILURE_RETRY_MAX_MS, 1000 * 2 ** Math.min(failures, 6))
    retryTimer = setTimeout(() => { retryTimer = null; kick() }, waitMs)
    retryTimer.unref?.()
  }

  const kick = () => {
    if (closed || fenced || inflight || durableSeq >= writeSeq) return inflight
    inflight = runCycle()
      .catch((err) => {
        failures += 1
        lastError = err.message
        log?.error?.('[casey] store backup to Drive failed', { error: err.message, failures, fenced })
        if (!fenced) scheduleRetry()
      })
      .finally(() => {
        inflight = null
        if (!closed && !fenced && durableSeq < writeSeq && !retryTimer) kick()
      })
    return inflight
  }

  return {
    markWrite() {
      if (closed) return
      writeSeq += 1
      pending.push({ seq: writeSeq, at: now() })
      kick()
    },
    async flush(timeoutMs = 60000) {
      const deadline = now() + timeoutMs
      while (durableSeq < writeSeq && !fenced && now() < deadline) {
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; kick() }
        if (inflight) await inflight
        else kick()
        if (durableSeq < writeSeq && !inflight) await new Promise((r) => setTimeout(r, 100))
      }
      return { durable: durableSeq >= writeSeq, unsavedWrites: writeSeq - durableSeq }
    },
    stop() {
      closed = true
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    },
    stats() {
      const sorted = [...windows].sort((a, b) => a - b)
      const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : null)
      return {
        writes: writeSeq,
        durableWrites: durableSeq,
        unsavedWrites: writeSeq - durableSeq,
        backups,
        fenced,
        generation,
        failures,
        lastError,
        lossWindowMs: { count: sorted.length, p50: pct(50), p95: pct(95), max: sorted.length ? sorted[sorted.length - 1] : null },
      }
    },
  }
}

export async function openDriveStore({ dbPath, dataDir, log = null, env = process.env, fetchImpl = null, snapshotImpl = null, createClientImpl = null }) {
  const config = driveStoreConfig(env)
  if (!config) return null
  const client = createDriveClient({ env: config.env, fetchImpl })
  const restored = await restoreStore({ client, folder: config.folder, name: config.name, dbPath, log, createClientImpl })
  return createBackupQueue({
    client,
    folder: config.folder,
    name: config.name,
    dbPath,
    dataDir,
    gen: restored.gen,
    log,
    snapshot: snapshotImpl || ((src, dest) => snapshotTo(src, dest, createClientImpl)),
  })
}

export function withWriteBackup(target, queue) {
  return new Proxy(target, {
    get(obj, prop, recv) {
      const orig = Reflect.get(obj, prop, recv)
      if (typeof orig !== 'function' || !WRITE_METHODS.has(prop)) return orig
      return async (...args) => {
        const result = await orig.apply(obj, args)
        queue.markWrite()
        return result
      }
    },
  })
}
