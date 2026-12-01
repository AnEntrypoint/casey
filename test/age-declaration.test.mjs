import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.CASEY_CONFIG_DIR ||= new URL('../../../config', import.meta.url).pathname
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'casey-age-'))
process.chdir(work)

const { CaseStore } = await import('../src/case-store.js')
const { ageGate } = await import('../src/age-declaration.js')

const store = await new CaseStore({ log: { error() {}, warn() {}, info() {} } }).init()
const log = { error() {}, warn() {}, info() {} }
const sent = []
const adapter = { send: async (m) => { sent.push(m.text) } }

const arrive = (who, msg) => ageGate({ store, log, adapter, msg: { id: 'm-' + Math.random(), ...msg }, channel: 'whatsapp', external_id: who, replyTo: who, platform: 'whatsapp' })
const rowsOf = async (table) => store.t.list(table, {}, { limit: 100 })
const everything = async () => ({ contacts: (await rowsOf('contact')).length, cases: (await rowsOf('case')).length, events: (await rowsOf('event')).length })

test('a new contact is asked for the declaration and nothing of the message is stored or processed', async () => {
  const before = await everything()
  const out = await arrive('27820000001', { text: 'my cow is sick, please help' })
  assert.equal(out.ageDeclaration, 'asked')
  assert.match(sent.at(-1), /18 years old or older/)
  assert.deepEqual(await everything(), before)
  const rows = await rowsOf('age_declaration')
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]).filter(k => /text|body|msg|name/.test(k)), [])
})

test('a voice note or a photo from a new contact is asked for the declaration, not processed', async () => {
  const before = await everything()
  const voice = await arrive('27820000002', { text: '', raw: { type: 'audio', audio: { id: 'media-1' } } })
  const photo = await arrive('27820000003', { text: '', raw: { type: 'image', image: { id: 'media-2' } } })
  assert.equal(voice.ageDeclaration, 'asked')
  assert.equal(photo.ageDeclaration, 'asked')
  assert.deepEqual(await everything(), before)
})

test('confirming path: the contact confirms, is thanked, and the next message goes on as now', async () => {
  const who = '27820000004'
  assert.equal((await arrive(who, { text: 'hello' })).ageDeclaration, 'asked')
  assert.equal((await arrive(who, { text: 'maybe later' })).ageDeclaration, 'asked')
  const ok = await arrive(who, { text: 'I confirm that I am 18 years old or older' })
  assert.equal(ok.ageDeclaration, 'confirmed')
  assert.match(sent.at(-1), /send your message again/)
  assert.equal(await arrive(who, { text: 'my cow is sick' }), null)
  const { case: c } = await store.findOrCreateCase({ channel: 'whatsapp', external_id: who, contact: { display_name: 'x' } })
  assert.ok(c.id)
  assert.equal(await arrive(who, { text: 'and another thing' }), null)
})

test('declining path: the contact is refused, kept nothing, and every later message is refused', async () => {
  const who = '27820000005'
  const before = await everything()
  assert.equal((await arrive(who, { text: 'hello' })).ageDeclaration, 'asked')
  const no = await arrive(who, { text: 'No' })
  assert.equal(no.ageDeclaration, 'declined')
  assert.match(sent.at(-1), /cannot take your message/)
  const later = await arrive(who, { text: 'I confirm that I am 18 years old or older' })
  assert.equal(later.ageDeclaration, 'declined')
  assert.deepEqual(await everything(), before)
  const row = (await rowsOf('age_declaration')).find(r => r.external_id === who)
  assert.equal(row.state, 'declined')
})

test('a contact the store already knows is not asked', async () => {
  await store.findOrCreateContact({ channel: 'whatsapp', external_id: '27820000006', display_name: 'Known' })
  assert.equal(await arrive('27820000006', { text: 'hello' }), null)
})

test('CASEY_AGE_DECLARATION=off lets everything through', async () => {
  process.env.CASEY_AGE_DECLARATION = 'off'
  assert.equal(await arrive('27820000007', { text: 'hello' }), null)
  delete process.env.CASEY_AGE_DECLARATION
})
