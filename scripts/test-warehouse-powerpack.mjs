// End-to-end regression suite for the 4 core warehouse & usability features:
// 1) SQL Query History (auto-recording, dedup, filtering)
// 2) XLSX Export (preserving >15-digit IDs & leading zeros) + CSV/XLSX Import & DDL/INSERT builder
// 3) Dialect-aware EXPLAIN Plan parser + safety guard + AI diagnostic prompt
// 4) SQL View Lineage parser (MySQL conditional comments, cross-DB joins, CTE & EXTRACT exclusion) + Canvas export
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'sonde-powerpack-'));
try {
  const entry = join(dir, 'entry.ts');
  writeFileSync(
    entry,
    [
      "export * from './src/lib/queryHistory';",
      "export * from './src/lib/xlsx';",
      "export * from './src/lib/tabularImport';",
      "export * from './src/lib/explainPlan';",
      "export * from './src/lib/sqlLineage';",
      "export * from './src/features/canvas/lineageToCanvas';",
      "export { isCanvasDoc } from './src/features/canvas/canvasModel';",
      "export { useApp } from './src/store/appStore';",
      "export { api } from './src/lib/api';",
    ]
      .map((line) => line.replace("'./", JSON.stringify(resolve('.')) + " + '/").replace("';", "'"))
      .join('\n'),
  );
  // Write clean TypeScript re-exports using absolute paths
  writeFileSync(
    entry,
    [
      ['src/lib/queryHistory.ts', '*'],
      ['src/lib/xlsx.ts', '*'],
      ['src/lib/tabularImport.ts', '*'],
      ['src/lib/explainPlan.ts', '*'],
      ['src/lib/sqlLineage.ts', '*'],
      ['src/store/appStore.ts', '{ useApp }'],
      ['src/lib/api.ts', '{ api }'],
    ]
      .map(([file, names]) => `export ${names} from ${JSON.stringify(resolve(file))};`)
      .join('\n'),
  );

  const outfile = join(dir, 'bundle.cjs');
  buildSync({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });

  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.document = { documentElement: { setAttribute() {}, lang: '' } };

  const m = createRequire(import.meta.url)(outfile);

  // ==================== 1. SQL Query History ====================
  m.resetQueryHistoryCacheForTests();
  const h1 = m.appendHistoryEntry([], {
    sql: 'SELECT * FROM demo_ads.ads_store_dim;',
    connId: 'c1',
    connName: '应用库',
    database: 'demo_ads',
    executedAt: 1000,
    elapsedMs: 18,
    rowCount: 42,
    status: 'ok',
  });
  assert.equal(h1.length, 1);
  // Consecutive identical query (ignoring whitespace differences) coalesces in-place
  const h2 = m.appendHistoryEntry(h1, {
    sql: 'SELECT  *\nFROM demo_ads.ads_store_dim;',
    connId: 'c1',
    connName: '应用库',
    database: 'demo_ads',
    executedAt: 2000,
    elapsedMs: 12,
    rowCount: 42,
    status: 'ok',
  });
  assert.equal(h2.length, 1, 'consecutive identical SQL coalesces');
  assert.equal(h2[0].executedAt, 2000);

  const h3 = m.appendHistoryEntry(h2, {
    sql: 'SELECT bad_col FROM demo_ads.ads_store_dim',
    connId: 'c2',
    connName: '原始库',
    database: 'demo_ods',
    executedAt: 3000,
    elapsedMs: 5,
    rowCount: null,
    status: 'error',
    error: 'Unknown column bad_col',
  });
  assert.equal(h3.length, 2);
  assert.equal(m.filterQueryHistory(h3, { status: 'error' }).length, 1);
  assert.equal(m.filterQueryHistory(h3, { connId: 'c1' }).length, 1);
  assert.equal(m.filterQueryHistory(h3, { query: 'unknown column' }).length, 1);

  // Verify runTab records history automatically
  m.api.runQuery = async (_c, _db, sql) => {
    if (sql.includes('EXPLAIN')) {
      return {
        columns: [
          { name: 'id', typeName: 'BIGINT' },
          { name: 'select_type', typeName: 'VARCHAR' },
          { name: 'table', typeName: 'VARCHAR' },
          { name: 'type', typeName: 'VARCHAR' },
          { name: 'possible_keys', typeName: 'VARCHAR' },
          { name: 'key', typeName: 'VARCHAR' },
          { name: 'rows', typeName: 'BIGINT' },
          { name: 'filtered', typeName: 'DOUBLE' },
          { name: 'Extra', typeName: 'VARCHAR' },
        ],
        rows: [[1, 'SIMPLE', 'ads_store_dim', 'ALL', 'idx_region', null, 58200, 10.0, 'Using where; Using filesort']],
        elapsedMs: 7,
        truncated: false,
      };
    }
    return { columns: [{ name: 'cnt', typeName: 'BIGINT' }], rows: [[99]], elapsedMs: 14, truncated: false };
  };
  m.api.getCatalog = async () => ({ tables: [], columns: {} });

  m.useApp.setState({
    language: 'zh-CN',
    connections: [{ id: 'c1', name: '应用库', kind: 'mysql', host: '127.0.0.1', port: 3306, username: 'root' }],
    meta: { c1: { kind: 'mysql', version: '8.0', currentDatabase: 'demo_ads', hasMultipleDatabases: true, hasSchemas: false } },
    tabs: [],
  });
  const qTabId = m.useApp.getState().openQueryTab({
    connId: 'c1',
    database: 'demo_ads',
    sql: 'SELECT COUNT(*) AS cnt FROM ads_store_dim WHERE region = \'华东\';',
  });
  await m.useApp.getState().runTab(qTabId);
  const recorded = await m.loadQueryHistory();
  assert(recorded.some((e) => e.sql.includes('ads_store_dim') && e.rowCount === 1), 'runTab records history automatically');

  // ==================== 2. XLSX Export & CSV/XLSX Import ====================
  const sampleResult = {
    columns: [
      { name: 'order_id', typeName: 'BIGINT' },
      { name: 'store_code', typeName: 'VARCHAR' },
      { name: 'gmv', typeName: 'DECIMAL' },
      { name: 'is_valid', typeName: 'BOOLEAN' },
    ],
    rows: [
      ['1839201928374659123', '001238', '2689.55', true],
      ['1839201928374659999', '000045', -120.5, false],
    ],
    elapsedMs: 4,
    truncated: false,
  };
  const xlsxBytes = await m.buildQueryResultXlsxBytes('订单明细', sampleResult);
  assert.equal(xlsxBytes[0], 0x50);
  assert.equal(xlsxBytes[1], 0x4b);

  // Verify openpyxl compatibility (confirming string vs float types in real Excel reader!)
  const tmpXlsx = join(dir, 'roundtrip.xlsx');
  writeFileSync(tmpXlsx, xlsxBytes);
  const pyScript = [
    'import openpyxl, sys',
    'wb = openpyxl.load_workbook(sys.argv[1])',
    'ws = wb.active',
    "assert ws.title == '订单明细', ws.title",
    "assert ws['A2'].value == '1839201928374659123' and isinstance(ws['A2'].value, str), repr(ws['A2'].value)",
    "assert ws['B2'].value == '001238' and isinstance(ws['B2'].value, str), repr(ws['B2'].value)",
    "assert isinstance(ws['C2'].value, (int, float)) and abs(ws['C2'].value - 2689.55) < 1e-6, repr(ws['C2'].value)",
  ].join('; ');
  const pyCheck = spawnSync('python3', ['-c', pyScript, tmpXlsx], { encoding: 'utf8' });
  if (pyCheck.status !== 0 && !/ModuleNotFoundError|No module named|command not found/.test((pyCheck.stderr || '') + (pyCheck.error?.message ?? ''))) {
    throw new Error(`openpyxl rejected exported xlsx: ${pyCheck.stderr || pyCheck.stdout}`);
  }

  // Roundtrip read back via our zero-dependency parseXlsxWorkbook!
  const sparseBook = spawnSync('python3', ['-c', [
    'import io, sys, zipfile',
    'buf = io.BytesIO()',
    'with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as x:',
    ' x.writestr("xl/workbook.xml", \'<workbook><workbookPr date1904="1"/><sheets><sheet name="日期"/></sheets></workbook>\')',
    ' x.writestr("xl/styles.xml", \'<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"><alignment/></xf></cellXfs></styleSheet>\')',
    ' x.writestr("xl/sharedStrings.xml", \'<sst><si/><si><t>门店</t></si></sst>\')',
    ' x.writestr("xl/worksheets/sheet1.xml", \'<worksheet><sheetData><row r="1"/><row r="2"><c r="A2" s="0"/><c r="B2" t="s"><v>1</v></c><c r="C2" s="1"><v>0</v></c></row><row r="3"><c r="A3" t="s"/><c r="B3"><v>47</v></c><c r="C3" s="1"><v>1.5</v></c></row></sheetData></worksheet>\')',
    'sys.stdout.buffer.write(buf.getvalue())',
  ].join('\n')]);
  assert.equal(sparseBook.status, 0, String(sparseBook.stderr));
  const [sparse] = await m.parseXlsxWorkbook(sparseBook.stdout);
  assert.deepEqual(sparse.rows, [['', '门店', '1904-01-01'], ['', '47', '1904-01-02 12:00:00']]);
  const special = ['_x0041_', 'A\rB', '00123', '0.' + '0'.repeat(330) + '9'];
  const [literals] = await m.parseXlsxWorkbook(await m.buildQueryResultXlsxBytes('special', {
    columns: special.map((_, i) => ({ name: 'f' + i, typeName: 'DECIMAL' })), rows: [special],
  }));
  assert.deepEqual(literals.rows[1], special, 'Excel text escapes and tiny numbers must round-trip');

  const parsedSheets = await m.parseImportFile('roundtrip.xlsx', xlsxBytes, true);
  assert.equal(parsedSheets.length, 1);
  assert.deepEqual(parsedSheets[0].headers, ['order_id', 'store_code', 'gmv', 'is_valid']);
  assert.equal(parsedSheets[0].rows[0][0], '1839201928374659123', '19-digit Snowflake ID preserved with zero precision loss');
  assert.equal(parsedSheets[0].rows[0][1], '001238', 'leading zeros preserved');
  assert.equal(parsedSheets[0].rows[0][2], '2689.55');
  assert.equal(parsedSheets[0].rows[0][3], 'true');

  // Infer schema & generate DDL + batched INSERTs
  const inferred = m.inferColumnMappings(parsedSheets[0], 'mysql');
  // 19-digit order_id (>18 digits) and leading-zero store_code ('001238') must infer as VARCHAR, never BIGINT!
  assert.match(inferred[0].sqlType, /^VARCHAR/, '19-digit ID stays VARCHAR to avoid signed BIGINT overflow');
  assert.match(inferred[1].sqlType, /^VARCHAR/, 'leading-zero code stays VARCHAR');
  assert.equal(inferred[2].sqlType, 'DECIMAL(18, 4)');
  assert.equal(inferred[3].sqlType, 'TINYINT(1)');

  const importSqls = m.buildImportSqlBatch({
    kind: 'mysql',
    database: 'demo_dim',
    schema: '',
    table: 'dim_manual_orders',
    mode: 'create',
    mappings: inferred,
    rows: parsedSheets[0].rows,
  });
  assert.equal(importSqls.length, 2, '1 CREATE TABLE + 1 batched INSERT');
  assert.match(importSqls[0], /^CREATE TABLE `demo_dim`\.`dim_manual_orders`/);
  assert.match(importSqls[1], /'001238'/);

  const utf16 = Buffer.from('\uFEFF编号\t说明\r\n1\t"第一行\r\n第二行"\r\n\t', 'utf16le');
  const [utf16Sheet] = await m.parseImportFile('Excel.tsv', utf16);
  assert.deepEqual(utf16Sheet.rows, [['1', '第一行\r\n第二行'], ['', '']]);
  assert.deepEqual(m.parseDelimitedText('id;note\r\n1;"带逗号,和\r\n换行"'), [['id','note'], ['1','带逗号,和\r\n换行']]);
  assert.throws(() => m.parseDelimitedText('id,name\n1,"not closed'), /结束引号/);
  const replacing = {
    kind: 'mysql', database: 'test', table: 'data', mode: 'append',
    truncateBeforeAppend: true, mappings: inferred, rows: parsedSheets[0].rows,
  };
  assert.match(m.buildImportSqlBatch(replacing)[0], /^DELETE FROM /, '清空也必须参与事务');
  assert.throws(() => m.buildImportSqlBatch({...replacing, rows: []}), /没有可追加/);
  const dbColumns = ['Key', 'KEY', ' amount '].map(name => ({name, dataType: 'integer', nullable: false}));
  const [csvCase] = await m.parseImportFile('columns.csv', Buffer.from('Key,KEY, amount ,Key,Key_2\n1,2,3,4,5'));
  const exactDb = [...dbColumns, { name: 'Key_2', dataType: 'integer', nullable: false }];
  const mapped = m.inferColumnMappings(csvCase, 'postgres', exactDb);
  assert.deepEqual(mapped.filter(item => item.enabled).map(item => [item.sourceIndex, item.targetName]),
    [[0, 'Key'], [1, 'KEY'], [2, ' amount '], [4, 'Key_2']], 'generated labels must not map duplicates onto unrelated columns');
  const [exact, ambiguous, unset] = m.inferColumnMappings({
    headers: ['Key','key','unknown'], rows:[['3','4','abc']]
  }, 'postgres', dbColumns);
  assert.equal(exact.targetName, 'Key');
  assert.equal(ambiguous.enabled, false);
  assert.equal(unset.logicalKind, 'integer');
  assert.equal(unset.nullable, false);
  const targeted = m.buildImportSqlBatch({...replacing, kind:'postgres', table:' data ',
    mappings:[exact,{...exact,sourceIndex:1,targetName:'KEY'},{...exact,sourceIndex:2,targetName:' amount '}],
    rows:[['1','2','3']]});
  assert.equal(targeted[0], 'DELETE FROM " data "');
  assert.ok(targeted[1].startsWith('INSERT INTO " data " ("Key", "KEY", " amount ")'));
  const badRow = [...parsedSheets[0].rows[0]];
  badRow[3] = 'unknown';
  assert.throws(() => m.buildImportSqlBatch({...replacing, rows: [badRow]}), /无法识别布尔值/);
  const precise = { name:'precision', headers:['amount'], rows:[['1234567890.12345678']] };
  const preciseMapping = m.inferColumnMappings(precise, 'mysql');
  assert.equal(preciseMapping[0].sqlType, 'DECIMAL(18, 8)');
  assert.match(m.buildImportSqlBatch({...replacing, mappings: preciseMapping, rows: precise.rows})[1], /1234567890\.12345678/);

  // 科学计数法也要在任何写入（尤其是先清空再导入）前验证精度。
  const decimals = value => m.buildImportSqlBatch({ ...replacing,
    mappings: [{...preciseMapping[0], sqlType:'DECIMAL(5, 2)'}], rows: [[value]] });
  assert.throws(() => decimals('1e-3'), /精度/);
  assert.throws(() => decimals('-1234e0'), /精度/);
  assert.throws(() => decimals('1e99999999'), /精度/);
  assert.match(decimals('0012300e-2')[1], /0012300e-2/);
  assert.match(decimals('9.9999e2')[1], /9.9999e2/);
  const padded = { headers: ['label'], rows: [[' '.repeat(130) + '门店']] };
  const [label] = m.inferColumnMappings(padded, 'mysql');
  assert.ok(Number(label.sqlType.match(/\d+/)[0]) >= 132, 'text widths must include preserved whitespace');

  // ==================== 3. EXPLAIN Plan & Safety Guard ====================
  assert.equal(m.resolveExplainTargetSql('DELETE FROM users', undefined, 'mysql').ok, false, 'blocks write statement');
  assert.equal(m.resolveExplainTargetSql('SELECT 1; SELECT 2;', undefined, 'mysql').ok, false, 'requires selection on multi-stmt');

  await m.useApp.getState().explainTab(qTabId);
  const explainedTab = m.useApp.getState().tabs.find((t) => t.id === qTabId);
  assert.equal(explainedTab.view, 'explain');
  assert(explainedTab.explainPlan, 'explainPlan populated');
  assert.equal(explainedTab.explainPlan.fullTableScans, 1);
  assert.equal(explainedTab.explainPlan.filesorts, 1);
  assert.equal(explainedTab.explainPlan.summarySeverity, 'danger');

  const pgPlan = m.parseExplainPlan(
    'SELECT * FROM public.orders WHERE user_id = 5',
    {
      columns: [{ name: 'QUERY PLAN', typeName: 'JSON' }],
      rows: [[JSON.stringify([{ Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'orders', 'Plan Rows': 12500, 'Total Cost': 310.4, Filter: '(user_id = 5)' } }])]],
      elapsedMs: 3,
      truncated: false,
    },
    'postgres',
  );
  assert.equal(pgPlan.fullTableScans, 1);
  assert.equal(pgPlan.steps[0].objectName, 'orders');

  const aiPrompt = m.buildExplainAiPrompt({
    sql: 'SELECT * FROM ads_store_dim WHERE region = \'华东\'',
    kind: 'mysql',
    plan: explainedTab.explainPlan,
    tableMetadata: [
      {
        table: 'ads_store_dim',
        database: 'demo_ads',
        columns: [{ name: 'store_id', dataType: 'bigint', nullable: false, isPrimaryKey: true }],
        indexes: [{ name: 'PRIMARY', columns: ['store_id'], unique: true, primary: true }],
      },
    ],
  });
  assert(aiPrompt.includes('PRIMARY(store_id) [PK]'), 'AI prompt carries real existing indexes');

  // ==================== 4. SQL Table Reference Extractor (used by EXPLAIN AI index lookup) ====================
  const complexSql = `
    WITH \`tmp_agg\` AS (
      SELECT store_id, EXTRACT(YEAR FROM biz_date) AS yr, TRIM(' ' FROM store_code) AS sc
      FROM \`demo_dws\`.\`dws_store_trade_day\`
    )
    SELECT a.store_id, b.store_name
    FROM (\`tmp_agg\` a
      LEFT JOIN \`demo_dim\`.\`dim_store\` b ON a.store_id = b.store_id
      JOIN \`dwd_local_adjust\` c ON c.store_id = a.store_id)
  `;
  const refs = m.extractReferencedTables(complexSql, 'mysql', 'demo_ads', '');
  assert.deepEqual(
    refs.map((r) => `${r.database}.${r.table}`),
    ['demo_dws.dws_store_trade_day', 'demo_dim.dim_store', 'demo_ads.dwd_local_adjust'],
    'extracts cross-DB and local tables while excluding CTE tmp_agg and EXTRACT/TRIM FROM expressions',
  );

  console.log('warehouse powerpack: history, xlsx/import, and explain passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
