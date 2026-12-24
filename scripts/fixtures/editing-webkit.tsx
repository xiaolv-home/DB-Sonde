import React from 'react';
import type { Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useApp, type QueryTab } from '../../src/store/appStore';
import ConnectionDialog from '../../src/components/ConnectionDialog';
import MetricsCenter from '../../src/features/metrics/MetricsCenter';
import { AssetChromeHost } from '../../src/features/assets/AssetShell';
import { newDraft, useMetrics } from '../../src/features/metrics/metricsStore';
import { recordQueryHistory } from '../../src/lib/queryHistory';
import QueryHistoryDialog from '../../src/components/QueryHistoryDialog';
import QueryResults from '../../src/components/QueryResults';
import ResultGrid from '../../src/components/ResultGrid';
import { api } from '../../src/lib/api';
import type { QueryResult } from '../../src/types';
import { noiseKind, type Proc } from '../../src/components/ProcessList';

function check(value: unknown, reason: string) {
  if (!value) throw Error(reason);
}
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function until(ready: () => unknown, reason: string) {
  const end = performance.now() + 2000;
  do {
    await frame();
    if (ready()) return;
  } while (performance.now() < end);
  throw Error(reason);
}
const find = <T extends HTMLElement = HTMLElement,>(s: string) => document.querySelector<T>(s)!;
const row = (index: number) => document.querySelectorAll<HTMLElement>('.grid .g-row')[index];
const cell = (index: number, col: number) => row(index).querySelectorAll<HTMLElement>('.g-cell')[col];
const editor = () => find<HTMLInputElement>('.grid .cell-editor');
const key = (target: HTMLElement, name: string, metaKey = false) =>
  target.dispatchEvent(new KeyboardEvent('keydown', {key:name, metaKey, bubbles:true, cancelable:true}));
const mouse = (target: HTMLElement, type: string, shiftKey = false) =>
  target.dispatchEvent(new MouseEvent(type, {button:type === 'contextmenu' ? 2 : 0, shiftKey, bubbles:true, cancelable:true}));

async function rowAction(index: number, action: 'add' | 'delete') {
  mouse(row(index).querySelector('.g-gutter')!, 'contextmenu');
  await until(() => find('.ctx-menu .ctx-item.danger'), 'row actions missing');
  find(action === 'add' ? '.ctx-menu .ctx-item:first-child' : '.ctx-menu .ctx-item.danger').click();
  await until(() => !find('.ctx-menu'), 'row menu not dismissed');
}
export async function checkConnectionsAndMetrics(root: Root, tests: string[]) {
  const original = useApp.getState(), previousMetrics = useMetrics.getState();
  const { testConnection, runReadOnlyQuery } = api;
  const changeText = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', {bubbles:true}));
  };
  try {
    const cfg = {id:'sample',name:'test',kind:'mysql',host:'first.invalid',username:'test',port:3306};
    useApp.setState({connections:[cfg],dialogEditing:cfg,meta:{sample:{kind:'mysql'}}});
    let resolveTest;
    api.testConnection = () => new Promise(resolve => {resolveTest = resolve;});
    flushSync(() => root.render(<ConnectionDialog/>));
    find('.modal-foot button').click();
    await until(() => !!resolveTest, 'connection test did not start');
    changeText(find('.form-grid input'), 'second.invalid');
    await frame();
    resolveTest('old server');
    await frame();await frame();
    check(!find('.test-result'), 'previous host reported success for a different host');
    tests.push('connections: changing endpoint invalidates delayed test results');

    const a = {...newDraft('sample','test'), id:'a', name:'A', type:'measure', source:'orders', expression:'sum(amount)'};
    const b = {...a,id:'b',name:'B',expression:'count(*)'};
    useMetrics.setState({open:true,metrics:[a,b],editing:a});
    let finish;
    api.runReadOnlyQuery = () => new Promise(resolve => { finish=resolve; });
    root.render(<AssetChromeHost section="metrics"><MetricsCenter/></AssetChromeHost>);
    await until(() => find('.mc-actions'), 'no metric editor');
    find('.mc-actions button:nth-child(2)').click();
    await until(() => !!finish, 'no metric preview');
    useMetrics.getState().edit(b);
    await until(() => find<HTMLInputElement>('.mc-form input')?.value === 'B', 'metric did not switch');
    finish({columns:[{name:'a'}],rows:[[777]]});
    await frame();await frame();
    check(!find('.mc-preview'), 'previous metric preview replaced current metric');
    const dims = find<HTMLInputElement>('input[placeholder="city, outlet_name, stat_date"]');
    changeText(dims, 'city,'); await frame();
    check(dims.value === 'city,', 'separator removed while typing dimensions');
    changeText(dims, dims.value + 'store'); await frame();
    check(dims.value === 'city,store', 'second dimension not editable');
    find('.mc-actions button.danger').click();
    await until(() => find('.confirm-modal'), 'no confirmation before deleting metric');
    find('.confirm-modal .modal-foot button').click();
    await frame();
    check(useMetrics.getState().metrics.length === 2, 'cancel deleted a metric');
    tests.push('metrics: stale previews discarded, manual list input and deletion cancellation');
  } finally {
    flushSync(() => root.render(null));
    Object.assign(api,{testConnection,runReadOnlyQuery});
    useMetrics.setState(previousMetrics);
    useApp.setState(original);
  }
}

export async function checkHistoryRestore(root: Root, tests: string[]) {
  const original = useApp.getState();
  const connection = { id:'new', name:'new database', host:'fixture.invalid', kind:'mysql' };
  const draft = {id:'q', kind:'query', connId:connection.id, title:'draft', database:'safe',
    sql:'select draft', selectedSql:'draft', running:false, executions:[], activeExecutionIndex:0, view:'grid'};
  try {
    useApp.setState({connections:[connection], tabs:[draft], dirtyTabs:{}, loadCatalog:async()=>{}});
    await recordQueryHistory({connId:'missing', connName:'deleted',status:'ok',database:'old-db',
      elapsedMs:1,rowCount:1,sql:'select history'});
    const show = () => root.render(<QueryHistoryDialog currentTabId="q" onClose={()=>{}}/>);
    show();
    await until(() => find('.modal .btn.primary'),'no query history');
    const fill = () => find('.modal .btn.primary').click();
    const confirm = () => find('.confirm-modal .modal-foot button.danger').click();
    fill();
    await until(() => find('.confirm-modal'),'silent overwrite of unsaved SQL');
    check(find('.confirm-modal').textContent?.includes('new database'), 'missing target warning');
    find('.confirm-modal .modal-foot button').click();
    await frame();
    check(useApp.getState().tabs[0] === draft, 'cancel overwrote SQL');
    fill();await frame();
    confirm();await frame();
    const updated = useApp.getState().tabs[0];
    check(updated.sql==='select history' && updated.database==='safe' && !updated.selectedSql,
      'history leaked old database or stale editor selection');
    flushSync(() => root.render(null));
    show();
    await until(() => find('.modal .btn.primary'),'history did not reopen');
    find('.modal .btn.primary').previousElementSibling.click();
    await until(() => find('.confirm-modal'),'silently switched to unrelated connection');
    confirm();await frame();
    const opened = useApp.getState().tabs[1];
    check(opened.connId === 'new' && !opened.database && !opened.running, 'new tab inherited unrelated database');
    tests.push('history: explicit replacement and connection fallback, old selection cleared');
  } finally {
    flushSync(() => root.render(null));
    useApp.setState(original);
  }
}

export async function checkPreviewEdits(root: Root, result: QueryResult, tests: string[]) {
  const state = useApp.getState();
  const sql = 'SELECT * FROM orders';
  const connection = { id: 'qa', kind: 'mysql' } as const;
  const tab = { id: 'qa-edit', kind: 'query', connId: 'qa', connName: 'QA', title: 'orders', sql,
    database: 'db', result, resultConnection: connection, view: 'grid', running: false,
    executions: [{ sql, result }], activeExecutionIndex: 0,
    tableContext: { database: 'db', schema: '', table: 'orders', editable: true, previewSql: sql, columns: [] },
  } as QueryTab;
  function Result() {
    const current = useApp(s => s.tabs[0]) as QueryTab;
    return <QueryResults tab={current} height={300} />;
  }
  try {
    useApp.setState({ tabs: [tab], activeTabId: tab.id, meta: { qa: tab.resultConnection! }, dirtyTabs: {} });
    root.render(<Result />);
    await until(() => find('.grid.editable .g-cell'), 'missing editable preview');
    mouse(cell(0,1), 'dblclick');
    await until(editor, 'preview edit missing');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(editor(), 'draft');
    editor().dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
    editor().blur();
    await until(() => find('.ec-count') && useApp.getState().dirtyTabs[tab.id], 'pending preview edit not retained');
    await useApp.getState().explainTab(tab.id);
    await frame();
    check(!!find('.ec-count'), 'explain dropped a pending edit');
    find('.result-actions button:nth-child(2)').click();
    await until(() => find('.confirm-modal'), 'export omitted draft without warning');
    find('.confirm-modal .modal-foot button').click();
    await frame();
    useApp.getState().updateSql(tab.id, 'SELECT id FROM orders');
    await until(() => find('.edit-bar .primary:disabled'), 'draft lost after SQL change');
    useApp.getState().updateSql(tab.id, sql);
    await until(() => find('.edit-bar .primary:enabled') && cell(0,1).textContent === 'draft', 'restoring preview did not restore draft');
    useApp.getState().updateSql(tab.id, 'SELECT id FROM orders');
    await until(() => find('.edit-bar .primary:disabled'), 'save should be disabled');
    find('.edit-bar button').click();
    await until(() => !find('.edit-bar') && !useApp.getState().dirtyTabs[tab.id], 'discard should release changed preview');
    tests.push('preview: pending edits survive explain, export cancellation and SQL changes, discard stays available');
  } finally {
    flushSync(() => root.render(null));
    useApp.setState(state);
  }
}

export async function checkEdits(root: Root, result: QueryResult, tests: string[]) {
  const data = { ...result, rows: [[1,'NULL'],[2,''],[3,null]] };
  root.render(<div style={{height:340,display:'flex'}}><ResultGrid key="draft-qa" result={data} editable
    nullableColumns={{content:true}} onSaveTable={async () => {throw Error('unexpected write');}}
    onFilterByValue={() => {}} /></div>);
  await until(() => row(2) && cell(0,1).textContent === 'NULL', 'draft table failed to mount');
  mouse(cell(0,1), 'dblclick');
  await until(editor, 'text editor not open');
  check(editor().value === 'NULL', 'literal NULL lost when editing');
  editor().blur();
  await until(() => !editor(), 'blur did not release editor');
  mouse(cell(1,1), 'dblclick');
  await until(editor, 'empty editor not open');
  key(editor(),'Enter');
  await until(() => !editor(), 'enter did not release editor');
  check(!find('.g-cell.dirty') && !find('.ec-count'), 'untouched text became dirty');
  mouse(cell(2,1), 'contextmenu');
  await until(() => find('.ctx-item.mono'), 'null menu missing');
  const labels = [...document.querySelectorAll('.ctx-item.mono')].map(item => item.textContent);
  check(labels.length === 2 && labels.includes('content IS NULL') && labels.includes('content IS NOT NULL'), 'invalid null predicates');
  find('.ctx-item.mono').click();
  await until(() => !find('.ctx-menu'), 'null menu not closed');
  tests.push('grid: no implicit writes on Enter or blur, literal NULL and SQL NULL stay distinct');

  const undo = () => key(find('.grid'), 'z', true);
  await rowAction(0, 'delete');
  mouse(row(1).querySelector('.g-gutter')!, 'mousedown', true);
  await frame();
  await rowAction(1, 'delete');
  check(document.querySelectorAll('.g-row.delete').length === 2, 'mixed delete did not stage both rows');
  undo();
  await until(() => row(0).matches('.delete') && !row(1).matches('.delete'), 'undo lost earlier deletion');
  undo();
  await until(() => !find('.g-row.delete'), 'original mark not undone');
  for (const text of ['5','6']) {
    await rowAction(0,'add');
    await until(() => find('.insert .focus'), 'insert was not selected');
    key(find('.grid'),text);
    await until(editor, 'key did not open the editor');
    key(editor(),'Enter');
    await until(() => !editor(), 'edit failed');
  }
  const added = () => Array.from(document.querySelectorAll('.g-row.insert'), r => r.querySelector('.g-cell')?.textContent).join(',');
  check(added() === '5,6', 'inserted rows not adjacent: ' + added());
  await rowAction(1,'delete');
  check(added() === '6' && !find('.g-cell.selected'), 'row removal shifted selection to another row');
  undo();
  await until(() => added() === '5,6', 'undo changed insert order');
  tests.push('drafts: mixed deletes undo only their own marks and restore new rows in order');

  const proc: Proc = {id:42, user:'analyst', host:'demo', db:'db', state:'', time:1,
    command:'idle in transaction', info:'SELECT * FROM pg_stat_activity'};
  check(!noiseKind(proc,'postgres'), 'transaction hidden by SQL text');
  check(!noiseKind({...proc,command:'Query',info:'SELECT ID FROM information_schema.processlist'},'mysql'), 'active session hidden by SQL text');
  tests.push('sessions: other users checking activity remain visible');
}

export async function checkImport(open: HTMLElement, tests: string[]) {
  const original = {listTables:api.listTables,runQuery:api.runQuery};
  let queries = 0;
  try {
    api.listTables = async () => ['items','beta'].map(name => ({name, kind:'table',engine:'InnoDB'}));
    api.runQuery = async (...args) => { queries++; return original.runQuery(...args); };
    open.click();
    const file = () => find<HTMLInputElement>('.modal input[type=file]');
    await until(file, 'import did not open');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['id,content\n1,test'], 'fixture.csv', {type:'text/csv'}));
    file().files = transfer.files;
    file().dispatchEvent(new Event('change',{bubbles:true}));
    const select = () => find<HTMLSelectElement>('.modal select.select.mono');
    const replace = () => [...document.querySelectorAll<HTMLInputElement>('.modal input[type=checkbox]')]
      .find(el => el.closest('label')?.textContent?.includes('清空'));
    await until(() => select()?.options.length === 2 && replace(), 'import table selection not ready');
    const choose = async (name:string) => {
      select().value = name;
      select().dispatchEvent(new Event('change',{bubbles:true}));
      await until(() => select()?.value === name && find('.modal-foot .btn:last-child:enabled'), 'target did not settle');
    };
    await choose('items');
    replace()!.click();
    await until(() => replace()?.checked, 'replacement not selectable');
    await choose('beta');
    check(!replace()?.checked, 'replacement leaked into another table');
    find('.modal-foot button:not(.primary)').click();
    await until(() => !file(), 'cancel did not close import');
    await frame();
    check(queries === 0, 'cancel reloaded the table');
    tests.push('import: replacement is per target, cancel does not rerun the data query');
  } finally {
    Object.assign(api,original);
  }
}
