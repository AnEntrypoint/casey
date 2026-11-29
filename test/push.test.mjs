import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { vapidConfig, vapidJwt, buildGenericPush, sendGenericPush } from '../src/push/vapid.js'
import { saveSubscription, dropSubscription, notifyOperators, validEndpoint } from '../src/push/subscriptions.js'

const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const jwk = pair.privateKey.export({ format: 'jwk' })
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url')
const env = { CASEY_VAPID_PUBLIC: publicKey, CASEY_VAPID_PRIVATE: jwk.d, CASEY_VAPID_SUBJECT: 'https://example.test' }
const endpoint = 'https://push.example.test/send/abc123'

const memoryStore = () => {
  const rows = []
  const matches = (r, f) => Object.entries(f).every(([k, v]) => r[k] === v)
  return {
    t: {
      list: async (_t, f) => rows.filter((r) => matches(r, f)),
      create: async (_t, row) => { const r = { id: String(rows.length + 1), ...row }; rows.push(r); return r },
      update: async (_t, id, patch) => { Object.assign(rows.find((r) => r.id === id), patch) },
    },
    rows,
  }
}

test('config needs all three values and a 65 byte uncompressed public key', () => {
  assert.deepEqual(vapidConfig(env), { publicKey, privateKey: jwk.d, subject: 'https://example.test' })
  assert.equal(vapidConfig({ ...env, CASEY_VAPID_PRIVATE: '' }), null)
  assert.equal(vapidConfig({ ...env, CASEY_VAPID_PUBLIC: 'AAAA' }), null)
})

test('the VAPID token verifies against the public key and names the push service origin', () => {
  const cfg = vapidConfig(env)
  const [h, b, s] = vapidJwt(endpoint, cfg, 1_000_000).split('.')
  const claims = JSON.parse(Buffer.from(b, 'base64url'))
  assert.deepEqual(claims, { aud: 'https://push.example.test', exp: 1000 + 12 * 3600, sub: 'https://example.test' })
  assert.equal(crypto.verify('sha256', Buffer.from(`${h}.${b}`), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), true)
})

test('the push request has no body at all, so it can carry no case text', () => {
  const req = buildGenericPush(endpoint, vapidConfig(env))
  assert.equal(req.body, undefined)
  assert.equal(req.headers['Content-Length'], '0')
  assert.match(req.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/)
})

test('sending posts only headers; 201 is sent, 410 is expired', async () => {
  const cfg = vapidConfig(env)
  const seen = []
  const ok = await sendGenericPush(endpoint, cfg, async (u, init) => { seen.push(init); return { status: 201 } })
  assert.deepEqual(ok, { status: 201, expired: false })
  assert.equal('body' in seen[0], false)
  assert.equal((await sendGenericPush(endpoint, cfg, async () => ({ status: 410 }))).expired, true)
})

test('subscriptions: only https endpoints are kept, the same endpoint is one row, unsubscribe retires it', async () => {
  assert.equal(validEndpoint('http://x.test/a'), false)
  const store = memoryStore()
  assert.equal((await saveSubscription(store, { endpoint: 'http://x', username: 'a' })).ok, false)
  await saveSubscription(store, { endpoint, username: 'a' })
  await saveSubscription(store, { endpoint, username: 'a' })
  assert.equal(store.rows.length, 1)
  const out = await notifyOperators(store, vapidConfig(env), { fetchImpl: async () => ({ status: 201 }) })
  assert.deepEqual(out, { sent: 1, expired: 0, failed: 0 })
  await dropSubscription(store, { endpoint, username: 'a' })
  assert.deepEqual(await notifyOperators(store, vapidConfig(env), { fetchImpl: async () => ({ status: 201 }) }), { sent: 0, expired: 0, failed: 0 })
})

test('a gone subscription is retired when the push service answers 410', async () => {
  const store = memoryStore()
  await saveSubscription(store, { endpoint, username: 'a' })
  const out = await notifyOperators(store, vapidConfig(env), { fetchImpl: async () => ({ status: 410 }) })
  assert.deepEqual(out, { sent: 0, expired: 1, failed: 0 })
  assert.equal(store.rows[0].status, 'gone')
})

test('no push code reads a case, a report or a person: the sender modules import nothing from the case store', () => {
  for (const f of ['../src/push/vapid.js', '../src/push/subscriptions.js', '../src/dashboard/routes/push.js']) {
    const text = readFileSync(new URL(f, import.meta.url), 'utf8')
    assert.equal(/\b(caseId|getCase|listCases|summary|species|farm|display_name)\b/.test(text), false, f)
  }
})
