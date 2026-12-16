import React from 'react';
import { createRoot } from 'react-dom/client';
import QueryPanel from '../../src/components/QueryPanel';
import { useApp } from '../../src/store/appStore';
import { api } from '../../src/lib/api';
import '../../src/styles.css';
import '../../src/motion.css';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const check = (condition: unknown, message: string) => { if (!condition) throw Error(message); };
const send = (value: unknown) => (window as any).webkit.messageHandlers.qa.postMessage(JSON.stringify(value));
const root = createRoot(document.getElementById('root')!, { onUncaughtError: error => send({error:String(error)}), onCaughtError: error => send({error:String(error)}) });
const profile = { id: 'fixture', name: 'Demo', kind: 'mysql', host: 'fixture.invalid', port: 3306, username: 'fixture' } as const;
const meta = { id: 'fixture', kind: 'mysql', hasMultipleDatabases: false, currentDatabase: 'demo' } as any;
const tab = { id: 'fixture-tab', kind: 'table', connId: 'fixture', connName: 'Demo', database: 'demo', schema: '', table: 'items', title: 'items', objectKind: 'table' } as const;
const phase = () => document.querySelector<HTMLElement>('[data-opening-phase]')?.dataset.openingPhase;
async function until(test: () => boolean, message: string) {
  for (let i = 0; i < 150; i++) { if (test()) return; await sleep(20); }
  throw Error(message);
}
let clicks = 0, requests = 0;
function Shell() {
  return <div className="app"><header className="toolbar"><button id="navigation" onClick={() => clicks++}>Assets</button></header>
    <div style={{display:'flex',flex:1,minHeight:0}}><aside style={{width:180}}><button>Other connection</button></aside><QueryPanel /></div></div>;
}
function navigationAvailable() {
  const button = document.querySelector<HTMLButtonElement>('#navigation')!;
  const box = button.getBoundingClientRect();
  check(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button, 'loading/error must not cover navigation');
  const before = clicks; button.click(); check(clicks === before + 1, 'navigation stays interactive');
}
async function mount(name: string, connectDelay: number, metadataDelay: number, failure?: string) {
  api.listConnections = async () => [profile];
  api.connect = async () => { requests++; await sleep(connectDelay); if (failure) throw Error(failure); return meta; };
  api.listColumns = async () => { await sleep(metadataDelay); return [{name:'category',dataType:'text'}] as any; };
  api.runQuery = async () => ({ columns: [{name:'category',typeName:'TEXT'}], rows: [['fixture']], rowsAffected: null, truncated: false, elapsedMs: 1, message: null });
  api.listIndexes = async () => [];
  api.getObjectDdl = async () => 'CREATE TABLE items(category TEXT)';
  api.listTables = async () => [];
  useApp.setState({ connections: [], connectionsReady: false, connectionsError: undefined, restoreNotice: {}, meta: {}, connecting: {},
    nodes: {}, rootKeys: [], tabs: [tab], activeTabId: tab.id, passwordPromptId: undefined,
    language: 'zh-CN', loadChildren: async () => {}, loadCatalog: async () => {}, showToast: () => {} });
  root.render(<React.StrictMode><Shell key={name} /></React.StrictMode>);
  await sleep(30);
  await useApp.getState().init();
}
(async () => {
  const tests: string[] = [];
  await mount('fast', 10, 10);
  await until(() => phase() === 'done', 'fast page did not finish');
  check(!document.querySelector('.workspace-opening-cover'), 'fast connections skip the loader');
  await until(() => !!document.querySelector('.data-grid-area .grid'), 'fast path has the completed table');
  navigationAvailable(); tests.push('fast: completed page, no loader flash');

  // 恢复的工作区只有表的身份。模拟索引延迟,表注释和首屏数据都应能先显示。
  const restored = {...tab, id:'restore-table'};
  const title = () => document.querySelector('.ti-bar-title .muted')?.textContent ?? '';
  const indexCount = () => document.querySelector('.ti-bar-tabs button:nth-child(3) b')?.textContent;
  const refresh = () => document.querySelector<HTMLButtonElement>('.ti-bar .icon-btn')!.click();
  const info = {name:tab.table, kind:'table', comment:'订单明细', estimatedRows:977} as const;
  let ddlReads = 0, indexReads = 0, rowReads = 0;
  const lookups: (string | undefined)[] = [];
  let finishIndexes!: () => void;
  const indexes = [{ name:'pk', columns:['id'], primary:true, unique:true }];
  const readPage = api.runQuery;
  api.runQuery = async (...args) => { rowReads++; return readPage(...args); };
  api.listTables = async (_conn, _db, _schema, name) => { lookups.push(name); return [info]; };
  api.listIndexes = async () => {
    indexReads++;
    await new Promise<void>(resolve => { finishIndexes = resolve; });
    return indexes;
  };
  api.getObjectDdl = async () => { ddlReads++; return 'CREATE TABLE items(id INT)'; };
  useApp.setState({tabs:[restored],activeTabId:restored.id});
  await until(() => !!document.querySelector('.data-grid-area .grid') && rowReads > 0, 'missing first page');
  await until(() => title().includes(info.comment), 'restored data page never loaded its table comment');
  check(document.querySelector('.ti-bar-stats')?.textContent?.includes('977'), 'missing table statistics');
  check(lookups.length===1 && lookups[0]===tab.table && indexReads===1 && !ddlReads, 'expected a single targeted lookup and no eager DDL');
  const grid = document.querySelector('.data-grid-area .grid');
  finishIndexes();
  await until(() => indexCount()==='1', 'index count needs an extra click');
  check(grid === document.querySelector('.data-grid-area .grid'), 'header update remounted the grid');
  tests.push('restored table: comment and stats arrive independently of indexes, without loading DDL');

  // 连续刷新时先返回新结果。失败不能抹掉已显示的内容,明确清空的注释则要立刻消失。
  let finishOld!: () => void;
  api.listTables = () => new Promise(resolve => { finishOld = () => resolve([info]); });
  api.listIndexes = async () => [];
  refresh();
  await until(() => !!finishOld, 'refresh did not request current table metadata');
  api.listTables = async () => [{...info,comment:'已更新'}];
  refresh();
  await until(() => title().includes('已更新') && indexCount()==='0', 'missing fresh metadata');
  finishOld(); await sleep(50);
  check(title().includes('已更新'), 'late response overwrote the current comment');
  api.listTables = async () => { throw Error('metadata unavailable'); };
  refresh(); await sleep(90);
  check(title().includes('已更新') && !!document.querySelector('.data-grid-area .grid'), 'failed lookup erased the last known title or data');
  api.listTables = async () => [{...info,comment:null}];
  refresh();
  await until(() => !title().includes('已更新') && title().includes('demo'), 'cleared comment was resurrected');
  check(!ddlReads, 'data refresh must not request DDL');
  document.querySelector<HTMLButtonElement>('.ti-bar-tabs button:last-child')!.click();
  await until(() => ddlReads===1, 'DDL did not load on demand');
  tests.push('header refresh: reject stale replies, retain valid info on failure, allow cleared comments');

  const cached = {...restored, id:'cached-table', objectInfo:info};
  const before = lookups.length;
  api.listTables = async (_conn, _db, _schema, name) => { lookups.push(name); return [info]; };
  useApp.setState({tabs:[cached],activeTabId:cached.id});
  await until(() => title().includes(info.comment) && indexCount()==='0', 'cached comment and empty index count must render');
  check(lookups.length===before && ddlReads===1, 'opening from the tree repeated a table lookup or loaded DDL');
  tests.push('tree: reuse table details immediately, including in a fresh tab');

  // 模拟从「属性」修改注释。刷新后,最初从树带入的注释不能盖掉新值。
  let savedComment: string | undefined;
  api.applyColumnChange = async (target, change) => {
    if (target.table === tab.table && target.column == null && change.kind === 'comment') savedComment = change.text;
  };
  api.listTables = async () => [{...info,comment:savedComment}];
  document.querySelector<HTMLButtonElement>('.ti-bar-tabs button:nth-child(4)')!.click();
  await until(() => !!document.querySelector('.property-cards .struct-editable'), 'missing editable table comment');
  document.querySelector('.property-cards .struct-editable')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  await until(() => !!document.querySelector('.struct-edit-input'), 'comment editor did not open');
  const input = document.querySelector<HTMLInputElement>('.struct-edit-input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input,'更新后的说明');
  input.dispatchEvent(new Event('input',{bubbles:true}));
  await sleep(30);
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  await until(() => title().includes('更新后的说明'), 'edited comment did not replace the cached heading');
  check(ddlReads === 1, 'editing a comment triggered unrelated DDL reads');
  tests.push('properties: edited comment supersedes the cached heading');

  const startCount = requests;
  await mount('slow', 350, 320);
  await until(() => phase() === 'visible', 'slow connection did not show loader');
  const visibleAt = performance.now(), cover = document.querySelector('.workspace-opening-cover');
  navigationAvailable();
  await until(() => !!useApp.getState().meta.fixture, 'connection not completed');
  check(phase() === 'visible', 'connection completion must not remove the first-screen loader');
  check(document.querySelector('.workspace-opening-cover') === cover, 'same loader spans connection and metadata');
  check(document.querySelector('.workspace-opening-page')?.hasAttribute('inert'), 'incomplete metadata is hidden');
  await until(() => phase() === 'leaving', 'loader did not begin crossfade');
  check(performance.now() - visibleAt >= 550, 'visible loader must not flash away immediately');
  check(document.querySelector('.data-grid-area .grid'), 'metadata must be ready before revealing content');
  check(requests === startCount + 1, 'StrictMode must not connect twice');
  const page = document.querySelector('.workspace-opening-page')!;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const transition = page.getAnimations().find(animation => 'transitionProperty' in animation && animation.transitionProperty === 'opacity');
    check(transition, 'normal motion keeps a crossfade');
  }
  await until(() => phase() === 'done', 'crossfade did not finish');
  check(document.querySelector('.workspace-opening-page') === page, 'revealing content does not remount it');
  tests.push('slow: one stable loader through first screen, minimum visibility, smooth crossfade');

  for (const failure of ['CREDENTIAL_REQUIRED', 'CREDENTIAL_REJECTED', 'offline']) {
    await mount(failure, 20, 0, failure);
    await until(() => phase() === 'done', 'failure did not expose recovery');
    check(document.querySelector('.disconnected-card'), 'failure needs inline retry');
    check(!useApp.getState().passwordPromptId, 'failure cannot open a global password dialog');
    navigationAvailable(); tests.push(`${failure}: inline retry, global navigation usable`);
  }
  send({tests});
})().catch(error => send({error:String(error)}));
