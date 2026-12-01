import { caseyText } from './deployment-text.js'
import { stripChannelMarkup } from './hooks/heuristics.js'

const TABLE = 'age_declaration'
const STATE = Object.freeze({ asked: 'asked', confirmed: 'confirmed', declined: 'declined' })

export const ageDeclarationOn = (env = process.env) => String(env.CASEY_AGE_DECLARATION || 'on').toLowerCase() !== 'off'

const words = (key) => caseyText(key).split('|').map(w => w.trim().toLowerCase()).filter(Boolean)

const normalise = (text) => stripChannelMarkup(String(text || '')).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

export function readAnswer(msg) {
  const said = normalise(msg?.text)
  if (!said) return null
  if (words('src/age-declaration.js#3').some(w => normalise(w) === said)) return STATE.confirmed
  if (words('src/age-declaration.js#4').some(w => normalise(w) === said)) return STATE.declined
  return null
}

async function rowFor(store, channel, external_id) {
  const [row] = await store.t.list(TABLE, { channel, external_id }, { limit: 1 })
  return row || null
}

async function knownContact(store, channel, external_id) {
  const [contact] = await store.t.list('contact', { channel, external_id }, { limit: 1 })
  return !!contact
}

export async function ageGate({ store, log, adapter, msg, channel, external_id, replyTo, platform }) {
  if (!ageDeclarationOn()) return null
  const say = async (text, state) => {
    const reply = { to: replyTo, text, platform }
    try { await adapter?.send?.(reply) } catch (e) { log.error?.('[casey] age declaration reply failed', { channel, error: e.message }) }
    return { ...reply, ageDeclaration: state }
  }
  let row
  try {
    if (await knownContact(store, channel, external_id)) return null
    row = await rowFor(store, channel, external_id)
  } catch (e) {
    log.error?.('[casey] age declaration lookup failed; refusing the message', { channel, error: e.message })
    return say(caseyText('src/age-declaration.js#2'), STATE.declined)
  }
  if (row?.state === STATE.confirmed) return null
  if (row?.state === STATE.declined) return say(caseyText('src/age-declaration.js#2'), STATE.declined)
  const answer = row ? readAnswer(msg) : null
  const write = (state) => (row
    ? store.t.update(TABLE, row.id, { state, answered_at: new Date().toISOString() })
    : store.t.create(TABLE, { channel, external_id, state, asked_at: new Date().toISOString() }))
  try {
    if (answer === STATE.confirmed) { await write(STATE.confirmed); return say(caseyText('src/age-declaration.js#1'), STATE.confirmed) }
    if (answer === STATE.declined) { await write(STATE.declined); return say(caseyText('src/age-declaration.js#2'), STATE.declined) }
    if (!row) await write(STATE.asked)
  } catch (e) {
    log.error?.('[casey] age declaration write failed; refusing the message', { channel, error: e.message })
    return say(caseyText('src/age-declaration.js#2'), STATE.declined)
  }
  return say(caseyText('src/age-declaration.js#0'), STATE.asked)
}
