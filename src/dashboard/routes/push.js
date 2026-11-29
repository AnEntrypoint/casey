import { mountRoutes } from './register.js'
import { vapidConfig } from '../../push/vapid.js'
import { saveSubscription, dropSubscription, notifyOperators, validEndpoint } from '../../push/subscriptions.js'

export function getPushKey({ authed }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const cfg = vapidConfig()
    if (!cfg) return res.status(503).json({ error: 'push_not_configured' })
    res.json({ publicKey: cfg.publicKey })
  }
}

export function postSubscribe({ store, authed }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    if (!vapidConfig()) return res.status(503).json({ error: 'push_not_configured' })
    const endpoint = req.body?.endpoint
    if (!validEndpoint(endpoint)) return res.status(400).json({ error: 'endpoint required' })
    const out = await saveSubscription(store, { endpoint, username: req.caseyAccount.username })
    res.json({ ok: out.ok })
  }
}

export function postUnsubscribe({ store, authed }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const endpoint = req.body?.endpoint
    if (!validEndpoint(endpoint)) return res.status(400).json({ error: 'endpoint required' })
    res.json(await dropSubscription(store, { endpoint, username: req.caseyAccount.username }))
  }
}

export function postPushTest({ store, authed }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const cfg = vapidConfig()
    if (!cfg) return res.status(503).json({ error: 'push_not_configured' })
    res.json(await notifyOperators(store, cfg, { username: req.caseyAccount.username }))
  }
}

const ROUTES = [
  ['get', '/api/push/key', getPushKey],
  ['post', '/api/push/subscribe', postSubscribe],
  ['post', '/api/push/unsubscribe', postUnsubscribe],
  ['post', '/api/push/test', postPushTest],
]

export function registerPush(app, deps) {
  mountRoutes(app, deps, ROUTES)
}
