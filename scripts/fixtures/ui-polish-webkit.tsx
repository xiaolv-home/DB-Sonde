// Synthetic UI only. WKWebView uses non-persistent storage; no database is opened.
import React, { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useDismissTransition } from '../../src/hooks/useDismissTransition';
import AssetShell, { AssetChromeHost, openAsset } from '../../src/features/assets/AssetShell';
import { useAi } from '../../src/features/ai/aiStore';
import { useDatasets } from '../../src/features/datasets/datasetsStore';
import { useMetrics } from '../../src/features/metrics/metricsStore';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { closeCompletion, startCompletion } from '@codemirror/autocomplete';
import ElapsedTime from '../../src/components/ElapsedTime';
import QueryPanel from '../../src/components/QueryPanel';
import type { QueryTab } from '../../src/store/appTypes';
import App from '../../src/App';
import { checkCanvas } from './canvas-webkit';
import { checkFiles } from './files-webkit';
import { checkDashboardEdits } from './dashboard-edits-webkit';
import { checkDatasets } from './dataset-webkit';
import { checkSettings } from './settings-webkit';
import { checkQueryViewport, checkTableRaces, checkTableViewport } from './grid-viewport-webkit';
import { checkEdits, checkImport, checkPreviewEdits, checkConnectionsAndMetrics, checkHistoryRestore } from './editing-webkit';
import { checkObjectBrowser } from './object-browser-webkit';
import { api } from '../../src/lib/api';
import { applyTheme } from '../../src/store/themes';
import ConnectionDialog from '../../src/components/ConnectionDialog';
import ResultGrid from '../../src/components/ResultGrid';
import type { QueryResult } from '../../src/types';
import WorkspaceTabBar from '../../src/components/WorkspaceTabBar';
import { useApp } from '../../src/store/appStore';
import '../../src/styles.css';
import '../../src/motion.css';
const send = (value: unknown) => (window as any).webkit.messageHandlers.qa.postMessage(JSON.stringify(value));
const check = (value: unknown, message: string) => { if (!value) throw Error(message); };
const sleep = (ms: number) => new Promise(resolve=>setTimeout(resolve,ms));
const nextPaint = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

// A CI WebView can present its first frame after the old fixed sampling delay.
// Check the actual geometry on every frame, including the end of each transition.
async function waitForFrame(condition: () => boolean, failure: () => string) {
  const limit = performance.now() + 1200;
  while (!condition()) {
    if (performance.now() >= limit) throw Error(failure());
    await nextPaint();
  }
}

// Exercise both preferences in the isolated WebView, regardless of the host's
// accessibility settings. Keep CSS media rules and JS matchMedia in sync.
function motionFixture() {
  const match = window.matchMedia;
  const sheet = document.querySelector<HTMLStyleElement>('#qa-styles')!.sheet!;
  const rules = Array.from(sheet.cssRules)
    .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule)
    .map(rule => ({rule, query: rule.media.mediaText}))
    .filter(({query}) => /^\(prefers-reduced-motion: (reduce|no-preference)\)$/.test(query));
  check(rules.length > 0, 'missing motion styles');
  return (mode: 'reduce' | 'no-preference' | 'system') => {
    const media = (query: string) => {
      if (mode === 'system' || !query.includes('prefers-reduced-motion')) return query;
      return query === '(prefers-reduced-motion: ' + mode + ')' ? 'all' : 'not all';
    };
    for (const {rule, query} of rules) rule.media.mediaText = media(query);
    window.matchMedia = mode === 'system' ? match : query => match.call(window, media(query));
  };
}

function midpoint(animation: Animation) {
  animation.pause();
  animation.currentTime = animation.effect!.getComputedTiming().activeDuration / 2;
}

const root = createRoot(document.getElementById('root')!, {onUncaughtError:error=>send({error:String(error)})});
let closed = 0;
// Inspect the real exit at its midpoint even on a slow or throttled WebKit runner.
async function pauseDismissal(surface: Element, close: () => void) {
  const before = new Set(surface.getAnimations());
  close();
  const exits = surface.getAnimations().filter(animation => !before.has(animation));
  check(exits.length === 1, 'expected a single exit animation');
  const exit = exits[0];
  midpoint(exit);
  await sleep(0);
  return exit;
}

function Surface({close}: {close:()=>void}) {
  const {ref,closing,dismiss} = useDismissTransition(close);
  return <div id="surface" ref={ref} inert={closing} className="modal-backdrop"><div className="modal"><input defaultValue="keep this draft"/><button id="dismiss" onClick={dismiss}>Close</button></div></div>;
}
function DismissFixture() {
  const [open,setOpen] = useState(true);
  return open ? <Surface close={()=>{closed++;setOpen(false);}}/> : null;
}
function AssetsFixture() {
  const datasets = useDatasets(s=>s.open), metrics = useMetrics(s=>s.open);
  const section = datasets ? 'datasets' : metrics ? 'metrics' : null;
  return <AssetChromeHost section={section}><AssetShell title={section ?? 'closed'}><input id="asset-draft" defaultValue="retained content"/></AssetShell></AssetChromeHost>;
}
(async()=>{
  const tests: string[] = [];
  useApp.setState({activeTabId:'clock-a'});
  const startedAt = Date.now() - 2000;
  root.render(<div><span id="clock-a"><ElapsedTime tabId="clock-a" startedAt={startedAt} interval={50}/></span>
    <span id="clock-b"><ElapsedTime tabId="clock-b" startedAt={startedAt} interval={50}/></span></div>);
  await sleep(90);
  const clocks = () => ['clock-a','clock-b'].map(id => Number(document.getElementById(id)!.textContent));
  const [a, b] = clocks();
  await sleep(180);
  check(clocks()[0] > a && clocks()[1] === b, 'only the active timer should update');
  useApp.setState({activeTabId:'clock-b'});
  await sleep(80);
  const [frozen, resumed] = clocks();
  check(resumed > b && resumed >= 2, 'resuming keeps the original time base');
  Object.defineProperty(document, 'hidden', {configurable:true, value:true});
  document.dispatchEvent(new Event('visibilitychange'));
  const paused = clocks()[1];
  await sleep(180);
  check(clocks()[0] === frozen && clocks()[1] === paused, 'hidden window must pause both timers');
  Reflect.deleteProperty(document,'hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await sleep(80);
  check(clocks()[0] === frozen && clocks()[1] > paused, 'resuming only restarts the active timer');
  useApp.setState({activeTabId:undefined});
  tests.push('timers: pause background work, resume visible interval from its start time');
  const setMotion = motionFixture();
  setMotion('no-preference');
  root.render(<React.StrictMode><DismissFixture key="first"/></React.StrictMode>);await sleep(260);
  const surface = document.querySelector<HTMLElement>('#surface')!;
  const closeButton = document.querySelector<HTMLButtonElement>('#dismiss')!;
  const exit = await pauseDismissal(surface, () => { closeButton.click(); closeButton.click(); });
  const opacity = Number(getComputedStyle(surface).opacity);
  check(surface.isConnected && opacity>0 && opacity<1,'dismiss must fade the existing surface');
  check(surface.inert && surface.querySelector('input')?.value==='keep this draft','closing must keep draft and prevent duplicate interactions');
  exit.play();
  await exit.finished;await sleep(40);check(!surface.isConnected && closed===1,'dismiss must complete once');
  tests.push('dismiss: original content fades continuously; repeated close runs once');

  root.render(<DismissFixture key="cancelled"/>);await sleep(240);
  document.querySelector<HTMLButtonElement>('#dismiss')!.click();root.render(<div>new surface</div>);await sleep(230);
  check(closed===1,'unmount must cancel the old dismissal');
  tests.push('dismiss: cancelled animation cannot dismiss a newer surface');

  setMotion('reduce');
  root.render(<DismissFixture key="reduced"/>);await sleep(40);
  document.querySelector<HTMLButtonElement>('#dismiss')!.click();await sleep(20);
  check(closed===2 && !document.querySelector('#surface'),'reduced motion must dismiss immediately');
  setMotion('no-preference');
  tests.push('dismiss: system reduced-motion preference skips animation');

  openAsset('datasets');root.render(<React.StrictMode><AssetsFixture/></React.StrictMode>);await sleep(300);
  const overlay = document.querySelector('.asset-overlay');
  document.querySelector<HTMLButtonElement>('.asset-nav:not([aria-current])')!.click();await sleep(40);
  check(document.querySelector('.asset-overlay')===overlay,'asset navigation must retain its chrome');
  const overlayExit = await pauseDismissal(overlay!, () => document.querySelector<HTMLButtonElement>('.asset-head button[title="关闭"]')!.click());
  check(document.querySelector<HTMLInputElement>('#asset-draft')?.value==='retained content','portal content disappeared before its shell');
  overlayExit.play();
  await overlayExit.finished;await sleep(40);check(!document.querySelector('.asset-overlay'),'portal close did not dismiss its owner');
  openAsset('datasets');await sleep(250);
  document.querySelector<HTMLButtonElement>('.asset-head button[title="关闭"]')!.click();await sleep(250);
  check(!document.querySelector('.asset-overlay'),'reopening must reset the dismissal state');
  tests.push('assets: stable navigation, intact portal during fade, reopen and close');

  const tab = {kind:'table',connId:'fixture',connName:'Demo',database:'demo',schema:'',table:'items',objectKind:'table'} as const;
  useApp.setState({tabs:[{...tab,id:'foreground',title:'Foreground'},{...tab,id:'background',title:'Background'}],activeTabId:'foreground',dirtyTabs:{},savedQueries:[]});
  root.render(<WorkspaceTabBar/>);await sleep(100);
  const selected: string[] = [];
  const unsubscribe = useApp.subscribe(s=>selected.push(s.activeTabId));
  const backgroundClose = document.querySelector<HTMLButtonElement>('#open-tab-background + .qt-close')!;
  check(backgroundClose.tagName==='BUTTON' && !!backgroundClose.getAttribute('aria-label'),'close must be a labelled keyboard button');
  backgroundClose.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));backgroundClose.click();await sleep(40);unsubscribe();
  check(!selected.includes('background') && useApp.getState().activeTabId==='foreground','closing a background tab must never activate it');
  check(useApp.getState().tabs.length===1,'close must still remove the requested tab');
  tests.push('tabs: accessible close removes background tab without flashing its workspace');
  useApp.setState({dialogOpen:true,dialogEditing:undefined});
  root.render(<ConnectionDialog/>);await sleep(260);
  const form = document.querySelector<HTMLElement>('.modal')!;
  const body = document.querySelector<HTMLElement>('.modal-body')!;
  const foot = document.querySelector<HTMLElement>('.modal-foot')!;
  form.style.maxHeight = '400px';await sleep(30);
  check(foot.getBoundingClientRect().bottom <= form.getBoundingClientRect().bottom + 1,'form actions escaped the modal');
  check(body.scrollHeight > body.clientHeight && getComputedStyle(body).overflowY==='auto','long form must scroll inside fixed actions');
  check(form.getBoundingClientRect().bottom < window.innerHeight,'modal escaped viewport');
  tests.push('forms: long content scrolls while title and actions stay visible');
  const result: QueryResult = {
    columns:[{name:'id',typeName:'INT'}, {name:'content',typeName:'TEXT'}],
    rows:[[1,'old'],[2,'row 2'],[3,'row 3']], rowsAffected:null, elapsedMs:1, truncated:false, message:null,
  };
  const saved: unknown[] = [];
  const errors: string[] = [];
  root.render(<div style={{height:280,display:'flex'}}><ResultGrid result={result} editable
    onSaveEdits={async edits=>{ saved.push(edits); }} onEditError={error=>errors.push(error)} /></div>);
  await sleep(160);
  const grid = document.querySelector<HTMLElement>('.grid')!;
  const cells = () => [...grid.querySelectorAll<HTMLElement>('.g-cell')];
  const key = (name: string, shiftKey = false, metaKey = false) =>
    grid.dispatchEvent(new KeyboardEvent('keydown',{key:name,shiftKey,metaKey,bubbles:true,cancelable:true}));
  const mouse = (type: string, cell: HTMLElement) => cell.dispatchEvent(new MouseEvent(type,{bubbles:type !== 'mouseenter',buttons:type === 'mousedown' ? 1 : 0}));
  mouse('mousedown', cells()[0]); await sleep(20);
  window.dispatchEvent(new Event('blur'));
  mouse('mouseover', cells()[5]); await sleep(30);
  check(grid.querySelectorAll('.g-cell.selected').length === 1,'selection drag survived window blur');
  key('ArrowRight',true);await sleep(30);
  check(grid.querySelectorAll('.g-cell.selected').length === 2,'Shift+arrow must grow the range');
  key('Escape');await sleep(30);
  check(!grid.querySelector('.g-cell.selected'),'Escape must clear the selection');
  const edges = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.grid-selection-edge')];
  const commandDown = (el: HTMLElement) =>
    el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,metaKey:true,buttons:1}));
  mouse('mousedown', cells()[5]); await sleep(20);
  mouse('mouseover', cells()[0]); await sleep(30); mouse('mouseup', cells()[0]);
  const box = edges(grid).map(edge=>edge.getBoundingClientRect());
  const topLeft = cells()[0].getBoundingClientRect(), bottomRight = cells()[5].getBoundingClientRect();
  check(document.activeElement===grid && getComputedStyle(grid).outlineStyle==='none' &&
    getComputedStyle(cells()[5]).boxShadow==='none' && getComputedStyle(cells()[5]).backgroundColor!==getComputedStyle(cells()[0]).backgroundColor,
    'grid focus must not draw a toolbar stripe or a second box around the active cell');
  check(box.length===4 && box.every(edge=>edge.width===1 || edge.height===1) &&
    Math.min(...box.map(e=>e.left))===topLeft.left && Math.min(...box.map(e=>e.top))===topLeft.top &&
    Math.max(...box.map(e=>e.right))===bottomRight.right && Math.max(...box.map(e=>e.bottom))===cells()[5].parentElement!.getBoundingClientRect().bottom &&
    edges(grid).every(e=>getComputedStyle(e).pointerEvents==='none'), 'reverse drag did not outline the full range');
  mouse('mousedown',cells()[0]);mouse('mouseup',cells()[0]);
  commandDown(cells()[5]);mouse('mouseup',cells()[5]); await sleep(40);
  check(edges(grid).length===8 && grid.querySelectorAll('.g-cell.selected').length===2,'disjoint selections need separate outlines');
  key('Escape');await sleep(30);
  check(!edges(grid).length, 'Escape left an outline');
  tests.push('selection: no grid focus stripe, reverse drag, separate ranges and Escape');
  mouse('mousedown', cells()[1]); await sleep(30);
  const paste = (text: string) => {
    const data = new DataTransfer();
    data.setData('text/plain',text);
    grid.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  };
  paste('first\tsecond');await sleep(30);
  check(errors.length === 1 && !grid.querySelector('.g-cell.dirty'),'out-of-bounds paste must not stage half the rectangle');
  paste('"first\nsecond"');await sleep(30);
  key('s',false,true);await sleep(30);
  check(JSON.stringify(saved) === JSON.stringify([[{row:0,column:1,oldValue:'old',newValue:'first\nsecond'}]]),
    'paste must preserve a quoted line break in one cell');
  tests.push('grid: blur ends drag, keyboard selection clears, paste preserves multiline cells and rejects partial writes');
  await checkEdits(root, result, tests);
  const profile = {id:'fixture', name:'Development', kind:'mysql', host:'fixture.invalid', port:3306, username:'fixture'} as const;
  api.listColumns = async () => [{name:'id',dataType:'INT',nullable:false,isPrimaryKey:true}, {name:'content',dataType:'TEXT',nullable:true,isPrimaryKey:false}];
  api.runQuery = async () => result;
  useApp.setState({
    init: async () => {}, connectionsReady:true, connections:[profile], sidebarWidth:200,
    meta:{fixture:{id:'fixture',kind:'mysql',serverVersion:'QA',currentDatabase:'demo',hasSchemas:false,hasMultipleDatabases:true,manualTransactions:true}},
    tabs:[{...tab,id:'chrome-short',title:'order_items'},{...tab,id:'chrome-table',title:'customer_order_monthly_summary'}], activeTabId:'chrome-table',
    dialogOpen:false, passwordPromptId:undefined, dirtyTabs:{}, rootKeys:[], nodes:{},
  });
  root.render(<div id="compact-workspace" style={{width:710}}><App /></div>);
  await sleep(320);
  const actions = [...document.querySelectorAll<HTMLButtonElement>('.data-transfer button')];
  const toolbar = document.querySelector<HTMLElement>('.data-toolbar')!;
  check(actions.length === 3, 'table actions did not mount');
  await checkImport(actions[0], tests);
  const shortTitle = document.querySelector<HTMLElement>('#open-tab-chrome-short .qt-title')!;
  check(shortTitle.scrollWidth <= shortTitle.clientWidth, 'short tab titles must fit without ellipsis');
  for (const theme of ['light', 'dark', 'paper'] as const) {
    applyTheme(theme);
    await sleep(25);
    const viewport = document.querySelector('#compact-workspace')!.getBoundingClientRect();
    check([...document.querySelectorAll('.toolbar-workspaces button')].every(button =>
      button.getBoundingClientRect().right <= viewport.right && !!button.getAttribute('aria-label')),
      'compact main toolbar keeps every action visible and labelled');
    check(actions.every(button => button.getBoundingClientRect().right <= toolbar.getBoundingClientRect().right &&
      getComputedStyle(button.querySelector('span')!).display === 'none' && !!button.getAttribute('aria-label')),
      'compact table toolbar keeps export and import actions visible and labelled');
  }
  for (const language of ['zh-CN', 'en'] as const) {
    document.documentElement.lang = language;
    useApp.setState({language});
    await sleep(25);
    check([...document.querySelectorAll<HTMLElement>('.st-label')].every(label => label.scrollWidth <= label.clientWidth + 1),
      'narrow sidebar keeps the section names readable in both languages');
  }
  const tableCell = document.querySelector<HTMLElement>('.data-grid-area .g-cell')!;
  mouse('mousedown', tableCell);
  await sleep(25);
  check(document.querySelectorAll('.gh-cell.is-current').length === 1 &&
    document.querySelectorAll('.g-gutter.is-current').length === 1, 'active cell marks its own header and row number');
  tests.push('workbench: compact controls and bilingual labels fit across all themes; grid coordinates follow the active cell');

  // A narrow workbench with a long tree and overflowing tab strip.
  const pointer = (target: EventTarget, type: string, clientX: number, pointerId = 7) =>
    target.dispatchEvent(new PointerEvent(type, { bubbles:true, button:0, pointerId, clientX }));
  const find = (selector: string) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw Error('missing ' + selector);
    return element;
  };
  // Exercise the actual right rail, including an interrupted close and a
  // notification arriving before the old one has finished fading out.
  const rail = find('.ai-rail');
  const fullWidth = find('.body').clientWidth;
  useAi.setState({panelOpen:true});
  await sleep(260);
  const openWidth = rail.offsetWidth;
  check(openWidth > 0 && !rail.inert && find('.ai-panel').offsetWidth === openWidth, 'AI rail did not open');
  useAi.setState({settingsOpen:true});
  await sleep(210);
  const disclosure = find('.ai-roles:has(.ai-instruction-editor)');
  const foldedHeight = disclosure.offsetHeight;
  const summary = disclosure.querySelector('summary')!;
  const instructionDraft = disclosure.querySelector('textarea')!;
  summary.click();
  await sleep(220);
  const expandedHeight = disclosure.offsetHeight;
  check(expandedHeight > foldedHeight, 'instructions did not open');
  const nativeMotion = CSS.supports('selector(details::details-content)');
  await nextPaint();
  summary.click();
  if (nativeMotion) {
    const seen = new Set<number>();
    await waitForFrame(() => {
      const height = disclosure.offsetHeight;
      seen.add(height);
      return height > foldedHeight && height < expandedHeight;
    }, () => 'native disclosure skipped intermediate frames: ' +
      JSON.stringify({foldedHeight, expandedHeight, seen: [...seen]}));
  }
  await waitForFrame(() => disclosure.offsetHeight === foldedHeight, () => 'instructions did not fold');
  check(disclosure.querySelector('textarea') === instructionDraft && instructionDraft.isConnected,
    'instructions lost their draft');
  useAi.setState({settingsOpen:false});
  tests.push('settings: native disclosure folds smoothly without replacing its textarea');
  flushSync(() => useAi.setState({panelOpen:false}));
  const slide = rail.getAnimations().find(a => 'transitionProperty' in a && a.transitionProperty === 'width');
  if (!slide) throw Error('AI rail has no width transition: ' + getComputedStyle(rail).transition);
  midpoint(slide);
  check(rail.inert && rail.offsetWidth < openWidth && rail.offsetWidth > 0 &&
    find('.ai-panel').offsetWidth === openWidth, 'AI rail must clip, not rewrap its content');
  slide.play();
  flushSync(() => useAi.setState({panelOpen:true}));
  await sleep(240);
  check(!rail.inert && rail.offsetWidth === openWidth && !!find('.ai-panel'), 'stale exit closed the new rail');
  useAi.setState({panelOpen:false});
  await sleep(240);
  check(!rail.offsetWidth && !document.querySelector('.ai-panel') && find('.body').clientWidth === fullWidth,
    'closed AI rail still takes space');
  setMotion('reduce');
  flushSync(() => useAi.setState({panelOpen:true}));
  check(!rail.getAnimations().length && rail.offsetWidth === openWidth, 'reduced motion must open the rail immediately');
  flushSync(() => useAi.setState({panelOpen:false}));
  check(!rail.offsetWidth && !rail.getAnimations().length && !document.querySelector('.ai-panel'),
    'reduced motion must release the rail immediately');
  setMotion('no-preference');
  tests.push('panels: fixed contents, smooth reversal, release on close, reduced motion');

  useApp.setState({toast:{kind:'info',text:'first'}});
  await sleep(160);
  flushSync(() => useApp.setState({toast:undefined}));
  check(find('.toast').inert, 'old notification must be inert on exit');
  useApp.setState({toast:{kind:'info',text:'next'}});
  await sleep(180);
  check(find('.toast').textContent === 'next' && !find('.toast').inert, 'old exit removed the new notification');
  useApp.setState({toast:undefined});
  await sleep(180);
  check(!document.querySelector('.toast'), 'old notification left in the DOM');
  tests.push('notifications: late exit cannot remove the next message');

  const rootKeys = Array.from({length:60}, (_,i) => 'orders_' + i);
  const nodes = Object.fromEntries(rootKeys.map(key => [key, {
    key, label:key, kind:'table', connId:'fixture', childKeys:[], loaded:true, loading:false, expanded:false, hasChildren:true,
  }]));
  const manyTabs = rootKeys.slice(0,9).map(key=>({...tab, id:key, title:'monthly_' + key}));
  const columns = rootKeys.slice(0,9).map(name=>({ name, typeName:'INT' }));
  const largeResult = {...result, columns, rows:Array.from({length:110}, (_,r)=>columns.map((_,c)=>r+c))};
  api.runQuery = async () => largeResult;
  api.listTables = async () => rootKeys.map(name=>({name,kind:'table',engine:'InnoDB',estimatedRows:12000}));
  api.listRoutines = async () => [];
  api.listIndexes = async () => [];
  api.getObjectDdl = async () => 'CREATE TABLE items (id int)';
  useApp.setState({rootKeys,nodes,tabs:manyTabs,activeTabId:'orders_8'});
  await sleep(240);
  const tabVisible = () => {
    const bar = find('.tabbar').getBoundingClientRect(), active = find('.qtab.active').getBoundingClientRect();
    return active.left >= bar.left - 1 && active.right <= bar.right + 1;
  };
  check(tabVisible() && find('.tabbar').scrollLeft > 0, 'active tab must scroll into view');
  const side = find('.side-body');
  check(side.querySelectorAll('.node').length < rootKeys.length, 'offscreen tree rows must not all be mounted');
  side.scrollTop = side.scrollHeight;
  await sleep(45);
  check([...side.querySelectorAll('.node .label')].at(-1)?.textContent === rootKeys.at(-1), 'tree must reach final row');
  side.scrollTop = 440;
  find('.side-tab:nth-child(2)').click(); await sleep(40);
  find('.side-tab:first-child').click(); await sleep(40);
  check(side.scrollTop === 440,'returning to connections lost tree position');
  pointer(find('.resizer-x'),'pointerdown',200);
  pointer(window,'pointermove',244);
  pointer(window,'pointermove',480,8);
  window.dispatchEvent(new Event('blur'));
  pointer(window,'pointermove',375);
  await sleep(80);
  check(!document.body.classList.contains('is-dragging') && useApp.getState().sidebarWidth===244 && tabVisible(),
    'drag must ignore other pointers, stop on blur and reveal current tab');
  tests.push('navigation: retained sidebar scroll, visible active tab, interrupted resize');

  const head = find('.gh-cell');
  mouse('mouseover',head); mouse('mouseout',head); await sleep(260);
  check(!document.querySelector('.gh-tip'),'pointer sweep left a tooltip');
  mouse('mouseover',head); await sleep(300);
  check(document.querySelector('.gh-tip'),'stationary pointer lost tooltip');
  const initialWidth = head.offsetWidth;
  pointer(find('.col-resizer'),'pointerdown',100);
  pointer(window,'pointermove',136);
  pointer(window,'pointerup',136);
  await sleep(50);
  check(!document.querySelector('.gh-tip') && head.offsetWidth===initialWidth+36,'resize did not dismiss hint or flush final width');
  const beforeRefresh = find('.data-grid-area .grid');
  beforeRefresh.scrollTop = 580;
  beforeRefresh.scrollLeft = 80;
  await sleep(70);
  api.runQuery = async () => { throw Error('simulated refresh failure'); };
  find('.ti-bar .icon-btn').click(); await sleep(90);
  const retry = find('.grid-refresh-error button');
  const rect = retry.getBoundingClientRect();
  check(retry.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)), 'refresh error blocked its own retry button');
  api.runQuery = async () => largeResult;
  retry.click(); await sleep(180);
  const reloaded = find('.data-grid-area .grid');
  check(reloaded!==beforeRefresh && reloaded.scrollTop===580 && reloaded.scrollLeft===80 &&
    find('.gh-cell').offsetWidth===initialWidth+36, 'refresh lost offsets or widths');
  flushSync(() => find('.ti-bar-tabs button:nth-child(2)').click());
  check(getComputedStyle(find('.inspector-body')).opacity === '1','inspector content blinked on switch');
  const metadata = find('.inspector-body > div:first-child');
  check(metadata.getAnimations().length === 1 && !reloaded.getAnimations().length, 'animate metadata only, not the grid');
  find('.ti-bar-tabs button:first-child').click(); await sleep(80);
  check(reloaded.scrollTop===580,'returning from metadata lost grid position');
  await checkTableViewport(largeResult, initialWidth + 36);
  api.runQuery = async () => ({...largeResult, columns:[...columns].reverse()});
  find('.ti-bar .icon-btn').click(); await sleep(120);
  check(find('.gh-cell').offsetWidth===initialWidth && find('.grid').scrollTop===0 && find('.grid').scrollLeft===0,'schema change reused old layout');
  tests.push('table: viewport survives refresh, sort, filter and page size changes, resets for changed columns');

  const currentGrid = () => [...document.querySelectorAll<HTMLElement>('.grid')].find(el=>el.clientHeight>0)!;
  const staleGrid = currentGrid();
  staleGrid.scrollTop = 1450;
  staleGrid.scrollLeft = 450;
  await sleep(50);
  let finishRefresh!: (result: QueryResult) => void;
  api.runQuery = () => new Promise(resolve => { finishRefresh=resolve; });
  find('.ti-bar .icon-btn').click(); await sleep(60);
  api.runQuery = async () => largeResult;
  find('#open-tab-orders_2').click(); await sleep(90);
  finishRefresh({...largeResult, columns:[...columns].reverse()});
  await sleep(70);
  find('#open-tab-orders_8').click(); await sleep(110);
  check(!staleGrid.isConnected && currentGrid().scrollTop===1450 && currentGrid().scrollLeft===450,
    'background refresh reset the hidden viewport');
  tests.push('tabs: a refresh finishing offscreen restores both axes');
  await checkTableRaces({ ...largeResult, columns: [...columns].reverse() });
  tests.push('tabs: rapid sorts, filters, hidden replies, stale pages and retry');

  // A wide, tall query result exercises real tabs and the shared grid, without opening a database.
  const wide = {...result, columns:Array.from({length:96},(_,c)=>({name:'c'+c,typeName:'INT'})),
    rows:Array.from({length:50000},(_,r)=>Array.from({length:96},(_,c)=>r*1000+c))};
  const queries: QueryTab[] = Array.from({length:6},(_,i)=>({
    kind:'query',id:'stress'+i,title:'orders_'+i,connId:'fixture',connName:'Demo',database:'demo',
    sql:'SELECT * FROM orders_'+i,running:false,result:wide,view:'grid',activeExecutionIndex:0,
    executions:[{sql:'SELECT * FROM orders_'+i,result:wide}],
  }));
  const editableTab = {...tab, id:'edit', title:'edit'};
  api.runQuery = async () => wide;
  useApp.setState({tabs:[editableTab,...queries],activeTabId:'edit',resultHeight:390,resultCollapsed:false});
  await sleep(160);
  const draft = currentGrid();
  const editCell = draft.querySelector<HTMLElement>('.g-cell')!;
  mouse('mousedown',editCell);
  mouse('dblclick',editCell);
  await sleep(60);
  const input = draft.querySelector<HTMLInputElement>('.cell-editor')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'345');
  input.dispatchEvent(new Event('input',{bubbles:true}));
  await sleep(30);
  draft.scrollLeft=7000;
  draft.scrollTop=2320;
  await sleep(80);
  check(input.isConnected && input.value==='345' && draft.querySelectorAll('.g-cell').length<1000,
    'offscreen editor must stay mounted without rendering intervening cells');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  await sleep(40);
  for (let i=0; i<queries.length; i++) {
    find('#open-tab-stress'+i).click();
    await nextPaint(); await nextPaint();
    const scroller = currentGrid();
    scroller.scrollTop=29000*(i+1);
    scroller.scrollLeft=168*(i+4);
    await nextPaint(); await nextPaint();
    const bounds = scroller.getBoundingClientRect();
    const first = document.elementFromPoint(bounds.x+96,bounds.y+52)?.closest<HTMLElement>('.g-cell');
    check(first?.textContent===String((i+1)*1000000+i+4),'wrong logical cell after two-axis jump on tab '+i);
    check(scroller.querySelectorAll('.g-cell').length<800,'offscreen columns mounted');
    mouse('mousedown',first!); mouse('mouseup',first!);
    await nextPaint();
  }
  check(document.querySelectorAll('.grid:has(.g-cell)').length<=3,'hidden grid nodes grew with tab count');
  for (let i=0;i<queries.length;i++) {
    find('#open-tab-stress'+i).click();
    await nextPaint();
    const scroller = currentGrid();
    check(scroller.scrollTop===29000*(i+1) && scroller.scrollLeft===168*(i+4) &&
      scroller.querySelector('.g-cell.focus')?.textContent===String((i+1)*1000000+i+4),
      'first visible frame lost selection or position on tab '+i);
  }
  const wideGrid = currentGrid();
  const at = (x: number,y: number) => {
    const rect = wideGrid.getBoundingClientRect();
    return document.elementFromPoint(rect.left+x,rect.top+y)!.closest<HTMLElement>('.g-cell,.gh-cell')!;
  };
  wideGrid.scrollLeft=0; wideGrid.scrollTop=0; await nextPaint(); await nextPaint();
  mouse('mousedown',at(90,54)); await nextPaint();
  wideGrid.scrollLeft=168*40; wideGrid.scrollTop=29*40000; await nextPaint(); await nextPaint();
  const endCell = at(90,54);
  endCell.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,buttons:1}));
  await waitForFrame(() => endCell.classList.contains('selected'), () => 'drag missed the target cell after scrolling');
  mouse('mouseup',endCell);
  const selectionNodes = edges(wideGrid);
  check(selectionNodes.length===4, 'large selection generated per-cell outlines');
  wideGrid.scrollLeft=168*10; wideGrid.scrollTop=29*20000; await nextPaint(); await nextPaint();
  const viewport = wideGrid.getBoundingClientRect();
  check(at(90,54).classList.contains('selected') && selectionNodes.every(edge=>{
    const b = edge.getBoundingClientRect();
    return edge.isConnected && (b.bottom<=viewport.top || b.right<=viewport.left || b.top>=viewport.bottom || b.left>=viewport.right);
  }), 'virtual window drew a spurious selection border at the viewport edge');
  // React can commit a continuous mouse event after the next paint. Verify
  // each range by column name as well as outline count, including after mouseup.
  const selectedColumns = () => Array.from(wideGrid.querySelectorAll('.gh-cell.colsel .gh-name'),
    node => node.textContent).join(',');
  const expectColumns = (names: string, edgeCount: number) => waitForFrame(
    () => selectedColumns() === names && edges(wideGrid).length === edgeCount,
    () => 'expected ' + names + ' with ' + edgeCount + ' edges, got ' +
      selectedColumns() + ' with ' + edges(wideGrid).length + ' edges');
  const left = at(90,18);
  mouse('mousedown',left);mouse('mouseup',left);
  await expectColumns('c10',4);
  commandDown(at(426,18));
  await expectColumns('c10,c12',8);
  // Extend the second range backwards until it touches the first.
  const middle = at(258,18);
  middle.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,buttons:1,metaKey:true}));
  await expectColumns('c10,c11,c12',4);
  mouse('mouseup',middle);
  await nextPaint();
  await expectColumns('c10,c11,c12',4);
  tests.push('selection: two-axis scrolling across 40k rows, attached borders and additive column drag');
  find('#open-tab-edit').click(); await nextPaint();
  check(currentGrid()===draft && draft.scrollLeft===7000 && draft.scrollTop===2320 && useApp.getState().dirtyTabs.edit,
    'discarding background cell nodes must not discard changes');
  draft.scrollTop=0; draft.scrollLeft=0; await sleep(80);
  check(draft.querySelector('.g-cell.dirty')?.textContent==='345','pending edit lost on return');
  draft.dispatchEvent(new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true}));
  await sleep(60);
  check(!draft.querySelector('.g-cell.dirty') && !useApp.getState().dirtyTabs.edit,'returning to a tab broke undo');
  const secondCell = draft.querySelectorAll<HTMLElement>('.g-cell')[1];
  mouse('mousedown',secondCell); mouse('mouseup',secondCell); await nextPaint();
  draft.dispatchEvent(new KeyboardEvent('keydown',{key:'8',bubbles:true,cancelable:true}));
  await sleep(45);
  draft.focus();
  await sleep(55);
  check(draft.querySelector('.g-cell.dirty')?.textContent==='8', 'a previous Enter swallowed the next blur edit');
  draft.dispatchEvent(new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true}));
  await sleep(30);
  tests.push('large grid: 50k rows, 96 columns, six query tabs, draft retention and undo');

  api.listTables = async () => Array.from({length:12000},(_,i)=>({name:'order_'+String(i).padStart(5,'0'),kind:'table'}));
  const dbTab = {kind:'database', id:'db-flow', title:'demo', database:'demo', schema:'', connId:'fixture', connName:'Demo'} as const;
  useApp.setState({tabs:[dbTab],activeTabId:dbTab.id});
  await sleep(200);
  const objectList = find('.object-grid-wrap');
  const objectTable = find('.object-grid');
  objectList.scrollTop=270000;
  const listRect = objectList.getBoundingClientRect();
  const expectObject = (y: number, name: string) => waitForFrame(
    () => document.elementFromPoint(listRect.x + 48, y)?.closest('tr')?.querySelector('.object-name')
      ?.textContent?.trim() === name, () => 'missing visible object ' + name);
  await expectObject(listRect.y + 47, 'order_09000');
  check(objectTable.querySelectorAll('.openable').length < 90, 'large object list mounted offscreen rows');
  objectList.scrollTop = objectList.scrollHeight;
  await expectObject(listRect.bottom - 16, 'order_11999');
  objectList.scrollTop = 0;
  await expectObject(listRect.y + 47, 'order_00000');
  objectList.scrollTop=360;
  await expectObject(listRect.y + 47, 'order_00012');
  objectList.scrollLeft=96;
  await nextPaint();
  let rejectRefresh!: (error: Error) => void;
  api.listTables = () => new Promise((_,reject) => { rejectRefresh = reject; });
  find('.database-browser .ti-header button:last-child').click();
  await waitForFrame(() => objectList.getAttribute('aria-busy')==='true' && !!rejectRefresh,
    () => 'object refresh never started');
  await sleep(180);
  check(objectTable.isConnected && objectList.scrollTop===360 && objectList.scrollLeft===96,
    'pending refresh lost list or scroll: ' + [objectTable.isConnected,objectList.scrollTop,objectList.scrollLeft]);
  rejectRefresh(Error('offline')); await sleep(90);
  check(objectTable.isConnected && find('.object-refresh-error').textContent?.includes('offline'),
    'failed object refresh must keep last snapshot and show an error');
  check(objectList.scrollTop===360 && objectList.scrollLeft===96, 'failed refresh moved the object list');
  await expectObject(objectList.getBoundingClientRect().top + 47, 'order_00012');
  tests.push('browser: slow and failed refresh keep the object list mounted');
  api.runQuery = async () => result;

  const sessions = {
    ...result, columns:['ID','USER','HOST','DB','COMMAND','TIME','STATE','INFO'].map(name=>({name,typeName:'TEXT'})),
    rows:Array.from({length:120},(_,i)=>[i+1,'demo','localhost','demo','Query',i,'running','SELECT 1']),
  };
  api.listProcesses = async () => sessions;
  find('.ti-tabs button:nth-child(5)').click(); await sleep(140);
  find('.proc-panel > .proc-bar:last-child button:last-child').click(); await sleep(60);
  const processGrid = find('.proc-grid');
  api.listProcesses = async () => { throw Error('offline'); };
  find('.proc-bar .btn.ghost').click(); await sleep(80);
  check(processGrid.isConnected && processGrid.querySelectorAll('tbody tr').length===20 &&
    find('.proc-panel .object-refresh-error') && find('.proc-grid .btn.danger').matches(':disabled'),
    'failed poll hid the session page or allowed a stale action');
  api.listProcesses = async () => sessions;
  find('.proc-bar .btn.ghost').click(); await sleep(80);
  check(processGrid.isConnected && !document.querySelector('.proc-panel .object-refresh-error') &&
    find('.proc-grid .btn.danger').matches(':enabled'), 'session refresh did not recover');
  tests.push('sessions: retain page and block stale actions until a successful refresh');

  await checkObjectBrowser(dbTab, tests);

  await checkQueryViewport(largeResult);
  // Release the prior query workspace before finding the next editor.
  flushSync(() => root.render(null));
  const sqlTab: QueryTab = {
    id:'sql-visual', kind:'query', connId:'fixture', connName:'Development', title:'SQL fixture',
    database:'demo', sql:'SELECT id, content FROM items;\nSELECT COUNT(*) FROM items;',
    running:false, result, view:'grid', activeExecutionIndex:0,
    executions:[{sql:'SELECT id, content FROM items',result},{sql:'SELECT COUNT(*) FROM items',result}],
  };
  useApp.setState({tabs:[sqlTab],activeTabId:sqlTab.id,resultCollapsed:false,resultHeight:310, autocommit:{fixture:true}});
  root.render(<div style={{width:680,height:700,display:'flex',flexDirection:'column'}}><QueryPanel/></div>);
  for(let i=0;i<60 && !document.querySelector('.sql-editor .cm-editor');i++) await sleep(20);
  const editor = document.querySelector<HTMLElement>('.sql-editor .cm-editor')!;
  const content = editor.querySelector<HTMLElement>('.cm-content')!;
  const editorView = EditorView.findFromDOM(editor);
  if (!editorView) throw Error('real SQL editor did not mount');
  const resultsPane = find('.results');
  const openHeight = resultsPane.offsetHeight;
  flushSync(() => find('.results-bar .pane-toggle').click());
  const fold = resultsPane.getAnimations()[0];
  if (!fold) throw Error('missing result pane fold');
  midpoint(fold);
  check(resultsPane.offsetHeight < openHeight && resultsPane.offsetHeight > find('.results-bar').offsetHeight + 1,
    'result pane should fold progressively');
  fold.play();
  flushSync(() => find('.results-bar .pane-toggle').click());
  await sleep(240);
  check(resultsPane.offsetHeight === openHeight && !resultsPane.hasAttribute('data-folding') &&
    EditorView.findFromDOM(editor) === editorView, 'reversal lost the editor or its result height');
  find('.results-bar .pane-toggle').click();
  await sleep(220);
  check(resultsPane.offsetHeight === find('.results-bar').offsetHeight + 1 &&
    getComputedStyle(find('.results-body')).display === 'none', 'collapsed height must follow a wrapping toolbar');
  setMotion('reduce');
  find('.results-bar .pane-toggle').click();
  await sleep(25);
  setMotion('system');
  check(resultsPane.offsetHeight === openHeight && !resultsPane.getAnimations().length, 'reduced motion must skip folding');
  tests.push('results: per-query viewport, reversible collapse, wrapping toolbar and reduced motion');
  const dimensions = [getComputedStyle(editor).fontSize, getComputedStyle(content).paddingTop,
    getComputedStyle(content.querySelector('.cm-line')!).paddingLeft];
  check(dimensions.join(' ') === '17.5px 10px 8px', 'SQL editor geometry changed: ' + dimensions.join(' '));
  // The panel must subscribe to the live tab. A snapshot prop misses reconfiguration on each keystroke.
  editorView.focus();
  editorView.dispatch({selection: EditorSelection.single(editorView.state.doc.length)});
  await sleep(120);
  const listeners = editorView.state.facet(EditorView.updateListener);
  const caret = editor.querySelector<HTMLElement>('.cm-cursor-primary')!;
  const originalLeft = caret.style.left;
  for (const char of ' select order_id from items;') {
    check(document.execCommand('insertText', false, char), 'WebKit did not accept text');
    await sleep(25);
  }
  await sleep(120);
  const expected = sqlTab.sql + ' SELECT order_id FROM items;';
  check(editorView.state.doc.toString() === expected && (useApp.getState().tabs[0] as QueryTab).sql === expected,
    'typing must preserve identifiers, uppercase completed keywords and sync the live tab');
  check(editorView.state.facet(EditorView.updateListener) === listeners,
    'typing must not replace the CodeMirror configuration');
  check(document.activeElement === content && editorView.state.selection.main.head === expected.length &&
    caret.isConnected && caret.style.left !== originalLeft, 'typing lost focus or replaced the caret');
  if (matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    const style = getComputedStyle(caret);
    check(style.transitionProperty.includes('left') && style.transitionProperty.includes('top') &&
      style.transitionDuration.split(',').every(s => parseFloat(s) === 0.055), 'SQL typing feedback changed');
    if (editorView.hasFocus) check(getComputedStyle(editor.querySelector('.cm-cursorLayer')!).animationTimingFunction === 'ease-in-out',
      'focused SQL editor should fade the caret when idle');
  }
  tests.push('SQL typing: continuous WebKit input keeps the live configuration, focus and caret');

  editorView.dispatch({selection: EditorSelection.single(3)});
  startCompletion(editorView);
  const selectedOption = '.cm-tooltip-autocomplete li[aria-selected="true"]';
  for (let i=0; i<50 && !editor.querySelector(selectedOption); i++) await sleep(20);
  const option = editor.querySelector<HTMLElement>(selectedOption);
  check(option && getComputedStyle(option).backgroundColor ===
    getComputedStyle(document.querySelector('.result-control[aria-pressed="true"]')!).backgroundColor,
    'completion highlight must match result controls');
  closeCompletion(editorView);
  const resultCell = document.querySelector<HTMLElement>('.results .g-cell')!;
  mouse('mousedown', resultCell);
  window.dispatchEvent(new MouseEvent('mouseup'));
  await sleep(30);
  editorView.focus();
  editorView.dispatch({selection: EditorSelection.single(0, 6)});
  check(editorView.state.sliceDoc(editorView.state.selection.main.from, editorView.state.selection.main.to) === 'SELECT',
    'SQL selection behavior is preserved');
  const activeTab = document.querySelector('.qtab.active')!;
  check(getComputedStyle(activeTab,'::before').content === 'none','active tab has no decorative top stripe');
  const selectedControls = document.querySelectorAll('.results .result-control[aria-pressed="true"]');
  check(selectedControls.length === 2 && [...selectedControls].every(e =>
    getComputedStyle(e).borderBottomColor === 'rgba(0, 0, 0, 0)' &&
    getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)'),
    'results use a filled selected state without an accent underline');
  const resultActions = [...document.querySelectorAll<HTMLElement>('.result-actions button')];
  check(resultActions.length === 4 && resultActions.every(e => !!e.getAttribute('aria-label')),
    'compact results expose all export actions with accessible labels');
  const matchColors = new Set<string>();
  for (const theme of ['dark', 'paper', 'light'] as const) {
    applyTheme(theme);
    await sleep(50);
    const selection = editor.querySelector('.cm-selectionBackground');
    check(selection && resultCell.classList.contains('selected') &&
      getComputedStyle(selection).backgroundColor === getComputedStyle(resultCell).backgroundColor,
      theme + ' SQL and grid selections must match');
    const match = editor.querySelector('.cm-selectionMatch');
    if (match) matchColors.add(getComputedStyle(match).backgroundColor);
    check(match &&
      getComputedStyle(match).backgroundColor !== getComputedStyle(resultCell).backgroundColor &&
      getComputedStyle(editor.querySelector('.cm-activeLine')!).backgroundColor === 'rgba(0, 0, 0, 0)',
      theme + ' repeated words must be subtler than the selection and the active line must not tint it');
    const editorBar = getComputedStyle(document.querySelector('.editor-bar')!);
    const resultsBar = getComputedStyle(document.querySelector('.results-bar')!);
    check(editorBar.borderBottom === resultsBar.borderBottom && editorBar.minHeight === resultsBar.minHeight &&
      editorBar.paddingTop === resultsBar.paddingTop, theme + ' query toolbars must align');
  }
  check(matchColors.size === 3, 'repeated words must follow all three palettes');
  tests.push('SQL themes: matching selections, completion highlight, toolbars and no tab stripe');

  const menuStyle = (node: HTMLElement) => {
    const box = getComputedStyle(node);
    const item = getComputedStyle(node.querySelector('button.ctx-item')!);
    return [box.backgroundColor, box.border, box.borderRadius, box.padding, box.boxShadow,
      item.minHeight, item.padding, item.fontSize, item.borderRadius].join('|');
  };
  content.dispatchEvent(new MouseEvent('contextmenu',{button:2,bubbles:true,cancelable:true,clientX:380,clientY:145}));
  await sleep(40);
  const sqlMenu = document.querySelector<HTMLElement>('.editor-ctx')!;
  check(!sqlMenu.querySelector<HTMLButtonElement>('button.ctx-item')!.disabled &&
    getComputedStyle(sqlMenu).animationName === 'none', 'selected SQL actions should open immediately');
  const sqlMenuStyle = menuStyle(sqlMenu);
  mouse('mousedown', document.querySelector<HTMLElement>('.editor-ctx-backdrop')!);
  await sleep(30);
  resultCell.dispatchEvent(new MouseEvent('contextmenu',{button:2,bubbles:true,cancelable:true,clientX:650,clientY:660}));
  await sleep(30);
  const menu = document.querySelector<HTMLElement>('.grid-wrap .ctx-menu')!;
  const firstItem = menu.querySelector<HTMLButtonElement>('button.ctx-item')!;
  check(menu.getBoundingClientRect().right <= innerWidth - 7 && menu.getBoundingClientRect().bottom <= innerHeight - 7,
    'result context menu fits the viewport');
  check(!!firstItem && getComputedStyle(firstItem).transitionDuration === '0s',
    'right-click actions use static native buttons');
  check(!sqlMenu.isConnected && menuStyle(menu) === sqlMenuStyle && getComputedStyle(menu).animationName === 'none',
    'SQL and grid context menus must share layout, borders, colors and immediate feedback');
  tests.push('SQL menus: consistent editor and result actions, inset from viewport edges');
  flushSync(() => root.render(null));
  const data = { ...result, rows: Array.from({ length: 120 }, (_, i) => [i, null]) };
  const settingsTab = { ...sqlTab, result: data, executions: [{ sql: sqlTab.sql, result: data }] };
  useApp.setState({tabs:[settingsTab],activeTabId:settingsTab.id, language:"zh-CN",resultCollapsed:false,resultHeight:310});
  root.render(<App/>);
  await sleep(350);
  await checkSettings(tests);
  flushSync(() => root.render(null));
  await checkDatasets(root, result, tests);
  await checkDashboardEdits(root, tests);
  await checkFiles(root, tests);
  await checkPreviewEdits(root, result, tests);
  await checkConnectionsAndMetrics(root, tests);
  await checkHistoryRestore(root, tests);
  await checkCanvas(root, tests);
  send({tests});
})().catch(error=>send({error:String(error)}));
