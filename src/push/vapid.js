import crypto from 'node:crypto'

const b64u = (buf) => Buffer.from(buf).toString('base64url')
const TOKEN_TTL_SECONDS = 12 * 3600
const PUSH_TTL_SECONDS = 3600

export function vapidConfig(env = process.env) {
  const publicKey = String(env.CASEY_VAPID_PUBLIC || '').trim()
  const privateKey = String(env.CASEY_VAPID_PRIVATE || '').trim()
  const subject = String(env.CASEY_VAPID_SUBJECT || '').trim()
  if (!publicKey || !privateKey || !subject) return null
  const point = Buffer.from(publicKey, 'base64url')
  if (point.length !== 65 || point[0] !== 4) return null
  return { publicKey, privateKey, subject }
}

export function vapidJwt(endpoint, cfg, nowMs = Date.now()) {
  const point = Buffer.from(cfg.publicKey, 'base64url')
  const key = crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33, 65)), d: cfg.privateKey },
    format: 'jwk',
  })
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + TOKEN_TTL_SECONDS, sub: cfg.subject }))
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' })
  return `${head}.${body}.${b64u(sig)}`
}

export function buildGenericPush(endpoint, cfg, nowMs = Date.now()) {
  return {
    url: endpoint,
    method: 'POST',
    headers: {
      Authorization: `vapid t=${vapidJwt(endpoint, cfg, nowMs)}, k=${cfg.publicKey}`,
      TTL: String(PUSH_TTL_SECONDS),
      Urgency: 'normal',
      'Content-Length': '0',
    },
    body: undefined,
  }
}

export async function sendGenericPush(endpoint, cfg, fetchImpl = fetch) {
  const req = buildGenericPush(endpoint, cfg)
  const res = await fetchImpl(req.url, { method: req.method, headers: req.headers, signal: AbortSignal.timeout(15000) })
  return { status: res.status, expired: res.status === 404 || res.status === 410 }
}
