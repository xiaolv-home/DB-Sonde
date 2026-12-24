import type { QueryTab } from '../../src/store/appTypes';
import { translate } from '../../src/i18n';
import { api } from '../../src/lib/api';
import { useApp } from '../../src/store/appStore';
import type { QueryResult } from '../../src/types';

const grid = () => [...document.querySelectorAll<HTMLElement>('.grid')].find(el => el.clientHeight > 0)!;
const paint = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function until(ready: () => boolean, reason: string) {
  const deadline = performance.now() + 1800;
  do {
    await paint();
    if (ready()) return;
  } while (performance.now() < deadline);
  throw Error(reason);
}

async function sort(name: string, action: Parameters<typeof translate>[1]) {
  const header = [...grid().querySelectorAll<HTMLElement>('.gh-name')].find(el => el.textContent === name);
  if (!header) throw Error('missing header ' + name);
  const rect = header.getBoundingClientRect();
  header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2,
    clientX: rect.left + 5, clientY: rect.top + 5 }));
  const label = translate(useApp.getState().language, action);
  const menuItem = () => [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu.wide .ctx-item')]
    .find(el => el.textContent?.trim() === label);
  await until(() => !!menuItem(), 'missing menu item ' + action);
  menuItem()!.click();
}

// Run after resizing the first column. Only synthetic data is used.
export async function checkTableViewport(result: QueryResult, firstWidth: number) {
  const originalQuery = api.runQuery;
  const area = grid().closest('.data-grid-area')!;
  const start = grid();
  const column = result.columns[4].name;
  const second = result.columns[5].name;
  const left = 530;
  const verify = (label: string) => {
    const current = grid();
    const header = current.querySelector<HTMLElement>('.gh-cell')!;
    if (current.scrollLeft !== left || current.scrollTop !== 0 || header.offsetWidth !== firstWidth)
      throw Error(label + ' lost viewport ' + [current.scrollLeft, current.scrollTop, header.offsetWidth]);
    const box = current.getBoundingClientRect();
    const visible = document.elementFromPoint(box.left + 92, box.top + 18)?.closest('.gh-cell')?.querySelector('.gh-name');
    if (visible?.textContent !== result.columns[3].name) throw Error(label + ' wrong visible column ' + visible?.textContent);
  };
  let last = start;
  async function replaced(label: string) {
    await until(() => !last.isConnected && !!grid(), label + ' did not reload');
    verify(label);
    last = grid();
  }
  let sql = '';
  let deliver!: (result: QueryResult) => void;
  try {
    start.scrollLeft = 410;
    await paint();
    api.runQuery = (_conn, _db, query) => new Promise(resolve => { sql = query; deliver = resolve; });
    await sort(column, 'data.orderDesc');
    await until(() => !!sql, 'no server query after descending sort');
    if (!sql.includes(column + '` DESC')) throw Error('wrong sort direction');
    start.scrollLeft = left;
    await paint();
    deliver({ ...result, rows: [...result.rows].reverse() });
    await replaced('descending');
    if (last.querySelector('.g-cell')?.textContent !== String(result.rows.at(-1)![0]))
      throw Error('descending retained stale rows');
    api.runQuery = async () => result;
    await sort(column, 'data.orderAsc');
    await replaced('ascending');
    await sort(second, 'data.addOrderDesc');
    await replaced('additional sort');
    if (last.querySelectorAll('.gh-sort').length !== 2) throw Error('missing secondary sort');
    await sort(second, 'data.removeColumnSort');
    await replaced('remove sort');
    await sort(column, 'data.clearAllSort');
    await replaced('clear sort');
    const panel = area.closest('.data-panel')!;
    const filter = panel.querySelector<HTMLInputElement>('.data-where input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'id = 0');
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await paint();
    api.runQuery = async () => ({ ...result, rows: [] });
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await replaced('empty filter');
    api.runQuery = async () => result;
    panel.querySelector<HTMLButtonElement>('.data-where button')!.click();
    await replaced('clear filter');
    const size = panel.querySelector<HTMLSelectElement>('.data-pagination select')!;
    size.value = '500';
    size.dispatchEvent(new Event('change', { bubbles: true }));
    await replaced('page size');
  } finally {
    api.runQuery = originalQuery;
  }
}

// Exercise the normal SQL result panel, including unmounts between executions.
export async function checkQueryViewport(result: QueryResult) {
  const sql = 'SELECT * FROM items';
  const first = { ...result, additionalResults: [result] };
  const tab: QueryTab = {
    id: 'viewport', kind: 'query', title: 'Viewport', connId: 'fixture', connName: 'Demo',
    database: 'demo', sql, running: false, view: 'grid', result: first,
    executions: [{ sql, result: first }, { sql: 'SELECT * FROM other', result }], activeExecutionIndex: 0,
  };
  useApp.setState({ tabs: [tab], activeTabId: tab.id, resultHeight: 310, resultCollapsed: false });
  await until(() => !!grid()?.closest('.results'), 'missing query grid');
  const area = grid().closest('.results')!;
  const switchTo = async (tabClass: string, index: number, expected: number) => {
    const previous = grid();
    area.querySelectorAll<HTMLButtonElement>(tabClass + ' button')[index].click();
    await until(() => !previous.isConnected && !!grid(), 'query result did not switch');
    if (grid().scrollLeft !== expected) throw Error(tabClass + ' restored ' + grid().scrollLeft + ', expected ' + expected);
  };
  grid().scrollLeft = 472;
  await paint();
  await sort(result.columns[4].name, 'data.orderDesc');
  await until(() => !!grid().querySelector('.gh-sort'), 'missing local sort');
  if (grid().scrollLeft !== 472) throw Error('local sort moved columns');
  await switchTo('.result-set-tabs', 1, 0);
  grid().scrollLeft = 245;
  await switchTo('.result-set-tabs', 0, 472);
  await switchTo('.execution-tabs', 1, 0);
  await switchTo('.execution-tabs', 0, 472);
  await switchTo('.result-set-tabs', 1, 245);
  await switchTo('.result-set-tabs', 0, 472);

  const rerun = async (data: QueryResult) => {
    const previous = grid();
    useApp.setState({ tabs: [{ ...tab, running: true, result: undefined, executions: [{ sql }] }] });
    await until(() => !previous.isConnected, 'old query result was not released');
    useApp.setState({ tabs: [{ ...tab, result: data, executions: [{ sql, result: data }] }] });
    await until(() => !!grid(), 'new query result missing');
  };
  await rerun({ ...result, columns: result.columns.map(c => ({...c})) });
  if (grid().scrollLeft !== 472) throw Error('same SQL rerun lost horizontal scroll');
  await rerun({ ...result, columns: [...result.columns].reverse() });
  if (grid().scrollLeft !== 0) throw Error('schema change restored another layout');
}

// Keep requests outstanding across real user events, then settle them in a different order.
export async function checkTableRaces(result: QueryResult) {
  const original = api.runQuery;
  const requests: { sql: string; resolve: (data: QueryResult) => void; reject: (err: Error) => void }[] = [];
  const panel = grid().closest('.data-panel')!;
  const area = panel.querySelector('.data-grid-area')!;
  const input = panel.querySelector<HTMLInputElement>('.data-where input')!;
  const col = result.columns[4].name;
  const tab = (id: number) => document.getElementById('open-tab-orders_' + id)!.click();
  const busy = () => area.getAttribute('aria-busy') === 'true';
  const problems: string[] = [];
  function check(ok: boolean, reason: string) {
    if (!ok) problems.push(reason);
  }
  const request = async (issue: () => void | Promise<void>) => {
    const index = requests.length;
    await issue();
    await until(() => !!requests[index] && busy(), 'missing request ' + index);
    return requests[index];
  };
  const filter = (clause: string) => request(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, clause);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await paint();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  function visible(label: string, left: number, top: number, marker: number) {
    const el = grid();
    if (!el || !area.contains(el)) throw Error(label + ' no visible grid');
    const box = el.getBoundingClientRect();
    const cell = document.elementFromPoint(box.left + 96, box.top + 52)?.closest('.g-cell');
    const expected = marker + Math.floor(top / 29) + Math.floor((left + 96 - 46) / 168);
    check(el.scrollLeft === left && el.scrollTop === top && cell?.textContent === String(expected),
      label + ' got ' + [el.scrollLeft, el.scrollTop, cell?.textContent ?? 'blank'] + ' expected ' + [left, top, expected]);
  }
  const data = (marker: number, count = result.rows.length) => ({
    ...result, rows: Array.from({ length: count }, (_, r) => result.columns.map((_, c) => marker + r + c)),
  });
  const deferred: typeof api.runQuery = (_conn, _db, sql) =>
    new Promise((resolve, reject) => requests.push({ sql, resolve, reject }));
  try {
    api.runQuery = deferred;
    const old = grid();
    const asc = await request(() => sort(col, 'data.orderAsc'));
    const desc = await request(() => sort(col, 'data.orderDesc'));
    const first = await filter('id > 3');
    const latest = await filter('id > 7');
    check(latest.sql.includes('id > 7') && latest.sql.includes(col + '` DESC'), 'lost final sort or filter');
    tab(2);
    await paint();
    desc.resolve(data(200));
    first.reject(Error('old filter'));
    await paint();
    await paint();
    tab(8);
    await paint();
    visible('pending return', 450, 1450, 0);
    check(busy() && !area.querySelector('[role=alert]') && old === grid(), 'late response replaced pending data');
    // Hide before WebKit dispatches the scroll event.
    old.scrollLeft = 615;
    tab(2);
    await until(() => !old.clientWidth, 'tab did not hide');
    latest.resolve({ ...data(700), truncated: true });
    await until(() => !old.isConnected && !busy(), 'missing background result');
    asc.resolve(data(100));
    await paint();
    tab(8);
    await paint();
    visible('background first frame', 615, 0, 700);
    await paint();
    visible('background settled', 615, 0, 700);
    check(requests.length === 4 && !busy() && !area.querySelector('[role=alert]'), 'unexpected request or stale error');

    const more = await request(() => { grid().scrollTop = grid().scrollHeight; });
    check(more.sql.includes('OFFSET 110'), 'wrong page offset');
    const failure = await request(() => sort(result.columns[3].name, 'data.orderAsc'));
    check(!area.querySelector('.grid-loadmore'), 'two loading indicators');
    more.resolve(data(900));
    failure.reject(Error('latest sort failed'));
    await until(() => !!area.querySelector('[role=alert]') && !busy(), 'lost final error');
    check(grid().querySelector('.sorted .gh-name')?.textContent === col, 'old rows labelled as failed sort');
    check(!panel.querySelector('.data-transfer button:last-child:enabled'), 'can export failed criteria');
    check(panel.querySelector('.data-rowcount')?.textContent?.includes('110') === true, 'stale page appended');
    const retry = await request(() => area.querySelector<HTMLButtonElement>('[role=alert] button')!.click());
    check(retry.sql === failure.sql, 'retry changed criteria');
    grid().scrollLeft = 380;
    retry.resolve(data(1200));
    await until(() => !busy(), 'retry stuck');
    visible('retry', 380, 0, 1200);
    check(!area.querySelector('[role=alert]') && !!panel.querySelector('.data-transfer button:last-child:enabled'),
      'retry did not recover');
    const inspector = panel.closest('.table-inspector')!;
    const refresh = () => inspector.querySelector<HTMLButtonElement>('.ti-bar .icon-btn')!.click();
    const section = (n: number) => inspector.querySelectorAll<HTMLButtonElement>('.ti-bar-tabs button')[n].click();
    grid().scrollTop = 580;
    const filtering = await filter('id > 120');
    const reissue = await request(refresh);
    check(reissue.sql === filtering.sql, 'manual refresh lost the pending filter');
    grid().scrollLeft = 551;
    section(3);
    await until(() => !grid(), 'properties did not hide the data panel');
    reissue.resolve(data(1400));
    await until(() => !busy(), 'hidden metadata request stuck');
    filtering.reject(Error('old pending filter'));
    section(0);
    await paint();
    visible('filter refreshed in properties', 551, 0, 1400);

    // Resolve two independent table loads after evicting both grids from the warm set.
    const here = await filter('id > 200');
    tab(2);
    await paint();
    const other = grid().closest('.data-grid-area')!;
    // The second tab still has its original schema, before tab 8's column reversal.
    const otherColumns = [...result.columns].reverse();
    const next = requests.length;
    await sort(col, 'data.orderAsc');
    await until(() => !!requests[next], 'missing second table sort');
    grid().scrollLeft = 185;
    api.runQuery = async () => data(3000);
    for (const id of [3, 4, 5]) {
      tab(id);
      await until(() => !!grid()?.querySelector('.g-cell') && !other.contains(grid()), 'missing extra tab');
    }
    requests[next].resolve({ ...data(1600), columns: otherColumns });
    here.resolve({ ...data(2000, 500), truncated: true });
    await until(() => !busy() && other.getAttribute('aria-busy') === 'false', 'background requests blocked');
    check(!area.querySelector('.g-cell') && !other.querySelector('.g-cell'), 'hidden cells mounted');
    tab(2);
    await paint();
    check(other.contains(grid()) && grid().scrollLeft === 185 && grid().querySelector('.g-cell')?.textContent === '1600',
      'second tab lost its independent reply or position ' + [grid().scrollLeft, grid().querySelector('.g-cell')?.textContent]);
    tab(8);
    await paint();
    visible('evicted tab first frame', 551, 0, 2000);

    // A bounded refresh must not truncate the viewport if the user keeps scrolling.
    api.runQuery = deferred;
    for (const start of [500, 1000]) {
      const more = await request(() => { grid().scrollTop = grid().scrollHeight; });
      more.resolve({ ...data(2000 + start, 500), truncated: true });
      await until(() => !busy(), 'page load stuck');
    }
    grid().scrollTop = 0;
    await paint();
    const slow = await request(refresh);
    check(slow.sql.includes('LIMIT 1001'), 'ordinary refresh reloaded invisible tail');
    const deep = 1220 * 29;
    grid().scrollTop = deep;
    await paint();
    const before = requests.length;
    slow.resolve(data(4000, 1001));
    await until(() => !busy() || requests.length > before, 'scroll during refresh stalled');
    visible('deep scroll while refreshing', 551, deep, 2000);
    if (requests[before]) {
      check(requests[before].sql.includes('LIMIT 501 OFFSET 1000'), 'refresh re-read the leading pages');
      requests[before].resolve(data(5000, 500));
      await until(() => !busy(), 'deep scroll catch-up stalled');
      visible('deep scroll after refresh', 551, deep, 4000);
    } else {
      problems.push('refresh discarded the visible page');
    }
    if (problems.length) throw Error(problems.join(' / '));
  } finally {
    api.runQuery = original;
  }
}
