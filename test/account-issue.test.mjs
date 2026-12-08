import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import express from 'express'

process.env.CASEY_CONFIG_DIR = fileURLToPath(new URL('./fixtures/config', import.meta.url))
delete process.env.CASEY_SMTP_HOST
delete process.env.CASEY_PUBLIC_URL
const { postAccount } = await import('../src/dashboard/routes/accounts.js')
const { createAccount, findAccountByUsername } = await import('../src/dashboard/auth.js')

const clone = (v) => structuredClone(v)

function fakeStore() {
  const tables = new Map()
  const rows = (name) => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name) }
  let seq = 0
  const t = {
    async list(table, filter = {}, { limit = 1000 } = {}) {
      return [...rows(table).values()]
        .filter(r => Object.entries(filter).every(([k, v]) => r[k] === v))
        .slice(0, limit).map(clone)
    },
    async get(table, id) { const r = rows(table).get(id); return r ? clone(r) : null },
    async create(table, data) {
      const r = { id: `${table}-${++seq}`, ...clone(data) }
      rows(table).set(r.id, r)
      return clone(r)
    },
    async update(table, id, patch) {
      const r = rows(table).get(id)
      if (!r) throw new Error(`no ${table} row ${id}`)
      Object.assign(r, clone(patch))
      return clone(r)
    },
  }
  return { t }
}

function harness({ store, isAdmin = true, create = createAccount } = {}) {
  const app = express()
  app.use(express.json())
  app.post('/api/accounts', postAccount({ store, authed: () => true, isAdmin: () => isAdmin, createAccount: create }))
  return app
}

async function listen(app) {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  return { base, close: () => new Promise((resolve) => server.close(resolve)) }
}

async function postJson(base, body) {
  const res = await fetch(`${base}/api/accounts`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

test('issuing an account with no email returns the account with its role and a setup link on screen', async () => {
  const store = fakeStore()
  const srv = await listen(harness({ store }))
  try {
    const r = await postJson(srv.base, { display_name: 'Witness Person', username: 'witness-issue-20261208', role: 'operator', contact_phone: '+27821234567' })
    assert.equal(r.status, 201)
    assert.equal(r.body.account.username, 'witness-issue-20261208')
    assert.equal(r.body.account.role, 'operator')
    assert.equal(r.body.account.display_name, 'Witness Person')
    assert.equal(r.body.account.setup_email_status, 'link_only')
    assert.ok(r.body.setup_link.startsWith(`${srv.base}/set-password?token=`))
    assert.match(r.body.setup_link, /\?token=[A-Za-z0-9_-]+$/)
    const stored = await findAccountByUsername(store, 'witness-issue-20261208')
    assert.equal(stored.role, 'operator')
    assert.equal(stored.must_change_password, '1')
  } finally { await srv.close() }
})

test('an email address with no mail server still gets a copyable link, and the account is kept', async () => {
  const store = fakeStore()
  const srv = await listen(harness({ store }))
  try {
    const r = await postJson(srv.base, { display_name: 'Mail Person', username: 'mail-person', role: 'field_role', email: 'person@example.test' })
    assert.equal(r.status, 201)
    assert.equal(r.body.account.role, 'field_role')
    assert.equal(r.body.account.setup_email_status, 'not_sent')
    assert.equal(r.body.setup_email_error, 'smtp_not_configured')
    assert.match(r.body.setup_link, /\/set-password\?token=/)
    assert.ok(await findAccountByUsername(store, 'mail-person'))
  } finally { await srv.close() }
})

test('the setup link is not returned once the setup email has been sent', async () => {
  const store = fakeStore()
  const sentCreate = async (s, opts) => {
    const acct = await createAccount(s, opts)
    return { ...acct, setup_email_status: 'sent', setup_email_error: '', setup_link: 'https://ubuntudashboard.test/set-password?token=secret' }
  }
  const srv = await listen(harness({ store, create: sentCreate }))
  try {
    const r = await postJson(srv.base, { display_name: 'Sent Person', username: 'sent-person', role: 'viewer', email: 'sent@example.test' })
    assert.equal(r.status, 201)
    assert.equal(r.body.account.setup_email_status, 'sent')
    assert.equal(r.body.setup_link, null)
  } finally { await srv.close() }
})

test('a missing contact or a taken username is refused with a plain message', async () => {
  const store = fakeStore()
  const srv = await listen(harness({ store }))
  try {
    const noContact = await postJson(srv.base, { display_name: 'No Contact', username: 'no-contact', role: 'operator' })
    assert.equal(noContact.status, 400)
    assert.equal(noContact.body.error, 'enter an email address or a phone number so the person can set their own password')
    await postJson(srv.base, { display_name: 'First', username: 'taken', role: 'operator', email: 'first@example.test' })
    const again = await postJson(srv.base, { display_name: 'Second', username: 'taken', role: 'operator', email: 'second@example.test' })
    assert.equal(again.status, 400)
    assert.equal(again.body.error, 'account "taken" already exists')
  } finally { await srv.close() }
})

test('a caller who is not an admin cannot issue an account', async () => {
  const store = fakeStore()
  const srv = await listen(harness({ store, isAdmin: false }))
  try {
    const r = await postJson(srv.base, { display_name: 'Nope', username: 'nope', role: 'operator', email: 'nope@example.test' })
    assert.equal(r.status, 403)
    assert.equal(await findAccountByUsername(store, 'nope'), null)
  } finally { await srv.close() }
})
