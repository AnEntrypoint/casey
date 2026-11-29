import { sendGenericPush } from './vapid.js'

const TABLE = 'push_subscription'
const SYSTEM = { id: 'casey-system', role: 'admin' }
const ENDPOINT_PATTERN = /^https:\/\/[^\s]{8,1000}$/

export function validEndpoint(endpoint) {
  return typeof endpoint === 'string' && ENDPOINT_PATTERN.test(endpoint)
}

export async function saveSubscription(store, { endpoint, username }) {
  if (!validEndpoint(endpoint)) return { ok: false }
  const rows = await store.t.list(TABLE, { endpoint }, { limit: 5 }).catch(() => [])
  const existing = rows[0]
  if (existing) {
    await store.t.update(TABLE, existing.id, { username, status: 'active' }, SYSTEM)
    return { ok: true, id: existing.id }
  }
  const row = await store.t.create(TABLE, { endpoint, username, status: 'active' }, SYSTEM)
  return { ok: true, id: row.id }
}

export async function dropSubscription(store, { endpoint, username }) {
  const rows = await store.t.list(TABLE, { endpoint, username }, { limit: 5 }).catch(() => [])
  for (const r of rows) await store.t.update(TABLE, r.id, { status: 'gone' }, SYSTEM)
  return { ok: true, dropped: rows.length }
}

export async function notifyOperators(store, cfg, { username = null, fetchImpl = fetch } = {}) {
  const filter = username ? { status: 'active', username } : { status: 'active' }
  const rows = await store.t.list(TABLE, filter, { limit: 500 }).catch(() => [])
  const out = { sent: 0, expired: 0, failed: 0 }
  for (const r of rows) {
    try {
      const res = await sendGenericPush(r.endpoint, cfg, fetchImpl)
      if (res.expired) { await store.t.update(TABLE, r.id, { status: 'gone' }, SYSTEM); out.expired += 1 }
      else if (res.status >= 200 && res.status < 300) out.sent += 1
      else out.failed += 1
    } catch { out.failed += 1 }
  }
  return out
}
