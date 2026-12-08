import { mountRoutes } from './register.js'
import { FIELD_ROLES } from '../roles.js'
import { resendSetupLink } from '../auth.js'
import { caseyText } from '../../deployment-text.js';

export const publicAccount = (a) => ({ id: a.id, username: a.username, display_name: a.display_name, role: a.role, contact_phone: a.contact_phone || null, disabled: a.disabled === '1', last_login_at: a.last_login_at || null, setup_email_status: a.setup_email_status || null })

const requestBase = (req) => `${req.protocol}://${req.get('host')}`

export function getOperators({ authed, actingOperator, getRoster, getAliases }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const roster = await getRoster()
    res.json({ operators: roster, aliases: await getAliases(), current: actingOperator(req).id, attributed: roster.length > 0 })
  }
}

export function getAccounts({ store, authed, isAdmin, listAccounts }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!isAdmin(req)) return res.status(403).json({ error: caseyText("src/dashboard/routes/accounts.js#w0") })
    res.json({ accounts: (await listAccounts(store)).map(publicAccount) })
  }
}

export function postAccount({ store, authed, isAdmin, createAccount }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!isAdmin(req)) return res.status(403).json({ error: caseyText("src/dashboard/routes/accounts.js#w1") })
    try {
      const { username, password, display_name, role, contact_phone, email } = req.body || {}
      const acct = await createAccount(store, { username, password, displayName: display_name, role, contactPhone: contact_phone, email, setupBaseUrl: requestBase(req) })
      const sent = acct.setup_email_status === 'sent'
      res.status(201).json({ account: publicAccount(acct), setup_email_error: acct.setup_email_error || null, setup_link: sent ? null : (acct.setup_link || null) })
    } catch (e) { res.status(400).json({ error: e.message }) }
  }
}

export function postResendSetup({ store, authed, isAdmin }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!isAdmin(req)) return res.status(403).json({ error: caseyText("src/dashboard/routes/accounts.js#w2") })
    try {
      const acct = await resendSetupLink(store, req.params.id, requestBase(req))
      res.json({ account: publicAccount(acct), setup_email_error: acct.setup_email_error || null })
    } catch (e) { res.status(400).json({ error: e.message }) }
  }
}

export function postAccountContactPhone({ store, authed, isAdmin, setAccountContactPhone }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!isAdmin(req)) return res.status(403).json({ error: caseyText("src/dashboard/routes/accounts.js#w3") })
    try { await setAccountContactPhone(store, req.params.id, (req.body || {}).contact_phone); res.json({ ok: true }) }
    catch (e) { res.status(400).json({ error: e.message }) }
  }
}

export function postAccountDisabled(disabled) {
  return ({ store, authed, isAdmin, setAccountDisabled }) => async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!isAdmin(req)) return res.status(403).json({ error: caseyText("src/dashboard/routes/accounts.js#w4") })
    try { await setAccountDisabled(store, req.params.id, disabled); res.json({ ok: true }) }
    catch (e) { res.status(400).json({ error: e.message }) }
  }
}

export function postRevokeSessions({ store, authed, isAdmin, revokeAccountSessions }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!isAdmin(req)) return res.status(403).json({ error: caseyText("src/dashboard/routes/accounts.js#w5") })
    try { await revokeAccountSessions(store, req.params.id); res.json({ ok: true }) }
    catch (e) { res.status(400).json({ error: e.message }) }
  }
}

export function postLogoutEverywhere({ store, authed, revokeAccountSessions, getAccount, issueSession, sessionCookieHeader }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    try {
      await revokeAccountSessions(store, req.caseyAccount.id)
      const fresh = await getAccount(store, req.caseyAccount.id)
      const token = issueSession(fresh.id, { epoch: Number(fresh.session_epoch) || 0 })
      res.set('Set-Cookie', sessionCookieHeader(token))
      res.json({ ok: true })
    } catch (e) { res.status(400).json({ error: e.message }) }
  }
}

export function deleteAccountRoute({ store, authed, isAdmin, deleteAccount, getAccount }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!isAdmin(req)) return res.status(403).json({ error: caseyText("src/dashboard/routes/accounts.js#w6") })
    try {
      const target = await getAccount(store, req.params.id)
      await deleteAccount(store, req.params.id)
      if (target && FIELD_ROLES.includes(target.role)) await store.releaseCasesHeldBy(target.username, caseyText("src/dashboard/routes/accounts.js#w7"), { id: 'account-removal', role: 'system' })
      res.json({ ok: true })
    }
    catch (e) { res.status(400).json({ error: e.message }) }
  }
}

const ROUTES = [
  ['get', '/api/operators', getOperators],
  ['get', '/api/accounts', getAccounts],
  ['post', '/api/accounts', postAccount, { raw: true }],
  ['post', '/api/accounts/:id/resend-setup', postResendSetup, { raw: true }],
  ['post', '/api/accounts/:id/disable', postAccountDisabled(true), { raw: true }],
  ['post', '/api/accounts/:id/enable', postAccountDisabled(false), { raw: true }],
  ['post', '/api/accounts/:id/contact-phone', postAccountContactPhone, { raw: true }],
  ['post', '/api/accounts/:id/revoke-sessions', postRevokeSessions, { raw: true }],
  ['post', '/api/logout-everywhere', postLogoutEverywhere, { raw: true }],
  ['delete', '/api/accounts/:id', deleteAccountRoute, { raw: true }],
]

export function registerAccounts(app, deps) {
  mountRoutes(app, deps, ROUTES)
}
