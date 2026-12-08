import { caseyText } from './deployment-text.js'
import { stripChannelMarkup } from './hooks/heuristics.js'

const TABLE = 'age_declaration'
const STATE = Object.freeze({ asked: 'asked', confirmed: 'confirmed', declined: 'declined' })
const HOLD_MS = 24 * 60 * 60 * 1000
const MEDIA_KINDS = ['image', 'audio', 'document', 'video']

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

function heldMessage(row, now = Date.now()) {
  if (!row?.pending || !row.pending_at) return null
  const at = Date.parse(row.pending_at)
  if (!Number.isFinite(at) || now - at >= HOLD_MS) return null
  try { return JSON.parse(row.pending) } catch { return null }
}

async function hydrate(held, adapter, log) {
  if (held.media) return held
  const kind = MEDIA_KINDS.find(k => held.raw?.[k]?.id)
  if (!kind) return held
  const id = held.raw[kind].id
  try {
    const { buffer, mimeType } = await adapter._downloadMedia(id)
    return { ...held, media: { type: kind, mimeType, buffer } }
  } catch (e) {
    log.error?.('[casey] age declaration: held media could not be fetched', { error: e.message })
    return { ...held, media: { type: kind, mimeType: held.raw[kind].mime_type || '', buffer: null, error: String(e?.message || e) } }
  }
}

export async function expireHeldMessages(store, now = Date.now(), log = null) {
  let cleared = 0
  for (const row of await store.t.list(TABLE, {}, { limit: 1000 })) {
    if (!row.pending || heldMessage(row, now)) continue
    await store.t.update(TABLE, row.id, { pending: '', pending_at: '' })
    cleared += 1
  }
  if (cleared) log?.info?.('[casey] held age-declaration messages expired', { cleared })
  return cleared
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
  const stamp = new Date().toISOString()
  const put = (state, extra) => (row
    ? store.t.update(TABLE, row.id, { state, ...extra })
    : store.t.create(TABLE, { channel, external_id, state, asked_at: stamp, ...extra }))
  const { media, ...held } = msg || {}
  try {
    if (answer === STATE.confirmed) {
      const kept = heldMessage(row)
      await put(STATE.confirmed, { answered_at: stamp, pending: '', pending_at: '' })
      if (!kept) return say(caseyText('src/age-declaration.js#5'), STATE.confirmed)
      await say(caseyText('src/age-declaration.js#1'), STATE.confirmed)
      return { replay: await hydrate(kept, adapter, log) }
    }
    if (answer === STATE.declined) { await put(STATE.declined, { answered_at: stamp, pending: '', pending_at: '' }); return say(caseyText('src/age-declaration.js#2'), STATE.declined) }
    if (!row) await put(STATE.asked, { pending: JSON.stringify(held), pending_at: stamp })
    else if (!heldMessage(row)) await store.t.update(TABLE, row.id, { pending: JSON.stringify(held), pending_at: stamp })
  } catch (e) {
    log.error?.('[casey] age declaration write failed; refusing the message', { channel, error: e.message })
    return say(caseyText('src/age-declaration.js#2'), STATE.declined)
  }
  return say(caseyText('src/age-declaration.js#0'), STATE.asked)
}
