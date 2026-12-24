import assert from 'node:assert/strict';
import { loadSrc } from './lib/load-src.mjs';

const m = loadSrc('table-regressions', {
  'src/lib/scriptWrites.ts': '*',
  'src/lib/rowPages.ts': '*',
  'src/lib/decimalAggregate.ts': '*',
  'src/lib/tableWrite.ts': '*',
  'src/lib/queryHistory.ts': '{ appendHistoryEntry }',
  'src/store/tableMetadata.ts': '*',
});
const writes = [];
const first = m.saveScript('demo', async () => { writes.push(1); throw Error('disk'); }, 'busy');
const second = m.saveScript('demo', async () => { writes.push(2); }, 'busy');
await assert.rejects(m.withScriptLock('demo', async () => {}, 'busy'), /busy/);
await assert.rejects(first, /disk/);
await m.flushScriptWrites();
await second;
assert.deepEqual(writes, [1, 2]);
await m.withScriptLock('demo', async () => {
  await assert.rejects(m.withScriptLock('demo', async () => {}, 'busy'), /busy/);
  await assert.rejects(m.saveScript('demo', async () => {}, 'busy'), /busy/);
}, 'busy');

const base = new m.RowPages().append([[1, 'before', null]]);
const rows = base.append([[2, 'other', 3]]);
assert.equal(base.length, 1);
assert.equal(rows.at(0), base.at(0));
assert.equal(rows.at(1)[0], 2);
assert.equal(rows.at(2), undefined);
assert.equal(m.refreshLimit(200, 20000, 500), 800);
assert.equal(m.refreshLimit(200, 600, 599), 600);
for (const [fn, input, expected] of [
  ['sum', [0.1, '0.2'], 0.3],
  ['sum', ['9007199254740993', '0.1'], '9007199254740993.1'],
  ['median', ['-2', '0.11', '1.11', '40'], 0.61],
  ['avg', ['1.2e-2', '-0.013'], -0.0005],
]) {
  const agg = m.accumulator(fn);
  input.forEach(agg.add);
  assert.equal(agg.finish().value, expected);
}
const columns = ['id', 'label', 'value'].map((name, i) => ({name, dataType: 'text', isPrimaryKey: !i}));
const target = { kind: 'sqlite', connId: 'test', table: 'items', database: 'main', schema: 'main', transactional: true };
const plan = (changes, metadata = columns, db = target) => m.planTableWrite(db, metadata, { columns, rows },
  'id > 0', { edits: [], columns: [], inserts: [], deletes: [], ...changes }, key => key);
const edits = [{row: 0, column: 1, newValue: 'changed'}];
assert.equal(plan({edits}).bound.length, 1);
const mixed = plan({ edits: [...edits, {row: 0, column: 2, newValue: 5}], deletes: [1], inserts: [[3, null, undefined]] });
assert.deepEqual(mixed.expect, [1, 1, 1]);
assert.match(mixed.statements[1], /IS NULL/);
assert.match(mixed.statements[2], /NULL/);
assert.doesNotMatch(mixed.statements[2], /"value"/i);
const bulk = [{column: 1, value: null}, {column: 2, value: 42}];
assert.equal(plan({ columns: bulk }).statements.length, 1);
assert.throws(() => plan({ edits, columns: bulk }), /columnConflict/);
const noKey = columns.map(col => ({...col, isPrimaryKey: false}));
assert.throws(() => plan({ deletes: [0] }, noKey, {...target, transactional: false}), /uniqueRequired/);
assert.doesNotMatch(plan({ deletes: [0] }, noKey).statements[0], /LIMIT/i);
assert.equal(m.supportsAtomicWrites('mysql', true, 'MyISAM'), false);
assert.equal(m.supportsAtomicWrites('mysql', true, 'InnoDB'), true);
assert.equal(m.supportsAtomicWrites('mysql', false, 'InnoDB'), false);

const tab = {...target, id:'1', kind:'table', objectKind:'table'};
const info = {name:'items', kind:'table', comment:'visible'};
const key = 'c:test/d:main/t:items';
const nodes = {[key]: {...tab, objectInfo:info}};
const tabs = m.reconcileTableTabs([tab, {...tab, id:'2', connId:'other'}], nodes);
assert.equal(tabs[0].objectInfo.comment, 'visible');
assert.equal(tabs[1].objectInfo, undefined);
assert.deepEqual(m.publishTableDetails(tabs, nodes, '1', undefined, {...info,comment:'late'}), {});
const cleared = m.publishTableDetails(tabs, nodes, '1', tabs[0].objectInfo, {...info, comment:null});
assert.equal(cleared.nodes[key].objectInfo.comment, null);
assert.equal(cleared.tabs[0].objectInfo.comment, null);
const entry = {sql: 'SELECT 1', status:'ok', elapsedMs:1, connId:'test', connName:'test'};
assert.deepEqual(m.appendHistoryEntry([], {...entry,sql:'ALTER USER demo IDENTIFIED BY ?'}), []);
assert.equal(m.appendHistoryEntry([], {...entry, error:"invalid 'example'"} )[0].error, 'invalid …');
console.log('Verified mixed writes, rollback contracts, exact arithmetic, row pages, metadata identity and history filtering.');
