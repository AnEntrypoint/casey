export function summariseIntake(byMode) {
  const modes = Object.values(byMode || {}).filter((s) => s && s.count > 0);
  const total = modes.reduce((n, s) => n + s.count, 0);
  const ready = modes.reduce((n, s) => n + (s.vc_complete || 0), 0);
  const fieldsTotal = Math.max(0, ...modes.map((s) => s.total_fields || 0));
  const essentialTotal = Math.max(0, ...modes.map((s) => s.vc_total || 0));
  const weighted = (key) => (total ? modes.reduce((n, s) => n + (s[key] || 0) * s.count, 0) / total : 0);
  const percent = (avg, of) => (of ? Math.round((avg / of) * 100) : 0);
  return {
    total,
    ready,
    formPct: percent(weighted('avg_filled'), fieldsTotal),
    essentialPct: percent(weighted('avg_vc_filled'), essentialTotal),
  };
}
