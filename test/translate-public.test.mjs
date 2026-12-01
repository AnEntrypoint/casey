import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.CASEY_CONFIG_DIR ||= new URL('../../../config', import.meta.url).pathname
process.env.CASEY_LLM_MODEL = 'synthetic/hf:deepseek-ai/DeepSeek-V4.1-Flash-1017'

const { translateEvent, TranslateError } = await import('../src/translate.js')
const { TIER } = await import('../src/contact-tiers.js')

const contacts = {
  farmer: { id: 'farmer', tier: TIER.reporter },
  ranger: { id: 'ranger', tier: TIER.field },
  technician: { id: 'technician', tier: TIER.specialist },
}

function fakeStore() {
  const events = []
  return {
    events,
    getContact: async (id) => contacts[id] || null,
    t: { list: async () => [] },
    appendEvent: async (caseId, ev) => { events.push(ev) },
  }
}

const ask = (store, contactId, n) => translateEvent({
  store,
  caseRow: { id: 'case-' + n, contact_id: contactId },
  ev: { id: 'ev-' + n, kind: 'inbound', actor: 'contact', text: 'Ndine nkomo ekhulelweyo egula' },
  callLLM: async () => ({ content: JSON.stringify({ translation: 'I have a pregnant cow that is sick', language: 'Xhosa' }) }),
  rateKey: 'test-' + n,
})

test('with CASEY_TRANSLATE_PUBLIC=0 a public contact is refused with a clear message', async () => {
  process.env.CASEY_TRANSLATE_PUBLIC = '0'
  const store = fakeStore()
  await assert.rejects(ask(store, 'farmer', 1), (e) => e instanceof TranslateError && e.status === 403 && e.code === 'public_translation_off' && e.message.length > 20)
  assert.equal(store.events.length, 0)
})

test('with CASEY_TRANSLATE_PUBLIC=0 a contact with no record is refused', async () => {
  process.env.CASEY_TRANSLATE_PUBLIC = '0'
  await assert.rejects(ask(fakeStore(), 'nobody', 2), (e) => e.code === 'public_translation_off')
})

test('with CASEY_TRANSLATE_PUBLIC=0 a ranger and a technician still translate', async () => {
  process.env.CASEY_TRANSLATE_PUBLIC = '0'
  for (const [who, n] of [['ranger', 3], ['technician', 4]]) {
    const out = await ask(fakeStore(), who, n)
    assert.equal(out.text, 'I have a pregnant cow that is sick')
  }
})

test('by default and with the flag on, a public contact translates', async () => {
  delete process.env.CASEY_TRANSLATE_PUBLIC
  assert.equal((await ask(fakeStore(), 'farmer', 5)).text, 'I have a pregnant cow that is sick')
  process.env.CASEY_TRANSLATE_PUBLIC = '1'
  assert.equal((await ask(fakeStore(), 'farmer', 6)).text, 'I have a pregnant cow that is sick')
  delete process.env.CASEY_TRANSLATE_PUBLIC
})
