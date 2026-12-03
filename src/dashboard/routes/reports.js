import { TZ_LABEL } from '../../locale.js'
import { tagList } from '../../timestamp.js'
import { fmtTimeLocal } from '../../format.js'
import { BRAND } from '../brand.js'
import { SPARSE_BUCKET_KEY } from '../../privacy.js'

const brandSlug = () => (BRAND.name || 'casey').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'casey'
import { evData } from '../../safe.js'
import { mountRoutes } from './register.js'
import { assigneeNamer } from '../assignee-names.js'
import { caseyText } from '../../deployment-text.js';

const reportDays = (req) => Math.min(Math.max(parseInt(req.query.days, 10) || 14, 1), 90)
const msToHrs = (ms) => ms == null ? '' : Math.round(ms / 3600000 * 10) / 10

const AUDIT_SAFE_ACTIONS = new Set(['transition', 'claim', 'status', 'assignee', 'case_type', 'autonomy', 'priority'])

const UNREPLIED_ROW_CAP = 100
const FLAGGED_ROW_CAP = 200

export async function gatherReport({ store, isOpenCase, getRoster }, days) {
  const { classifyCaseHealth } = await import('../../case-health.js')
  const thresholds = await store.resolveThresholds()
  const now = Date.now()
  const cases = await store.listCases({}, { limit: 10000, offset: 0 })
  const eventsByCaseId = await store.listEventsByCase(cases.map(c => c.id)).catch(() => new Map())
  const breachRows = cases
    .filter(isOpenCase)
    .flatMap(c => classifyCaseHealth(c, now, thresholds))
  const staleMs = Number.isFinite(thresholds?.staleMs) ? thresholds.staleMs : 24 * 3600 * 1000
  const { buildReport, buildDailySeries } = await import('../../report.js')
  const named = await assigneeNamer(store, cases.filter(isOpenCase))
  const report = buildReport(cases, eventsByCaseId, breachRows, now, days, [...await getRoster(), ...named.rosterEntries()], staleMs)
  const series = buildDailySeries(cases, eventsByCaseId, now, days)
  return { report, series, cases, eventsByCaseId, thresholds, now }
}

export async function gatherHandover({ store, isOpenCase, rankAttention }) {
  const now = Date.now()
  const marker = await store.getShiftMarker()
  const since = marker?.ts || 0
  const open = (await store.listCases({}, { limit: 10000 })).filter(isOpenCase)
  const { items } = rankAttention(open, now, { limit: 50, offset: 0 })
  const named = await assigneeNamer(store, open)
  const attention = items.map(({ c, score, reason }) => ({
    id: c.id, ref: c.ref, subject: c.subject || '', channel: c.channel,
    status: c.status, assignee: named(c.assignee || ''), score, reason,
  }))
  const handoffs = open.filter(c => tagList(c).includes('needs-human'))
    .map(c => ({ id: c.id, ref: c.ref, subject: c.subject || '', channel: c.channel, assignee: named(c.assignee || '') }))
  const drafts = open.filter(c => tagList(c).includes('draft-pending'))
    .map(c => ({ id: c.id, ref: c.ref, subject: c.subject || '', channel: c.channel }))
  const dueSince = open.filter(c => since && (c.last_event_at || c.updated_at || c.created_at || 0) >= since)
  const touchedEvents = await store.listEventsByCase(dueSince.map(c => c.id)).catch(() => new Map())
  const touched = dueSince.map((c) => {
    const evs = touchedEvents.get(c.id) || []
    const last = evs.length ? evs[evs.length - 1] : null
    return {
      id: c.id, ref: c.ref, subject: c.subject || '', channel: c.channel,
      at: c.last_event_at || c.updated_at || c.created_at || 0,
      last_kind: last?.kind || '', last_actor: last?.actor || '',
    }
  }).sort((a, b) => b.at - a.at)
  return { generated_at: now, since, since_by: marker?.by || null, attention, handoffs, drafts, touched: touched.slice(0, 50) }
}

export function getStats({ store, authed, computeFillRate }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const cases = await store.listCases({}, { limit: 10000, offset: 0 })
    const byMode = { channel: [], manual: [], public_form: [], unknown: [] }
    for (const c of cases) {
      const tags = tagList(c)
      const hasChannel = tags.includes('intake_mode:channel')
      const hasManual = tags.includes('intake_mode:manual')
      const hasPublic = tags.includes('intake_mode:public_form')
      const fill = computeFillRate(c.report)
      if (hasChannel) byMode.channel.push(fill)
      if (hasManual) byMode.manual.push(fill)
      if (hasPublic) byMode.public_form.push(fill)
      if (!hasChannel && !hasManual && !hasPublic) byMode.unknown.push(fill)
    }
    const avg = (arr, key) => arr.length ? Math.round(arr.reduce((s, r) => s + r[key], 0) / arr.length * 10) / 10 : null
    const summary = {}
    for (const [mode, arr] of Object.entries(byMode)) {
      if (!arr.length) continue
      summary[mode] = {
        count: arr.length,
        avg_filled: avg(arr, 'filled'),
        avg_vc_filled: avg(arr, 'visit_critical_filled'),
        vc_complete: arr.filter(r => r.visit_critical_filled >= r.visit_critical_total).length,
        total_fields: arr[0]?.total_fields ?? 0,
        vc_total: arr[0]?.visit_critical_total ?? 0,
      }
    }
    res.json({ total: cases.length, by_mode: summary })
  }
}

export function getFleetHealth({ store, authed }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const n = Math.min(Math.max(parseInt(req.query.n, 10) || 50, 1), 500)
    const fh = await store.getFleetHealth(n)
    res.json(fh)
  }
}

export function getOverview({ store, authed }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const { buildOverview } = await import('../../overview.js')
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 14, 1), 90)
    const cases = await store.listCases({}, { limit: 10000, offset: 0 })
    const eventsByCaseId = await store.listEventsByCase(cases.map(c => c.id)).catch(() => new Map())
    const overview = buildOverview(cases, eventsByCaseId, Date.now(), days * 24 * 3600 * 1000)
    res.json({ days, ...overview })
  }
}

export function getWorkload({ store, authed, getRoster, isOpenCase }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const { buildWorkload } = await import('../../workload.js')
    const cases = await store.listCases({}, { limit: 10000, offset: 0 })
    const eventsByCaseId = await store.listEventsByCase(cases.map(c => c.id)).catch(() => new Map())
    const th = (store.resolveThresholds ? await store.resolveThresholds() : null) || {}
    const staleMs = Number.isFinite(th.staleMs) ? th.staleMs : 24 * 3600 * 1000
    const named = await assigneeNamer(store, cases.filter(isOpenCase))
    const out = buildWorkload(cases, eventsByCaseId, [...await getRoster(), ...named.rosterEntries()], Date.now(), staleMs)
    res.json(out)
  }
}

export function getReportCsv(deps) {
  const { authed, csvCell } = deps
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const { report: r } = await gatherReport(deps, reportDays(req))
    const lines = []
    lines.push(['section', 'key', 'value'].join(','))
    lines.push(['totals', 'all', csvCell(r.totals.all)].join(','))
    lines.push(['totals', 'open', csvCell(r.totals.open)].join(','))
    lines.push(['totals', 'closed', csvCell(r.totals.closed)].join(','))
    lines.push(['period', 'days', csvCell(r.period_days)].join(','))
    lines.push(['period', 'opened_this_period', csvCell(r.opened_this_period)].join(','))
    lines.push(['period', 'closed_this_period', csvCell(r.closed_this_period)].join(','))
    lines.push(['response', 'median_first_response_hours', csvCell(msToHrs(r.median_first_response_ms))].join(','))
    lines.push(['response', 'p90_first_response_hours', csvCell(msToHrs(r.p90_first_response_ms))].join(','))
    for (const [stage, n] of Object.entries(r.by_stage)) lines.push(['by_stage', csvCell(stage), csvCell(n)].join(','))
    for (const a of r.by_area) lines.push(['by_area', csvCell(a.place), csvCell(a.count)].join(','))
    for (const [b, n] of Object.entries(r.breaches)) lines.push(['breach', csvCell(b), csvCell(n)].join(','))
    for (const o of r.by_operator) {
      const k = (m) => csvCell(o.name + ' ' + m)
      lines.push(['by_operator', k('open_assigned'), csvCell(o.open_assigned)].join(','))
      lines.push(['by_operator', k('stale_claims'), csvCell(o.stale_claims)].join(','))
      lines.push(['by_operator', k('replies_24h'), csvCell(o.replies_24h)].join(','))
      lines.push(['by_operator', k('first_reply_hours'), csvCell(msToHrs(o.first_reply_ms_median))].join(','))
      lines.push(['by_operator', k('oldest_waiting_hours'), csvCell(msToHrs(o.oldest_waiting_ms))].join(','))
    }
    lines.push('# Generated ' + fmtTimeLocal(Date.now()))
    res.setHeader('Content-Type', 'text/csv')
    res.setHeader('Content-Disposition', `attachment; filename="${brandSlug()}-management-report.csv"`)
    res.send(lines.join('\n'))
  }
}

export function getReportJson(deps) {
  const { authed } = deps
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const days = reportDays(req)
    const { report: r, cases, eventsByCaseId, thresholds, now } = await gatherReport(deps, days)
    const { buildSLAReport, buildReportComparison, buildChannelMetrics, buildSLAReportByType, buildCaseTypeMetrics, buildClosureCompleteness } = await import('../../report-analytics.js')
    const slaTargetMs = Number.isFinite(thresholds?.handoffMs) ? thresholds.handoffMs : 30 * 60 * 1000
    res.json({
      ...r,
      sla: buildSLAReport(cases, eventsByCaseId, slaTargetMs, now),
      sla_by_type: buildSLAReportByType(cases, eventsByCaseId, slaTargetMs, now),
      comparison: buildReportComparison(cases, eventsByCaseId, now, days * 24 * 3600 * 1000),
      by_channel: buildChannelMetrics(cases, eventsByCaseId),
      by_case_type: buildCaseTypeMetrics(cases, eventsByCaseId),
      closure_completeness: buildClosureCompleteness(cases, eventsByCaseId, now),
    })
  }
}

export function getAuditCsv({ store, authed, csvCell, fmtTimeLocal }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const days = reportDays(req)
    const sinceSec = Math.floor((Date.now() - days * 24 * 3600 * 1000) / 1000)
    const actorEnum = typeof store.getFieldEnum === 'function' && store.getFieldEnum('event.actor', []).length
      ? store.getFieldEnum('event.actor', [])
      : ['agent', 'operator', 'contact', 'system']
    const optActor = actorEnum.includes(req.query.actor) ? req.query.actor : null
    const cases = await store.listCases({}, { limit: 10000, offset: 0 })
    const refById = new Map(cases.map(c => [c.id, c.ref]))
    const extById = new Map(cases.map(c => [c.id, String(c.external_id || '')]))
    let { rows, truncated } = await store.listAllEvents(optActor ? { actor: optActor } : {}, { limit: 100000 })
    rows = rows.filter(e => Number(e.created_at) >= sinceSec)
    const held = []
    for (const e of rows) { const d = evData(e); held.push(d.claimed_by, d.was) }
    const named = await assigneeNamer(store, held, (v) => v)
    const lines = []
    lines.push(['case_ref', 'timestamp_' + ((TZ_LABEL || 'local').toLowerCase()), 'actor', 'action', 'field', 'old_value', 'new_value', 'reason'].join(','))
    for (const e of rows) {
      const d = evData(e)
      const ext = extById.get(e.case_id) || ''
      const scrub = (v) => (v != null && ext && String(v) === ext) ? '[contact]' : (v == null ? '' : String(v))
      const field = d.field || (d.from != null || d.to != null ? 'status' : (d.claimed_by != null ? 'assignee' : ''))
      const fieldSafe = field && AUDIT_SAFE_ACTIONS.has(field)
      const oldVal = fieldSafe ? (d.from != null ? d.from : (d.was != null ? named(d.was) : (d.old != null ? d.old : ''))) : ''
      const newVal = fieldSafe ? (d.to != null ? scrub(d.to) : (d.claimed_by != null ? named(d.claimed_by) : (d.new != null ? d.new : ''))) : ''
      const reason = d.reason || ''
      lines.push([
        csvCell(refById.get(e.case_id) || e.case_id),
        csvCell(fmtTimeLocal(Number(e.created_at))),
        csvCell(e.actor || ''),
        csvCell(e.kind || ''),
        csvCell(field),
        csvCell(scrub(oldVal)),
        csvCell(newVal),
        csvCell(reason),
      ].join(','))
    }
    if (truncated) {
      lines.push(caseyText("src/dashboard/routes/reports.js#w0"))
      res.setHeader('X-Audit-Truncated', 'true')
    }
    lines.push('# Generated ' + fmtTimeLocal(Date.now()))
    res.setHeader('Content-Type', 'text/csv')
    res.setHeader('Content-Disposition', `attachment; filename="${brandSlug()}-audit-trail.csv"`)
    res.send(lines.join('\n'))
  }
}

const TEAM_REPORT_CSS = '.chart{max-width:100%;height:auto}.lede{font-size:var(--fs-body);margin:var(--space-3) 0}.tiles{display:flex;flex-wrap:wrap;gap:var(--space-3);margin:var(--space-3) 0 var(--space-4)}.tile{border:1px solid #d8c3a8;border-radius:6px;padding:var(--space-3);flex:1 1 9rem;min-width:0}.tile .num{font-size:var(--fs-xl);font-weight:600}.tile .lbl{color:#5a6674;font-size:var(--fs-tiny)}'
const NO_AREA = 'unknown'
const STAGE_TEXT = {
  new: 'src/dashboard/routes/reports.js#w41',
  triaging: 'src/dashboard/routes/reports.js#w42',
  in_progress: 'src/dashboard/routes/reports.js#w43',
  waiting: 'src/dashboard/routes/reports.js#w44',
  resolved: 'src/dashboard/routes/reports.js#w45',
  closed: 'src/dashboard/routes/reports.js#w46',
}
const STAGE_ORDER = Object.keys(STAGE_TEXT)

const CHART_BAR = '#a0521f'
const CHART_CLOSED = '#2f6f4f'
const CHART_AXIS = '#5a6674'
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const shortDay = (key) => { const [, m, d] = key.split('-'); return `${Number(d)} ${MONTH_SHORT[Number(m) - 1]}` }
const lastDays = (now, days) => Array.from({ length: days }, (_, i) => new Date(now - (days - 1 - i) * 86400000).toISOString().slice(0, 10))

function barChartSvg(rows, { esc, ariaLabel, axisLabel }) {
  const width = 440, labelW = 130, valueW = 44, rowH = 30
  const plotW = width - labelW - valueW
  const max = Math.max(1, ...rows.map((r) => r.value))
  const body = rows.map((r, i) => {
    const y = i * rowH
    const w = Math.round((r.value / max) * plotW)
    return `<text x="0" y="${y + 18}" font-size="15">${esc(r.label)}</text>`
      + `<rect x="${labelW}" y="${y + 5}" width="${w}" height="18" fill="${CHART_BAR}"></rect>`
      + `<text x="${labelW + w + 6}" y="${y + 18}" font-size="15">${esc(String(r.value))}</text>`
  }).join('')
  const height = rows.length * rowH + 26
  return `<svg class="chart" role="img" aria-label="${esc(ariaLabel)}" viewBox="0 0 ${width} ${height}" width="${width}">`
    + `<line x1="${labelW}" y1="0" x2="${labelW}" y2="${rows.length * rowH}" stroke="${CHART_AXIS}"></line>`
    + body
    + `<text x="${labelW}" y="${height - 6}" font-size="14" fill="${CHART_AXIS}">${esc(axisLabel)}</text>`
    + '</svg>'
}

function lineChartSvg(days, opened, closed, max, { esc, ariaLabel }) {
  const width = 440, height = 230, padL = 44, padR = 12, padT = 12, padB = 30
  const plotW = width - padL - padR, plotH = height - padT - padB
  const x = (i) => (days.length < 2 ? padL + plotW / 2 : padL + (i * plotW) / (days.length - 1))
  const y = (v) => padT + plotH - (v / max) * plotH
  const line = (vals, color) => `<path d="${vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="2"></path>`
    + vals.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3" fill="${color}"></circle>`).join('')
  const step = Math.max(1, Math.ceil((days.length - 1) / 3))
  const labelled = days.map((_, i) => i).filter((i) => i === 0 || i === days.length - 1 || (i % step === 0 && days.length - 1 - i >= step))
  return `<svg class="chart" role="img" aria-label="${esc(ariaLabel)}" viewBox="0 0 ${width} ${height}" width="${width}">`
    + `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="${CHART_AXIS}"></line>`
    + `<line x1="${padL}" y1="${padT + plotH}" x2="${width - padR}" y2="${padT + plotH}" stroke="${CHART_AXIS}"></line>`
    + `<text x="${padL - 6}" y="${padT + plotH}" font-size="14" text-anchor="end" fill="${CHART_AXIS}">0</text>`
    + `<text x="${padL - 6}" y="${padT + 10}" font-size="14" text-anchor="end" fill="${CHART_AXIS}">${max}</text>`
    + labelled.map((i) => `<text x="${x(i).toFixed(1)}" y="${height - 8}" font-size="14" text-anchor="${i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}" fill="${CHART_AXIS}">${esc(shortDay(days[i]))}</text>`).join('')
    + line(opened, CHART_BAR) + line(closed, CHART_CLOSED)
    + '</svg>'
}

export function renderTeamReport(r, deps, series = { opened_by_day: {}, closed_by_day: {} }) {
  const { esc, fmtTimeLocal, printableReportRow, printableReportTable, printableReport } = deps
  const days = r.period_days
  const title = caseyText("src/dashboard/routes/reports.js#w5", [BRAND.name])
  const p = (text) => `<p>${esc(text)}</p>`
  const countOf = (place) => (r.by_area.find(a => a.place === place) || { count: 0 }).count
  const breaches = Object.values(r.breaches).reduce((n, c) => n + c, 0)
  const operators = r.by_operator
  const sumOf = (key) => operators.reduce((n, o) => n + (o[key] || 0), 0)
  const stageRows = Object.entries(r.by_stage)
    .sort(([a], [b]) => (STAGE_ORDER.indexOf(a) + 1 || STAGE_ORDER.length + 1) - (STAGE_ORDER.indexOf(b) + 1 || STAGE_ORDER.length + 1))
    .map(([s, n]) => ({ label: STAGE_TEXT[s] ? caseyText(STAGE_TEXT[s]) : s, value: n }))
  const areaRows = r.by_area
    .filter(a => a.place !== NO_AREA && a.place !== SPARSE_BUCKET_KEY)
    .slice(0, 20)
    .map(a => printableReportRow([a.place, String(a.count)]))
  const dates = lastDays(r.generated_at, days)
  const opened = dates.map((k) => series.opened_by_day[k] || 0)
  const closed = dates.map((k) => series.closed_by_day[k] || 0)
  const chartMax = Math.max(1, ...opened, ...closed)
  const located = r.by_area.reduce((n, a) => n + a.count, 0) - countOf(NO_AREA)
  const tiles = [
    [r.totals.open, caseyText("src/dashboard/routes/reports.js#w31")],
    [r.opened_this_period, caseyText("src/dashboard/routes/reports.js#w32", [days])],
    [r.closed_this_period, caseyText("src/dashboard/routes/reports.js#w33", [days])],
    [breaches, caseyText("src/dashboard/routes/reports.js#w34")],
  ].map(([n, l]) => `<div class="tile"><div class="num">${esc(String(n))}</div><div class="lbl">${esc(l)}</div></div>`).join('')
  const sections = [
    `<h1>${esc(title)}</h1>`,
    `<p class="meta">Generated ${esc(fmtTimeLocal(Math.floor(r.generated_at / 1000)))}. Covers the last ${esc(days)} days.</p>`,
    `<p class="lede">${esc(caseyText("src/dashboard/routes/reports.js#w30", [r.totals.open, r.totals.all, days, r.opened_this_period, r.closed_this_period]))}</p>`,
    `<div class="tiles">${tiles}</div>`,
  ]
  if (r.median_first_response_ms != null && r.p90_first_response_ms != null) {
    sections.push(p(caseyText("src/dashboard/routes/reports.js#w35", [msToHrs(r.median_first_response_ms), msToHrs(r.p90_first_response_ms)])))
  }
  sections.push(`<h2>By stage</h2>${stageRows.length
    ? barChartSvg(stageRows, { esc, ariaLabel: caseyText("src/dashboard/routes/reports.js#w54"), axisLabel: caseyText("src/dashboard/routes/reports.js#w47") }) + p(caseyText("src/dashboard/routes/reports.js#w48", [r.totals.all]))
    : '<p>none</p>'}`)
  sections.push(`<h2>${esc(caseyText("src/dashboard/routes/reports.js#w49"))}</h2>`
    + `<p class="meta"><span style="color:${CHART_BAR}">&#9632;</span> ${esc(caseyText("src/dashboard/routes/reports.js#w50"))} &nbsp; <span style="color:${CHART_CLOSED}">&#9632;</span> ${esc(caseyText("src/dashboard/routes/reports.js#w51"))}</p>`
    + lineChartSvg(dates, opened, closed, chartMax, { esc, ariaLabel: caseyText("src/dashboard/routes/reports.js#w55") })
    + p(caseyText("src/dashboard/routes/reports.js#w56", [chartMax]))
    + p(caseyText("src/dashboard/routes/reports.js#w53", [r.opened_this_period, r.closed_this_period, days])))
  sections.push(`<h2>Hotspots by area</h2>${p(caseyText("src/dashboard/routes/reports.js#w52", [located, r.by_area.reduce((n, a) => n + a.count, 0)]))}${printableReportTable(['area', 'cases'], areaRows)}`)
  if (r.by_area.length > 20) sections.push(`<p class="meta">Showing 20 of ${esc(r.by_area.length)} areas. The CSV export lists all of them.</p>`)
  if (countOf(NO_AREA)) sections.push(p(caseyText("src/dashboard/routes/reports.js#w36", [countOf(NO_AREA)])))
  if (countOf(SPARSE_BUCKET_KEY)) sections.push(p(caseyText("src/dashboard/routes/reports.js#w37", [countOf(SPARSE_BUCKET_KEY)])))
  if (operators.length) {
    sections.push(`<h2>Team workload</h2>${p(caseyText("src/dashboard/routes/reports.js#w38", [sumOf('open_assigned'), sumOf('stale_claims'), sumOf('replies_24h')]))}`)
  }
  return printableReport(title, sections.join(''), TEAM_REPORT_CSS)
}

export function getReportHtml(deps) {
  return async (req, res) => {
    if (!deps.authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const { report: r, series } = await gatherReport(deps, reportDays(req))
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.send(renderTeamReport(r, deps, series))
  }
}

export function getHandover(deps) {
  const { authed, esc, fmtTimeLocal, printableReportRow, printableReportTable, printableReport } = deps
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const h = await gatherHandover(deps)
    if (req.query.format !== 'html') return res.json(h)
    const secs = (ms) => Math.floor(ms / 1000)
    const row = printableReportRow
    const tbl = printableReportTable
    const sinceTxt = h.since ? fmtTimeLocal(secs(h.since)) + (h.since_by ? ` (by ${esc(h.since_by)})` : '') : caseyText("src/dashboard/routes/reports.js#w17")
    const title = caseyText("src/dashboard/routes/reports.js#w18", [BRAND.name])
    const body = `<h1>${esc(title)}</h1>`
      + `<p class="meta">Generated ${esc(fmtTimeLocal(secs(h.generated_at)))}. Covers everything since ${esc(sinceTxt)}.</p>`
      + `<h2>Needs attention (${h.attention.length})</h2>`
      + tbl(['ref', 'subject', 'channel', 'owner', 'why'], h.attention.map(a => row([a.ref, a.subject, a.channel, a.assignee || '-', a.reason])))
      + `<h2>Open handoffs not yet taken (${h.handoffs.length})</h2>`
      + tbl(['ref', 'subject', 'channel', 'owner'], h.handoffs.map(a => row([a.ref, a.subject, a.channel, a.assignee || '-'])))
      + `<h2>Unsent drafts (${h.drafts.length})</h2>`
      + tbl(['ref', 'subject', 'channel'], h.drafts.map(a => row([a.ref, a.subject, a.channel])))
      + `<h2>Touched this shift (${h.touched.length})</h2>`
      + tbl(['when', 'ref', 'subject', caseyText("src/dashboard/routes/reports.js#w24")], h.touched.map(a => row([fmtTimeLocal(secs(a.at)), a.ref, a.subject, `${a.last_kind}${a.last_actor ? ' by ' + a.last_actor : ''}`])))
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.send(printableReport(title, body))
  }
}

export function postStartShift({ store, authed, actingOperator }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const m = await store.startShift(actingOperator(req))
    res.json({ ok: true, ts: m.ts, by: m.by })
  }
}

export function getUnreplied({ store, authed, isOpenCase }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const open = (await store.listCases({}, { limit: 10000, offset: 0 }))
      .filter(c => isOpenCase(c) && tagList(c).includes('ai-offline'))
    open.sort((a, b) => (b.last_event_at || b.updated_at || 0) - (a.last_event_at || a.updated_at || 0))
    const shown = open.slice(0, UNREPLIED_ROW_CAP)
    const named = await assigneeNamer(store, shown)
    const items = shown.map(c => ({
      id: c.id, ref: c.ref, subject: c.subject || '', channel: c.channel,
      status: c.status, assignee: named(c.assignee || ''),
      last_event_at: c.last_event_at || c.updated_at || c.created_at || 0,
    }))
    res.json({ total: open.length, shown: items.length, items })
  }
}

export function getFlaggedReplies({ store, authed }) {
  return async (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: 'unauthorized' })
    const flagged = (await store.listCases({}, { limit: 10000, offset: 0 }))
      .filter(c => tagList(c).includes('flagged-reply'))
    flagged.sort((a, b) => (b.last_event_at || b.updated_at || 0) - (a.last_event_at || a.updated_at || 0))
    const page = flagged.slice(0, FLAGGED_ROW_CAP)
    const items = []
    const pageEvents = await store.listEventsByCase(page.map(c => c.id), { perCaseLimit: 500 }).catch(() => new Map())
    for (const c of page) {
      const events = pageEvents.get(c.id) || []
      const flags = events.filter(e => e.kind === 'observation' && e.text?.startsWith('FLAGGED REPLY'))
      for (const f of flags) {
        const data = evData(f)
        items.push({
          case_id: c.id, ref: c.ref, channel: c.channel,
          flagged_text: data.flagged_text || '', reason: data.reason || '',
          flagged_at: f.created_at, by: data.by || '',
        })
      }
    }
    items.sort((a, b) => (b.flagged_at || 0) - (a.flagged_at || 0))
    res.json({ total: flagged.length, shown: items.length, items })
  }
}

const ROUTES = [
  ['get', '/api/stats', getStats],
  ['get', '/api/fleet-health', getFleetHealth],
  ['get', '/api/overview', getOverview],
  ['get', '/api/operators/workload', getWorkload],
  ['get', '/api/report.csv', getReportCsv],
  ['get', '/api/report.json', getReportJson],
  ['get', '/api/audit.csv', getAuditCsv],
  ['get', '/api/report.html', getReportHtml],
  ['get', '/api/handover', getHandover],
  ['post', '/api/handover/start-shift', postStartShift],
  ['get', '/api/unreplied', getUnreplied],
  ['get', '/api/flagged-replies', getFlaggedReplies],
]

export function registerReports(app, deps) {
  mountRoutes(app, deps, ROUTES)
}
