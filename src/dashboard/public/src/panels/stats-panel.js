import * as webjsx from '/design/vendor/webjsx/index.js';
import { Panel } from '/design/src/components/content/panel.js';
import { Table } from '/design/src/components/content/table.js';
import { Alert } from '/design/src/components/content/feedback.js';
import { Kpi } from '/design/src/components/content/charts.js';
import { state } from '../state.js';
import { createPanelLoader } from './panel-load.js';
import { fetchStats } from '../api.js';
import { word } from '../words.js';
import { summariseIntake } from './stats-summary.js';

const h = webjsx.createElement;

const MODE_KEY = { channel: 'ui.stats_panel_mode_channel', manual: 'ui.stats_panel_mode_manual', public_form: 'ui.stats_panel_mode_public_form', unknown: 'ui.stats_panel_mode_unknown' };
const modeLabel = (m) => (MODE_KEY[m] ? word(MODE_KEY[m]) : m);

const loader = createPanelLoader({
    what: () => word('ui.stats_panel_what'),
    label: () => word('ui.stats_panel_loading'),
    fetch: fetchStats,
    apply: (j) => { state._stats = j; },
});

function statRow(mode, s) {
    const fieldsPct = s.total_fields ? Math.round(((s.avg_filled ?? 0) / s.total_fields) * 100) : 0;
    const essentialPct = s.vc_total ? Math.round(((s.avg_vc_filled ?? 0) / s.vc_total) * 100) : 0;
    return [modeLabel(mode), String(s.count), `${fieldsPct}%`, String(s.vc_complete ?? 0), `${essentialPct}%`];
}

export function StatsPanel() {
    loader.ensureLoaded();
    const body = loader.slot(() => {
        const j = state._stats;
        const modes = j ? Object.keys(j.by_mode || {}) : [];
        if (!modes.length) return Alert({ kind: 'info', children: word('ui.stats_panel_none') });
        const sum = summariseIntake(j.by_mode);
        return h('div', { class: 'ds-stats' },
            h('p', { class: 'ds-stats-lede' }, word('ui.stats_panel_lede', { total: sum.total, ready: sum.ready, form: sum.formPct })),
            Kpi({ items: [
                [sum.total, word('ui.stats_panel_tile_reports')],
                [sum.ready, word('ui.stats_panel_tile_ready')],
                [`${sum.formPct}%`, word('ui.stats_panel_tile_form')],
                [`${sum.essentialPct}%`, word('ui.stats_panel_tile_essential')],
            ] }),
            h('div', { class: 'ds-stats-table' }, Table({
                headers: [word('ui.stats_panel_h_source'), word('ui.stats_panel_h_count'), word('ui.stats_panel_h_fields'), word('ui.stats_panel_h_visit_ready'), word('ui.stats_panel_h_essential')],
                rows: modes.map((m) => statRow(m, j.by_mode[m])),
            })));
    });
    return Panel({ title: word('ui.stats_panel_title'), children: [body] });
}
