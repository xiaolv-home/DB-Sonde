/* The browser receives grouped data, never SQL or source records. A selection
 * is applied before grouping, sort and Top N, including on every drill step. */
(function (root) {
  "use strict";
  const labels = new Intl.Collator("zh-CN", { numeric: true });
  const cache = new WeakMap();
  function choices(table, field) {
    let index = cache.get(table);
    if (!index) { index = new Map(); cache.set(table, index); }
    if (index.has(field)) return index.get(field);
    const i = table.columns.indexOf(field);
    const values = new Set();
    if (i >= 0) for (const row of table.rows) {
      if (row[i] != null && row[i] !== "") values.add(String(row[i]));
    }
    const result = Array.from(values).sort(labels.compare);
    index.set(field, result);
    return result;
  }

  function select(table, state, path) {
    const predicates = [];
    for (const [field, want] of Object.entries(state)) {
      const i = table.columns.indexOf(field);
      if (Array.isArray(want)) {
        if (!want.length) continue;
        const values = new Set(want);
        predicates.push(row => row[i] != null && values.has(String(row[i])));
      } else if (want) {
        predicates.push(row => {
          const day = String(row[i] || "").slice(0, 10);
          return day.length === 10 && day >= want.from && day <= want.to;
        });
      }
    }
    for (const item of path) {
      const i = table.columns.indexOf(item.dimension);
      predicates.push(row => i >= 0 && String(row[i] == null ? "NULL" : row[i]) === String(item.value));
    }
    return predicates.length ? table.rows.filter(row => predicates.every(match => match(row))) : table.rows;
  }

  function project(table, plan, state, path, dimensions) {
    const column = field => {
      const i = table.columns.indexOf(field);
      if (i < 0) throw new Error("快照缺少字段 " + field);
      return i;
    };
    const columns = dimensions.concat(plan.measures.map(m => m.field));
    if (!table.rows.length) return { columns, rows: [] };
    const dims = dimensions.map(column);
    const metrics = plan.measures.map(m => ({
      i: column(m.field), agg: m.agg, weight: m.weight ? column(m.weight) : -1,
    }));
    const groups = new Map();
    for (const row of select(table, state, path)) {
      const keys = dims.map(i => row[i]);
      const key = JSON.stringify(keys);
      let acc = groups.get(key);
      if (!acc) {
        acc = { row: keys.concat(metrics.map(() => null)), counts: metrics.map(() => 0) };
        groups.set(key, acc);
      }
      metrics.forEach((m, j) => {
        if (row[m.i] == null) return;
        const value = Number(row[m.i]);
        const out = dims.length + j;
        const prev = acc.row[out];
        if (m.agg === "min") acc.row[out] = prev == null ? value : Math.min(prev, value);
        else if (m.agg === "max") acc.row[out] = prev == null ? value : Math.max(prev, value);
        else if (m.agg === "avg") {
          const count = Number(row[m.weight]);
          acc.row[out] = (prev || 0) + value * count;
          acc.counts[j] += count;
        } else acc.row[out] = (prev || 0) + value;
      });
    }
    const rows = Array.from(groups.values(), acc => {
      acc.counts.forEach((count, j) => { if (count) acc.row[dims.length + j] /= count; });
      return acc.row;
    });
    const order = (plan.orderBy || []).filter(s => columns.includes(s.name));
    if (!order.length && plan.topN && metrics.length) order.push({ name: columns[dims.length], dir: "desc" });
    const keys = order.map(s => ({ i: columns.indexOf(s.name), dir: s.dir }));
    if (keys.length) rows.sort((a, b) => {
      for (const { i, dir } of keys) {
        const delta = root.__DASH_ORDER__.compareTableValues(a[i], b[i], dir);
        if (delta) return delta;
      }
      return 0;
    });
    return { columns, rows: plan.topN > 0 ? rows.slice(0, plan.topN) : rows };
  }

  function view(bw, state) {
    const data = bw.data;
    if (!data.base) return bw;
    const plan = bw.filterPlan;
    const active = Object.values(state).some(v => Array.isArray(v) ? v.length : !!v);
    const base = plan ? project(data.base, plan, state, [], plan.dimensions)
      : { ...data.base, rows: select(data.base, state, []) };
    const drill = (level, path) => {
      if (plan) return project(data.base, plan, state, path, [bw.drillDimensions[level]]);
      const source = (data.levels || [])[level];
      if (!source) return;
      return { ...source, rows: select(source, state, path) };
    };
    // Don't compare a filtered value with a prior period covering all stores.
    return { ...bw, drill, data: { base, comparison: active ? undefined : data.comparison } };
  }

  root.__DASH_SNAPSHOT__ = { view, choices };
})(globalThis);
