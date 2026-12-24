#!/usr/bin/env node
/* 表「数据」页的「导出 CSV」:导出的是筛选后的**全部**行,不是已加载的那一页。 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';
import { loadSrc } from './lib/load-src.mjs';

const { buildValueFilter, exportTableData, exportWhere, serializeResult, buildQueryResultXlsxBytes } = loadSrc('table-export', {
  'src/lib/sql.ts': '{ buildValueFilter }',
  'src/lib/tableExport.ts': '{ exportTableData, exportWhere }',
  'src/lib/export.ts': '{ serializeResult }',
  'src/lib/xlsx.ts': '{ buildQueryResultXlsxBytes }',
});

const columns = [{ name: 'id' }, { name: 'store_uid' }];
const table = (n) => ({ columns, rows: Array.from({ length: n }, (_, i) => [i + 1, '76251672']), elapsedMs: 0 });

async function run({ count, rows, max = 10 }) {
  const calls = [];
  const saved = [];
  const outcome = await exportTableData({
    kind: 'sqlite', database: '', schema: '', table: 'stores', selection: { where: 'id > 0' },
    run: async (sql, maxRows) => {
      calls.push([sql, maxRows]);
      return sql.startsWith('SELECT COUNT') ? { columns: [{ name: 'n' }], rows: [[count]], elapsedMs: 0 } : table(rows ?? count);
    },
    save: async (result) => { saved.push(result); return '/Downloads/t.csv'; },
    max,
  });
  return { outcome, calls, saved };
}

{ // 正常:先数、再一次取全,整份交给保存
  const { outcome, calls, saved } = await run({ count: 426, max: 500 });
  assert.deepEqual(outcome, { kind: 'saved', count: 426, path: '/Downloads/t.csv' });
  assert.deepEqual(calls, [
    ['SELECT COUNT(*) AS n FROM "stores" WHERE id > 0', 1],
    ['SELECT *\nFROM "stores"\nWHERE id > 0\nLIMIT 501 OFFSET 0', 501],
  ]);
  assert.equal(saved[0].rows.length, 426, '导出全部匹配行,不是一页');
  const csv = serializeResult(saved[0], 'csv').split('\r\n');
  assert.equal(csv.length, 427);
  assert.equal(csv[0], 'id,store_uid');
}
{ // 超上限:只数不取
  const { outcome, calls, saved } = await run({ count: 11 });
  assert.deepEqual(outcome, { kind: 'tooMany', count: 11 });
  assert.equal(calls.length, 1, '数出来超了就别再去拉数据');
  assert.equal(saved.length, 0);
}
{ // 数的时候没超,取的时候表里又进了数据:照样拒,不截断
  const { outcome, saved } = await run({ count: 10, rows: 11 });
  assert.deepEqual(outcome, { kind: 'tooMany', count: 11 });
  assert.equal(saved.length, 0);
}
{ // 正好等于上限可以导
  const { outcome } = await run({ count: 10 });
  assert.equal(outcome.kind, 'saved');
}
{ // 没数据不生成空文件
  const { outcome, calls, saved } = await run({ count: 0 });
  assert.deepEqual(outcome, { kind: 'empty' });
  assert.equal(calls.length, 1);
  assert.equal(saved.length, 0);
}

// Use an actual SQL engine and read the generated workbook, including duplicate
// comments, a quoted identifier and filter/sort columns omitted from the file.
const pg = new PGlite();
try {
  await pg.exec(`
    CREATE TABLE sample (id int, region text, amount numeric, "store""code" text);
    INSERT INTO sample VALUES (1, 'west', 10.5, '0001'), (2, 'east', 11, '0002'),
      (3, 'east', 19.5, '0003'), (4, 'south', 30, '0004'), (5, 'west', NULL, '0005');
  `);
  await pg.exec("CREATE TABLE markers (label text, n numeric); INSERT INTO markers VALUES ('A!_%',1.00000000000000001),('A!xy',1),(NULL,NULL)");
  const matching = async clause => (await pg.query("SELECT label FROM markers WHERE " + clause)).rows.map(r => r.label);
  assert.deepEqual(await matching(buildValueFilter('postgres','label','!_%','like')), ['A!_%']);
  assert.deepEqual(await matching(buildValueFilter('postgres','n','1.00000000000000001','=','numeric')), ['A!_%']);
  assert.deepEqual(await matching(buildValueFilter('postgres','n','00000','like')), ['A!_%']);
  assert.deepEqual(await matching(buildValueFilter('postgres','label',null,'=')), [null]);
  assert.throws(() => buildValueFilter('postgres','label',null,'>'), /NULL/);
  const pattern = exportWhere('postgres', '', [
    { column: { name: 'n', typeName: 'numeric' }, op: 'LIKE', value: '1.000%' },
  ]);
  assert.deepEqual(await matching(pattern), ['A!_%']);
  const source = { kind: 'postgres', database: '', schema: 'public', table: 'sample',
    orderBy: [{ column: 'id', dir: 'desc' }], stableBy: ['id'] };
  const where = exportWhere('postgres', "region='east' OR region='west'", [
    { column: { name: 'amount', typeName: 'numeric' }, op: '>=', value: '11' },
    { column: { name: 'amount', typeName: 'numeric' }, op: 'IS NOT NULL', value: '' },
  ]);
  const result = await exportTableData({
    ...source, selection: { where, fields: [{ name: 'store"code', header: '门店' }, { name: 'amount', header: '门店' }] },
    run: async sql => {
      const r = await pg.query(sql, [], { rowMode: 'array' });
      return { columns: r.fields.map(f => ({ name: f.name, typeName: f.name === 'amount' ? 'numeric' : 'text' })), rows: r.rows };
    },
    save: async r => {
      assert.equal(r.columns[1].typeName, 'numeric');
      assert.deepEqual(r.columns.map(c => c.name), ['门店', '门店']);
      assert.equal(r.rows[0][0], '0003');
      const bytes = await buildQueryResultXlsxBytes('table', r);
      const python = process.platform === 'win32' ? 'python' : 'python3';
      const probe = spawnSync(python, ['-c', `
import io, sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as book:
    strings = [e.text for e in ET.fromstring(book.read("xl/sharedStrings.xml")).findall(".//{*}t")]
    rows = ET.fromstring(book.read("xl/worksheets/sheet1.xml")).findall(".//{*}row")
    def value(cell):
        v = cell.find("{*}v").text
        return strings[int(v)] if cell.get("t") == "s" else float(v)
    assert [[value(c) for c in row] for row in rows] == [["门店", "门店"], ["0003", 19.5], ["0002", 11]]
`], { input: bytes, encoding: 'utf8' });
      assert.equal(probe.status, 0, probe.stderr || String(probe.error));
      return 'sample.xlsx';
    },
  });
  assert.deepEqual(result, { kind: 'saved', count: 2, path: 'sample.xlsx' });
  await assert.rejects(exportTableData({ ...source, selection: { where: '', fields: [] } }), /选择/);
  assert.equal(exportWhere('mysql', '', [{ column: { name: 'store`id', typeName: 'BIGINT' }, op: '=', value: '90071992547409931' }]), '`store``id` = 90071992547409931');
  assert.equal(exportWhere('sqlite', '', [{ column: { name: 'name', typeName: 'text' }, op: '=', value: "O'Brien" }]), "\"name\" = 'O''Brien'");
} finally { await pg.close(); }

for (const count of [undefined, null, '', '  ', 'NaN', '1.2', -1]) {
  await assert.rejects(run({count, rows: 1}), /行数/);
}
console.log('table export ok');
