import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const dir = mkdtempSync(join(tmpdir(), 'sonde-query-'));
try {
  const bundle = join(dir, 'tests.cjs');
  buildSync({ stdin: { contents: [
    'lib/queryResultView', 'lib/queryExecution', 'lib/tableEditing', 'lib/clipboard', 'lib/workspaceSession',
  ].map(path => `export * from './src/${path}';`).join('\n') + "\nexport { useApp } from './src/store/appStore'; export { api } from './src/lib/api'; export { updatePreferences } from './src/store/preferences'; export { loadQueryHistory } from './src/lib/queryHistory';", resolveDir: resolve('.'), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent' });
  const storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value) } });
  const m = createRequire(import.meta.url)(bundle);
  const result = { columns: [{name:'id',typeName:'BIGINT'},{name:'name',typeName:'TEXT'}], rows:[['9007199254740993','B'],['9007199254740992','A'],[null,'C']], elapsedMs:5, truncated:false };
  const prices = { columns:[{name:'amount',typeName:'DECIMAL'}], rows:[['1.000000000000000010'],['1'],[null]] };
  const exactFilter = [{column:'amount',op:'=',value:'1.00000000000000001'}];
  assert.deepEqual(m.applySortFilter(prices,null,exactFilter).rows,[prices.rows[0]]);
  assert.deepEqual(m.applySortFilter({...prices,columns:[{name:'amount',typeName:'TEXT'}]},null,exactFilter).rows,[]);
  const sorted = m.applySortFilter(result, {column:'id',dir:'asc'}, []);
  assert.deepEqual(sorted.rows.map(row=>row[0]), ['9007199254740992','9007199254740993',null]);
  assert.deepEqual(m.applySortFilter(result,{column:'id',dir:'desc'},[]).rows.map(row=>row[0]), ['9007199254740993','9007199254740992',null]);
  assert.equal(result.rows[0][1], 'B', 'presentation cannot mutate source rows');
  assert(m.compareCells('1.00000000000000000002','1.00000000000000000001')>0);
  assert(m.compareCells('-1e20','-9e19')<0);
  assert.equal(m.compareCells('0.000','-0'),0);
  assert.equal(m.compareCells('1.00','1e0'),0);
  assert.equal(m.eqCells('9007199254740993',9007199254740992),false);
  assert.equal(m.eqCells('001','1'),false,'text identity is preserved');
  assert.equal(m.matchFilter({name:'北京A店'},'like','北京a'),true);
  assert.equal(m.matchFilter({name:'北京A店'},'like',{name:'天津B店'}),false);
  assert.equal(m.matchFilter(10,'>',null),false);
  assert.equal(m.matchFilter(null,'<>','x'),false);
  assert.equal(m.matchFilter('x','<>',null),true);
  const aliases = {...result, columns:[{name:'n'},{name:'n'}], rows:[[2,0],[1,8],[0,2]]};
  assert.deepEqual(m.applySortFilter(aliases,{column:'n',columnIndex:1,dir:'desc'},[
    {column:'n',columnIndex:1,op:'>',value:0},
  ]).rows,[[1,8],[0,2]],'duplicate column labels address the column selected by the user');
  assert(m.compareCells('1e2','2')>0 && m.compareCells('1e2','10x')<0 && m.compareCells('2','10x')<0,'mixed values have a consistent sort order');
  for (const [a,b] of [[-2, -1],[-1e300, 0],['-10.02','-9.99'],['-0.10','-0.09'],
    ['1.001','1.01'], ['9'.repeat(360),'1'+'0'.repeat(360)], ['1e-400','2e-400']]) {
    assert(m.compareCells(a,b) < 0 && m.compareCells(b,a) > 0);
  }
  assert.equal(m.compareCells('-0.00','0.00'),0);
  assert.equal(m.compareCells('0001.20','1.2'),0);
  assert(m.eqCells(0, '-0') && !m.eqCells(Infinity, Infinity) && !m.eqCells(0, ''));
  const frozen = {columns:[{name:'a'},{name:'b'}], rows:Object.freeze([[2,5],[2,1],[0,6],[1,5],[null,6],[3,4]])};
  const selected = m.applySortFilter(frozen,{column:'b',dir:'desc'},[
    {column:'a',op:'>',value:0}, {column:'missing',op:'=',value:1}, {column:'b',op:'>=',value:4},
  ]);
  assert.deepEqual(selected.rows,[[2,5],[1,5],[3,4]]);
  assert.equal(selected.rows[0],frozen.rows[0]);
  assert.deepEqual(m.applySortFilter(frozen,{column:'a',dir:'desc'},[]).rows.map(row=>row[0]),[3,2,2,1,0,null]);
  const view={sort:{column:'id',dir:'desc'},filters:[{column:'name',op:'like',value:'a'}]};
  assert.strictEqual(m.reconcileResultView(view,{...result,rows:[]}),view,'refresh does not reset view state');
  assert.deepEqual(m.reconcileResultView(view,{...result,columns:[result.columns[0]]}),{sort:view.sort,filters:[]});
  assert.notEqual(m.resultViewKey('SELECT 1',0),m.resultViewKey('SELECT 1',1));
  assert.notEqual(m.resultViewKey('SELECT 1',0,0),m.resultViewKey('SELECT 1',0,1));
  assert.notEqual(m.resultViewKey('SELECT 1',0),m.resultViewKey('SELECT 2',0));
  const preview='SELECT * FROM test;';
  assert(m.matchesPreviewExecution('SELECT * FROM test',preview));
  assert(!m.matchesPreviewExecution('SELECT * FROM other',preview));
  assert(!m.matchesPreviewExecution('SELECT * FROM test; DELETE FROM test',preview));
  const q={kind:'query',id:'q',connId:'fixture',connName:'Fixture',database:'original',title:'Test',sql:'SELECT 1; SELECT 2;',running:false,executions:[],activeExecutionIndex:0,view:'grid'};
  assert(m.hasRunningTask({...q,savingEdits:true}));
  assert(!m.hasRunningTask(q));
  const app=m.useApp;
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
  function reset(tabs=[q]) { app.setState({tabs,activeTabId:'q',meta:{fixture:{id:'fixture',kind:'mysql'}},dirtyTabs:{},savedQueries:[],showToast:()=>{},loadCatalog:async()=>{}}); }
  // A script captures its original connection/database and cannot steal manual result selection.
  reset();let pending=[],calls=[];
  m.api.runQuery=async(conn,db,sql,maxRows)=>{const work=deferred();pending.push(work);calls.push([conn,db,sql,maxRows]);return work.promise;};
  const running=app.getState().runTab('q');
  pending[0].resolve(result);await tick();
  assert.equal(calls.length,2);
  app.getState().selectExecution('q',0);
  app.getState().setTabDatabase('q','different');
  const second={...result,rows:[[2,'second']]};pending[1].resolve(second);await running;
  assert.equal(app.getState().tabs[0].activeExecutionIndex,0);
  assert.strictEqual(app.getState().tabs[0].result,result);
  assert(calls.every(call=>call[1]==='original'));
  assert.equal(app.getState().tabs[0].database,'original','cannot switch database while a script is running');
  app.getState().setTabDatabase('q','different');
  assert.equal(app.getState().tabs[0].database,'different');
  assert.equal(app.getState().tabs[0].result,undefined,'results do not carry over to another database');
  // 编辑器查询必须带行数上限:不带的话大表一查就把几百 MB 推给界面(实测 30 万行就 1.5GB 内存)
  assert(calls.every(call=>Number.isInteger(call[3]) && call[3] > 0 && call[3] <= 200000), `编辑器查询没带行数上限:${JSON.stringify(calls.map(c=>c[3]))}`);
  // Replaced runs ignore late results and never dispatch their remaining statements.
  reset();pending=[];calls=[];
  const old=app.getState().runTab('q');
  app.setState({tabs:[{...q,sql:'SELECT 99'}]});
  const replacement=app.getState().runTab('q');
  pending[0].resolve(result);await old;
  assert.equal(calls.length,2);
  assert.equal(app.getState().tabs[0].running,true,'old completion cannot stop replacement run');
  assert.equal(app.getState().tabs[0].result,undefined);
  pending[1].resolve(second);await replacement;
  assert.strictEqual(app.getState().tabs[0].result,second);
  reset();pending=[];calls=[];
  const closing=app.getState().runTab('q');app.getState().closeTab('q',true);pending[0].resolve(result);await closing;
  assert.equal(calls.length,1,'closed page must not dispatch more SQL');
  reset();pending=[];calls=[];
  const failed=app.getState().runTab('q');pending[0].reject(Error('fixture failure'));await failed;
  assert.equal(calls.length,1);assert.match(app.getState().tabs[0].error,/fixture failure/);assert.equal(app.getState().tabs[0].running,false);
  reset();pending=[];calls=[];
  const disconnected=app.getState().runTab('q');
  app.setState({meta:{fixture:{id:'fixture',kind:'mysql'}}});
  pending[0].resolve(result);await disconnected;
  assert.equal(calls.length,1,'a replacement connection cannot receive remaining SQL from an old run');
  assert.equal(app.getState().tabs[0].result,undefined,'a late response cannot publish rows from the old connection');
  assert.equal(app.getState().tabs[0].running,false);
  reset([{...q,sql:'SELECT 1'}]);pending=[];calls=[];
  app.getState().setTabDirty('q',true);
  const blockedPlan = app.getState().explainTab('q');
  assert.equal(calls.length,0,'EXPLAIN must not unmount pending grid edits');
  await blockedPlan;
  assert.equal(app.getState().tabs[0].view,'grid');
  app.getState().setTabDirty('q',false);
  const explaining=app.getState().explainTab('q');
  await app.getState().runTab('q');
  app.getState().setTabDatabase('q','different');
  assert.equal(app.getState().tabs[0].database,'original');
  assert.equal(calls.length,1,'run shortcuts cannot start another operation during EXPLAIN');
  app.setState({meta:{fixture:{id:'fixture',kind:'mysql'}}});
  pending[0].resolve(result);await explaining;
  assert.equal(app.getState().tabs[0].explainPlan,undefined);
  assert.equal(app.getState().tabs[0].explaining,false);
  await assert.rejects(app.getState().saveResultEdits('missing',[{row:0,column:0,newValue:1}]),/不可用/);
  // Save ownership, duplicate guards and pending-edit navigation protection.
  const context={database:'original',schema:'',table:'test',editable:true,previewSql:preview,columns:[{name:'id',isPrimaryKey:true},{name:'name'}]};
  const editTab={...q,sql:preview,tableContext:context,result,executions:[{sql:'SELECT * FROM test',result},{sql:'SELECT other',result:second}]};
  reset([editTab]);
  const session=app.getState().meta.fixture;
  await assert.rejects(app.getState().saveResultEdits('q',[{row:0,column:1,newValue:'x'}]),/连接已变更|connection changed/);
  app.setState({tabs:[{...editTab,resultConnection:session}]});
  const saving=deferred();let writes=0;
  m.api.applyCellEdits=async requests=>{writes++;assert.equal(requests[0].database,'original');assert.equal(requests[0].primaryKey.id,'9007199254740993');await saving.promise;};
  const edits=[{row:0,column:1,oldValue:'B',newValue:'changed'}];
  const save=app.getState().saveResultEdits('q',edits);
  await assert.rejects(app.getState().saveResultEdits('q',edits),/正在执行或保存/);
  app.getState().selectExecution('q',1);assert.equal(app.getState().tabs[0].activeExecutionIndex,0);
  app.getState().setTabView('q','chart');assert.equal(app.getState().tabs[0].view,'grid');
  app.getState().closeTab('q',true);assert.equal(app.getState().tabs.length,1);
  await app.getState().runTab('q');assert.equal(writes,1);
  // Even an external state replacement during save must not receive the old result.
  app.setState(state=>({tabs:[{...state.tabs[0],activeExecutionIndex:1,result:second}]}));
  saving.resolve();await save;
  assert.strictEqual(app.getState().tabs[0].result,second);
  assert.equal(app.getState().tabs[0].executions[0].result.rows[0][1],'changed');
  assert.strictEqual(app.getState().tabs[0].executions[1].result,second);
  assert.equal(app.getState().tabs[0].savingEdits,false);
  reset([{...q,id:'left'},{...q,id:'right'}]);app.setState({activeTabId:'right'});
  app.getState().setResultHeight(480,'left');
  assert.equal(app.getState().tabs[0].resultHeight,480);assert.equal(app.getState().tabs[1].resultHeight,undefined);
  assert(m.isWorkspaceSnapshot(m.workspaceSnapshot({tabs:[{...q,sql:'',view:'structure'}],dirtyTabs:{},savedQueries:[]})),'supported transient views must not invalidate workspace snapshots');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{}});
  assert.equal(await m.tryWriteClipboardText('fixture'),false);
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:async()=>{throw Error('denied');}}}});
  assert.equal(await m.tryWriteClipboardText('fixture'),false);
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:async()=>{}}}});
  assert.equal(await m.tryWriteClipboardText('fixture'),true);
  // ── 改单元格:主键取对、旧值取对(变异测试发现这几条路一个测试都没有) ──────────────
  {
    const columns = [{ name: 'id', isPrimaryKey: true }, { name: 'name', isPrimaryKey: false }];
    const res = { columns: [{ name: 'id' }, { name: 'name' }], rows: [[7, '旧'], [8, '另一行']], elapsedMs: 0, truncated: false };
    const req = m.buildCellRequest('c', 'db', 's', 't', columns, res, 1, 1, '新');
    // 主键在第 0 列是最常见的情况;取错列就会拿别的值当主键去改
    assert.deepEqual(req.primaryKey, { id: 8 }, '主键按列名取,第 0 列也要取到');
    assert.equal(req.column, 'name');
    assert.equal(req.oldValue, '另一行', '旧值是那一格原来的值(乐观锁靠它)');
    assert.throws(() => m.buildCellRequest('c', 'db', 's', 't', columns, { ...res, columns: [{ name: 'name' }] , rows: [['x']] }, 0, 0, 'y'),
      /Primary key id is missing/, '结果里没有主键列就不能改');
    assert.throws(() => m.buildCellRequest('c', 'db', 's', 't', columns, res, 5, 1, 'y'), /no longer available/, '行不在了');
    assert.throws(() => m.buildCellRequest('c', 'db', 's', 't', columns, res, 0, 9, 'y'), /no longer available/, '列不在了');

    /* 没有主键:按整行的值定位(DBeaver 的「所有列」)。比不准的列不拿来比:
       大对象 / 二进制 / JSON / 单精度浮点(存进去和读出来不是同一个数)。 */
    const noPk = [
      { name: 'note', dataType: 'varchar(20)', isPrimaryKey: false }, { name: 'qty', dataType: 'int', isPrimaryKey: false },
      { name: 'body', dataType: 'CLOB', isPrimaryKey: false }, { name: 'doc', dataType: 'json', isPrimaryKey: false },
      { name: 'w', dataType: 'float', isPrimaryKey: false }, { name: 'r', dataType: 'real', isPrimaryKey: false },
      { name: 'p', dataType: 'double precision', isPrimaryKey: false }, { name: 'f8', dataType: 'float8', isPrimaryKey: false },
      { name: 'bin', dataType: 'varbinary(16)', isPrimaryKey: false }, { name: 'big', dataType: 'longtext', isPrimaryKey: false },
    ];
    assert.deepEqual(m.rowKeyOf(noPk), { columns: ['note', 'qty', 'p', 'f8', 'big'], wholeRow: true });
    assert.deepEqual(m.rowKeyOf(columns), { columns: ['id'], wholeRow: false }, '有主键就只用主键');
    assert.deepEqual(m.rowKeyOf([{ name: 'b', dataType: 'BLOB', isPrimaryKey: false }]).columns, [], '一列都比不了就是空的');
    const noPkRes = { columns: noPk.map(({ name }) => ({ name })), rows: [['a', 1, 'x', '{}', 0.1, 0.2, 0.3, 0.4, 'bb', 'long'], ['b', null, 'y', '{}', 0, 0, 0, 0, 'cc', 'l2']], elapsedMs: 0, truncated: false };
    const wholeReq = m.buildCellRequest('c', 'db', 's', 'logs', noPk, noPkRes, 1, 0, 'B');
    assert.deepEqual(wholeReq.primaryKey, { note: 'b', qty: null, p: 0, f8: 0, big: 'l2' }, '按整行定位,NULL 也照实带上');
    assert.throws(() => m.buildCellRequest('c', 'db', 's', 'logs', noPk, { ...noPkRes, columns: noPkRes.columns.slice(1) , rows: [noPkRes.rows[0].slice(1)] }, 0, 0, 'x'),
      /按整行定位需要所有列/);
    assert.throws(() => m.buildCellRequest('c', 'db', 's', 'b', [{ name: 'b', dataType: 'BLOB', isPrimaryKey: false }], { columns: [{ name: 'b' }], rows: [['x']] }, 0, 0, 'y'),
      /没有能用来定位一行的列/);

    const context = { database: 'db', schema: 's', table: 't', columns, previewSql: 'SELECT * FROM t LIMIT 200;', editable: true };
    const prepared = m.prepareCellUpdate('c', '  SELECT * FROM t LIMIT 200;\n', context, res, 0, 1, '新');
    assert.deepEqual(prepared.request.primaryKey, { id: 7 });
    assert.deepEqual(prepared.nextResult.rows, [[7, '新'], [8, '另一行']], '只改那一格,别的格子别动');
    assert.deepEqual(res.rows[0], [7, '旧'], '原结果不能被改');
    assert.throws(() => m.prepareCellUpdate('c', 'SELECT name FROM t', context, res, 0, 1, 'x'), /changing the preview SQL/, 'SQL 改过就不能改格子');
    assert.throws(() => m.prepareCellUpdate('c', context.previewSql, { ...context, editable: false, editDisabledReason: '视图不能改' }, res, 0, 1, 'x'), /视图不能改/);
    assert.throws(() => m.prepareCellUpdate('c', context.previewSql, { ...context, editable: false }, res, 0, 1, 'x'), /read-only/);
    assert.throws(() => m.prepareCellUpdate('c', context.previewSql, context, res, 9, 1, 'x'), /no longer available/);

    assert.equal(m.matchesPreviewExecution(undefined, context.previewSql, 'mysql'), false, '还没跑过');
    assert.equal(m.matchesPreviewExecution('SELECT * FROM t LIMIT 200', context.previewSql, 'mysql'), true, '去掉分号也算同一条');
    assert.equal(m.matchesPreviewExecution('SELECT * FROM t LIMIT 200; SELECT 1', context.previewSql, 'mysql'), false, '多跑了一条就不算');
  }
  // ── 格子里改出来的文本 → 写进库的值 ──────────────────────────────────────
  {
    const msg = { number: '不是合法数字', boolean: '不是合法布尔' };
    const parse = (input, original) => m.parseEditedValue(input, original, msg);

    /* 清空一个格子 = 置空。原来数字这一支是 Number(input),而 Number('') 正好是 0
       且 isFinite —— 用户把金额格子选中删掉、回车,库里写进去的是 0,一声不吭。
       0 和 NULL 后面所有求和/日均/环比读出来是两回事。 */
    assert.equal(parse('', 100), null, '数字格子清空要写 NULL,不能替用户填 0');
    assert.equal(parse('   ', 100), null, '只剩空格也是清空');
    assert.equal(parse('', true), null, '布尔同理');
    assert.equal(parse('', { a: 1 }), null, 'JSON 列同理');
    // 文本列不在此列:空串对文本是个正经取值,跟 NULL 不是一回事,两个都要得到
    assert.equal(parse('', 'x'), '', '文本清空是空串,不是 NULL');
    assert.equal(parse('NULL', 'x'), null, '文本列想要 NULL 就照旧输入 NULL');
    assert.equal(parse('null', 100), null, '大小写都认');

    // 正常取值照旧
    assert.equal(parse('42', 100), 42);
    assert.equal(parse(' 42 ', 100), 42, '前后空格不影响');
    assert.equal(parse('-3.5', 100), -3.5);
    assert.equal(parse('true', false), true);
    assert.equal(parse('0', false), false, '0 是 false,不是清空');
    assert.equal(parse('0', 100), 0, '明确输入 0 当然还是 0');
    assert.deepEqual(parse('{"a":2}', { a: 1 }), { a: 2 });
    assert.equal(parse('abc', 'x'), 'abc');

    /* 类型按**列的声明类型**判,不是按"这一格现在长什么样"。
       真机:`STORE_ID varchar(32)` 眼下装着 806522,想改成一串 32 位 hex,
       被拒了 ——「请输入有效数字或 NULL」。一列 varchar,因为当前那行恰好是数字,
       就被当成数字列。表格本来就有权威答案(isNumericType(col.typeName)),
       右对齐和筛选器都在用它,只有这里在靠值猜。 */
    const typed = (input, original, numeric) => m.parseEditedValue(input, original, msg, numeric);
    assert.equal(
      typed('ebca0d4b04fd4a708d6811fc3e0db5f4', 806522, false),
      'ebca0d4b04fd4a708d6811fc3e0db5f4',
      'varchar 列装着数字,也不能因此拒绝文本',
    );
    assert.equal(typed('', 806522, false), '', '非数字列清空是空串,不该按数字列写 NULL');

    /* 文本列清空存什么,看列能不能为 NULL。
       真机:把一格 varchar 清空保存,它显示成空白,旁边的格子显示「NULL」——
       以为一样,其实存的是 ''。IS NULL 查不到它,数字列清空却又是 NULL,
       同一个"清空"动作按类型结果不一样。 */
    const col = (input, original, nullable) => m.parseEditedValue(input, original, msg, false, nullable);
    assert.equal(col('', '2001073382', true), null, '可空文本列清空要存 NULL');
    assert.equal(col('', '2001073382', false), '', 'NOT NULL 列写 NULL 会被库拒掉,清空只能是空串');
    assert.equal(col('', '2001073382', undefined), '', '拿不到列元数据时保持老行为');
    assert.equal(col('  ', 'x', true), '  ', '敲的空格是内容,不当成清空');
    assert.equal(col('abc', 'x', true), 'abc', '正常输入不受影响');
    assert.equal(col('NULL', 'x', false), null, '手打 NULL 照旧是 NULL(NOT NULL 列由库去拒)');

    /* 反过来不能用列类型强转:DECIMAL 是故意以字符串回来的(保精度),
       一旦按"这是数字列"去 Number(),100.00 就成了 100,金额列悄悄丢小数位。
       columnIsNumeric 只用来放行,不用来收紧。 */
    assert.equal(typed('100.00', '99.90', true), '100.00', '数字列里的字符串值要原样留着,别转成 Number 丢精度');
    assert.equal(typed('0.10', '0.20', true), '0.10');

    // 数字列仍然要拦住非数字 —— 放行只针对非数字列
    assert.throws(() => typed('abc', 100, true), /不是合法数字/, '数字列还是要拦');
    assert.throws(() => typed('abc', 100, undefined), /不是合法数字/, '不传列类型就退回老行为');

    // 认不出来的要抛错让用户看见,不能猜
    assert.throws(() => parse('abc', 100), /不是合法数字/);
    assert.throws(() => parse('1e999', 100), /不是合法数字/, '溢出成 Infinity 不能写进去');
    assert.throws(() => parse('maybe', true), /不是合法布尔/);
    // 变异测试补的:'false' 要认成 false;前后带空格的 NULL 也是 NULL;超大整数保持文本、去掉空格
    assert.equal(parse('false', true), false);
    assert.equal(parse('FALSE', true), false);
    assert.equal(parse(' null ', 'x'), null);
    assert.equal(parse(' 9007199254740993 ', 1), '9007199254740993');
    assert.throws(() => parse('{坏 json', { a: 1 }));
  }

  // 「停止」:当前语句标成已停止、剩下的不再执行、迟到的结果不写回,并按同一个编号通知数据库取消
  {
    reset([{...q,sql:'SELECT SLEEP(20); SELECT 2;'}]);
    let pendingRun=[],runCalls=[],cancels=[];
    m.api.runQuery=async(conn,db,sql,maxRows,runId)=>{const work=deferred();pendingRun.push(work);runCalls.push({sql,runId});return work.promise;};
    m.api.cancelQuery=async(conn,db,runId)=>{cancels.push(runId);return true;};
    const toasts=[];app.setState({showToast:(t)=>toasts.push(t)});
    const run=app.getState().runTab('q');await tick();
    assert.equal(runCalls.length,1);
    assert(/^[A-Za-z0-9-]+$/.test(runCalls[0].runId),`运行编号只能是字母数字和 -:${runCalls[0].runId}`);
    await app.getState().stopTab('q');
    const after=app.getState().tabs[0];
    assert.equal(after.running,false,'停止后不再显示运行中');
    assert.equal(after.executions[0].error,'已停止');
    assert.deepEqual(cancels,[runCalls[0].runId],'按正在跑的那条语句的编号去取消');
    pendingRun[0].resolve(result);await run;await tick();
    assert.equal(runCalls.length,1,'停止后脚本里剩下的语句不能再执行');
    assert.equal(app.getState().tabs[0].executions[0].error,'已停止','迟到的结果不能覆盖「已停止」');
    assert(toasts.some(t=>t.kind==='success'),'数据库取消成功要告诉用户');
    // 不支持服务器端取消的库:如实说「可能仍在执行」
    reset([{...q,sql:'SELECT 1'}]);pendingRun=[];runCalls=[];cancels=[];toasts.length=0;app.setState({showToast:(t)=>toasts.push(t)});
    m.api.cancelQuery=async()=>false;
    const run2=app.getState().runTab('q');await tick();
    await app.getState().stopTab('q');
    assert(toasts.some(t=>t.kind==='warn'&&/仍在执行/.test(t.text)));
    pendingRun[0].resolve(result);await run2;

    reset(); pendingRun=[];runCalls=[];toasts.length=0;
    app.setState({showToast:t=>toasts.push(t)});
    const cancellation=deferred();
    m.api.cancelQuery=()=>cancellation.promise;
    const script=app.getState().runTab('q');
    pendingRun[0].resolve(result);await tick();
    app.getState().selectExecution('q',0);
    const stop=app.getState().stopTab('q');
    const stopped=app.getState().tabs[0];
    assert.equal(stopped.activeExecutionIndex,0,'stopping preserves the manually selected result');
    assert.equal(stopped.executions[1].error,'已停止');
    assert.strictEqual(stopped.result,result);
    const newer=app.getState().runTab('q');
    cancellation.resolve(true);await stop;
    assert.equal(toasts.length,0,'late cancellation must not claim a newer script has stopped');
    pendingRun[1].resolve(result);await script;
    pendingRun[2].resolve(result);await tick();
    pendingRun[3].resolve(second);await newer;
    assert.strictEqual(app.getState().tabs[0].result,second);

    reset([{...q,readOnly:true}]);toasts.length=0;
    app.setState({showToast:t=>toasts.push(t)});
    const read=deferred();
    m.api.runReadOnlyQuery=()=>read.promise;
    const readRun=app.getState().runTab('q');
    await app.getState().stopTab('q');
    assert(toasts.some(t=>t.kind==='warn' && /仍在执行/.test(t.text)),'local stop must not imply server cancellation');
    read.resolve(result);await readRun;
  }

  // Preferences must affect the actual execution path, including a settings change mid-flight.
  reset([{ ...q, sql: 'SELECT 812345' }]);
  const priorHistory = await m.loadQueryHistory();
  assert(m.updatePreferences({ history: 'off', queryLimit: 5000 }));
  const limited = deferred();
  let limit;
  m.api.runQuery = async (_id, _db, _sql, max) => { limit = max; return limited.promise; };
  const limitedRun = app.getState().runTab('q');
  assert(m.updatePreferences({ history: 'all' }));
  limited.resolve(result);
  await limitedRun;
  assert.equal(limit, 5000);
  assert.deepEqual(await m.loadQueryHistory(), priorHistory, 'enabling history must not capture earlier queries');
  assert(m.updatePreferences({ history: 'success' }));
  m.api.runQuery = async () => { throw Error('failed query'); };
  await app.getState().runTab('q');
  assert.deepEqual(await m.loadQueryHistory(), priorHistory);
  m.api.runQuery = async () => result;
  await app.getState().runTab('q');
  assert.equal((await m.loadQueryHistory())[0].sql, 'SELECT 812345');
  reset([{ ...q, readOnly: true, sql: 'SELECT 42' }]);
  m.api.runReadOnlyQuery = async (_id, _db, _sql, max) => { limit = max; return result; };
  await app.getState().runTab('q');
  assert.equal(limit, 5000, 'read-only queries respect the lower preference');
  assert(m.updatePreferences({ queryLimit: 100000 }));
  await app.getState().runTab('q');
  assert.equal(limit, 10000, 'a preference cannot raise the read-only safety limit');
  app.getState().saveTab('q','read-only script');
  const saved = app.getState().savedQueries[0];
  app.getState().closeTab('q',true);
  app.getState().openSavedQuery(saved.id);
  const reopened = app.getState().tabs[0];
  assert.equal(reopened.readOnly,true,'reopening a saved read-only query must preserve its mode');
  limit=0;
  await app.getState().runTab(reopened.id);
  assert.equal(limit,10000,'reopened script still executes through the read-only API');
  const snapshot=m.workspaceSnapshot(app.getState());
  delete snapshot.tabs[0].readOnly;
  assert.equal(m.restoreWorkspace(JSON.stringify(snapshot),[saved]).tabs[0].readOnly,true);
  console.log('Query workspace checks passed: precise sort/filter, per-result identity, refresh reconciliation, original execution context, late response isolation, manual result selection, save ownership and duplicate guards, preview delimiters, explicit resize target, clipboard failures, cell edit parsing.');
} finally { rmSync(dir,{recursive:true,force:true}); }
