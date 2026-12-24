import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';

// Execute the real export SQL, then use the browser's actual reducer on its rows.
export async function checkOfflineFilters({ bakeDashboard, buildDashboardHtml, resolveWidgetDatasets, parseDashboardHtml }) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE sales(stat_date TEXT, region TEXT, boss TEXT, store TEXT, amount REAL);");
    const insert = db.prepare("INSERT INTO sales VALUES(?,?,?,?,?)");
    for (const row of [
      ['2025-12-31', '北京', '甲', 'A店', 10000],
      ['2026-01-01', '北京', '甲', 'A店', 7000],
      ['2026-01-11', '北京', '甲', 'A店', 4],
      ['2026-01-11', '北京', '甲', 'A店', 6],
      ['2026-01-31 23:59:59', '北京', '乙', 'A二店', 20],
      ['2026-01-31', '天津', '丙', 'A三店', 12],
      ['2026-01-31', '北京', '甲', 'B不可见', 9000],
      ['2026-02-01', '北京', '甲', 'A店', 40],
      ['2026-01-15', '其它', '丁', 'A范围外', 8000],
      ['2026-02-16', '天津', '丙', 'A三店', 5000],
    ]) insert.run(...row);
    globalThis.__readFixture = sql => {
      const stmt = db.prepare(sql);
      return { columns: stmt.columns().map(c => ({ name: c.name })), rows: stmt.all().map(row => Object.values(row)), truncated: false };
    };
    const dataset = { id: 'sales', connectionId: 'fixture', database: 'db', name: '销售',
      source: { kind: 'sql', sql: 'SELECT * FROM sales' },
      fields: ['stat_date', 'region', 'boss', 'store', 'amount'].map((name,i) => ({
        name, role: i === 4 ? 'measure' : 'dimension', type: i === 0 ? 'DATE' : i === 4 ? 'REAL' : 'TEXT',
        label: ['统计日期','门店战区','督导','门店','销售额'][i],
      })) };
    const pie = { type: 'pie', id: 'pie', title: '饼图', datasetId: dataset.id, visible: true,
      x: 0, y: 0, w: 8, h: 5, tabs: [], filtersEnabled: true, filterFields: ['date','region','boss','store'],
      options: { topN: 0, decimals: 2, metrics: {}, showLegend: true, chart: { drillDimensions: ['boss','store'] },
        lockedScope: { start:'2026-01-10', end:'2026-02-28' } },
      bindings: { dimension: 'region', dimensions: ['region'], measures: ['amount'], metricIds: [], secondaryMetricIds: [],
        conditions: [{ field:'region', op:'in', values:['北京','天津'] }] } };
    const avg = { ...pie, id:'avg', title:'平均值', type:'kpi', x:8, w:4,
      bindings:{ ...pie.bindings, aggregations:{ amount:'avg' } } };
    const table = { ...pie, id:'table', title:'月度汇总', type:'table', x:0, y:5, w:12,
      bindings: { ...pie.bindings, dimensions: ['stat_date','region'], grains:{ stat_date:'month' } } };
    const widgets = [pie, avg, table];
    const metricScope = { start:'2026-01-01', end:'2026-02-15' };
    const filters = [{ id:'f', kind:'text', scope:'global', field:'store', title:'门店名', datasetId:dataset.id }];
    const doc = { title:'离线回归', description:'', widgets, metricScope, filters, metrics:[],
      datasets:resolveWidgetDatasets(widgets,[dataset],()=> 'sqlite',metricScope) };
    const initial = { start:'2026-01-01', end:'2026-01-31', selections:{} };
    const { baked, warnings } = await bakeDashboard(doc, [], k=>k, { values:{ f:'a' }, components:{ pie:initial } });
    assert.deepEqual(warnings, []);
    const [b, k, t] = baked.widgets;
    const context = {};
    runInNewContext(readFileSync('src/features/dashboard/labelOrder.runtime.js','utf8'), context);
    runInNewContext(readFileSync('src/features/dashboard/export/snapshot.runtime.js','utf8'), context);
    const { view, choices } = context.__DASH_SNAPSHOT__;
    const rows = query => JSON.parse(JSON.stringify(query.rows));
    const jan = { [b.filterPlan.day]: { from: initial.start, to: initial.end } };
    assert.equal(b.range.start,'2026-01-10');
    assert.equal(b.range.end,'2026-02-15');
    assert.deepEqual(rows(view(b,{}).data.base), [['北京',70], ['天津',12]]);
    assert.deepEqual(rows(view(b,jan).data.base), [['北京',30], ['天津',12]]);
    assert.deepEqual(rows(view(b,{...jan,boss:['乙']}).data.base), [['北京',20]]);
    assert.deepEqual(rows(view(b,{...jan,region:['天津'],boss:['乙']}).data.base), []);
    assert.deepEqual(rows(view(k,jan).data.base), [[10.5]]);
    assert.deepEqual(rows(view(k,{...jan,store:['不存在']}).data.base), []);
    assert.deepEqual(rows(view(t,jan).data.base), [['2026-01','北京',30], ['2026-01','天津',12]]);
    const path = [{ dimension:'region', value:'北京' }];
    assert.deepEqual(Object.fromEntries(rows(view(b,jan).drill(0,path))), { 甲:10, 乙:20 });
    assert.deepEqual(rows(view(b,jan).drill(1,[...path,{dimension:'boss',value:'甲'}])), [['A店',10]]);
    assert.deepEqual(rows(view(b,{...jan,region:['天津']}).drill(0,path)), []);
    assert.deepEqual(rows(view({...b, filterPlan:{...b.filterPlan,topN:1}},jan).drill(0,path)), [['乙',20]]);
    assert.equal(choices(b.data.base,'store').length,3);
    // 有退货负数时,没有销售额的分组不能当成 0 抢走前一名。
    const ranked = { ...b, filterPlan: { ...b.filterPlan, topN: 1 },
      data: { base: { columns: ['region','amount'], rows: [['北京',null], ['天津',-12]] } } };
    assert.deepEqual(rows(view(ranked,{}).data.base), [['天津',-12]]);
    const html = await buildDashboardHtml(baked);
    assert(!html.includes('A范围外') && !html.includes('B不可见') && !html.includes('SELECT * FROM sales'));
    assert(html.includes('__DASH_SNAPSHOT__'));
    const back = parseDashboardHtml(html);
    assert.equal(back.filters[0].defaultValue, 'a');
    assert.deepEqual(back.metricScope, metricScope);
    assert.deepEqual(back.widgets[0].filterFields,pie.filterFields);
    // A distinct total cannot be obtained by summing daily counts. Preserve
    // the actual query selection on fallback; don't ship individual identities.
    const distinct = { ...avg, id:'unique', bindings:{ ...avg.bindings,
      measures:['store'], aggregations:{ store:'count_distinct' } } };
    const hidden = { ...table, visible:false, id:'hidden' };
    const extra = [distinct, hidden];
    const report = await bakeDashboard({ ...doc, widgets:extra,
      datasets:resolveWidgetDatasets(extra,[dataset],()=> 'sqlite',metricScope) }, [], k=>k,
      { values:{ f:'a' }, components:{ unique:{...initial, selections:{region:['北京']}} } });
    const [fixed, omitted] = report.baked.widgets;
    assert.equal(fixed.fixedView, true);
    assert.equal(fixed.data.base.rows[0][0], 2);
    assert(!omitted.data.base);
    assert(report.warnings.some(w=>w.includes('去重计数')));
    const blank = { start:'2000-01-01',end:'2000-01-31' };
    const empty = await bakeDashboard({ ...doc, widgets:[pie], metricScope:blank,
      datasets:resolveWidgetDatasets([pie],[dataset],()=> 'sqlite',blank) }, [], k=>k);
    const none = empty.baked.widgets[0];
    assert.deepEqual(rows(view(none,{}).data.base), []);
    assert(none.filterPlan.day);
    if (process.env.SONDE_OFFLINE_FIXTURE) writeFileSync(process.env.SONDE_OFFLINE_FIXTURE, html);
  } finally {
    delete globalThis.__readFixture;
    db.close();
  }
}
