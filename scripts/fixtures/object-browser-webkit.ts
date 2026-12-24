import { api } from '../../src/lib/api';
import { useApp, type DatabaseTab } from '../../src/store/appStore';

const paint = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const active = (selector: string) =>
  document.querySelector<HTMLElement>('.workspace-pane:not([style*="none"]) ' + selector);
function get(selector: string) {
  const el = active(selector);
  if (!el) throw Error('missing in active pane ' + selector);
  return el;
}
async function visible(test: () => boolean, message: string) {
  for (let i = 0; i < 40; ++i) {
    await paint();
    if (test()) return;
  }
  throw Error(message);
}

// Hit-test a real row. A count, a header and a scrollbar can all exist with a blank body.
function firstName() {
  const box = active('.object-grid-wrap')?.getBoundingClientRect();
  return box && document.elementFromPoint(box.left + 48, box.top + 47)
    ?.closest('tr')?.querySelector('.object-name')?.textContent?.trim();
}
const expectFirst = (name: string) => visible(() => firstName() === name, 'missing visible row ' + name);
const category = (index: number) => get('.database-browser .ti-tabs button:nth-child(' + index + ')').click();
function search(text: string) {
  const input = get('.ti-filter input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export async function checkObjectBrowser(base: DatabaseTab, tests: string[]) {
  // Arrive from process management, after the 12,000-row refresh test.
  category(1);
  await expectFirst('order_00000');

  const tabs = ['north', 'south', 'east', 'west'].map(database => ({ ...base, id: database, database, title: database }));
  const activate = (id: string) => document.getElementById('open-tab-' + id)!.click();
  let updated = false;
  let finish!: () => void;
  const slow = new Promise<void>(resolve => { finish = resolve; });
  let failTables = false;
  let failRoutines = false;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  api.listTables = async (_, db) => {
    if (failTables) throw Error('tables offline');
    if (updated && db === 'north') await slow;
    return [
      ...Array.from({ length: 289 }, (_, i) => ({
        name: db + '_t' + i, kind: 'table' as const, estimatedRows: i ? i : null, comment: i === 287 ? 'unique note' : updated && i === 8 ? 'fresh note' : '',
      })),
      ...Array.from({ length: 15 }, (_, i) => ({ name: db + '_v' + i, kind: 'view' as const })),
    ];
  };
  api.listRoutines = async (_, db) => {
    if (db === 'north') await pending;
    if (failRoutines) throw Error('routines offline');
    return [
      { name: db + '_p1', kind: 'procedure' as const },
      { name: db + '_p2', kind: 'procedure' as const },
      ...(db === 'north' ? [] : [{ name: db + '_fn', kind: 'function' as const }]),
    ];
  };
  api.getRoutineDetails = async (_, _db, _schema, name, kind) => ({ name, kind, parameters: [] });
  useApp.setState({ tabs, activeTabId: 'north' });
  await expectFirst('north_t0');
  category(2);
  await expectFirst('north_v0');
  await visible(() => active('.browser-objects')?.querySelectorAll('tr.openable').length === 15, 'incomplete views');
  release();
  category(3);
  await expectFirst('north_p1');
  category(4);
  await visible(() => !!active('.object-state:not(.error)') && !active('.spin'), 'missing empty category');
  category(5);
  await visible(() => !!active('.proc-grid tbody tr'), 'missing session rows');
  category(1);
  await expectFirst('north_t0');
  tests.push('browser: tables, 15 views, procedures, empty functions and sessions switch with live rows');

  get('.object-grid-wrap').scrollTop = 3600;
  await expectFirst('north_t120');
  for (const id of ['south', 'east', 'west']) {
    failTables = id === 'east';
    activate(id);
    if (failTables) {
      await visible(() => !!active('.object-state.error')?.textContent?.includes('tables offline'), 'missing initial error');
      category(4);
      await expectFirst('east_fn');
      category(1);
      await visible(() => !!active('.object-state.error'), 'lost initial error');
      failTables = false;
      get('.database-browser .ti-header button:last-child').click();
    }
    await expectFirst(id + '_t0');
  }
  activate('north');
  await expectFirst('north_t120');
  search('UNIQUE NOTE');
  await expectFirst('north_t287');
  const scroller = get('.object-grid-wrap');
  scroller.scrollLeft = 92;
  await paint();
  if (scroller.scrollLeft !== 92) throw Error('expected horizontally scrollable object list');
  search('no matching object');
  await visible(() => !!active('.object-state'), 'missing empty result');
  search('');
  await expectFirst('north_t0');
  if (scroller.scrollLeft !== 92) throw Error('empty search reset the object list to the first column');
  get('.browser-objects th:nth-child(4)').click();
  await expectFirst('north_t1');
  get('.browser-objects th:nth-child(4)').click();
  await expectFirst('north_t288');
  if (scroller.scrollLeft !== 92) throw Error('object sort moved columns');
  search('fresh note');
  await visible(() => !!active('.object-state'), 'expected no matches before refresh');
  updated = true;
  get('.database-browser .ti-header button:last-child').click();
  await visible(() => scroller.getAttribute('aria-busy') === 'true', 'refresh not pending');
  activate('south');
  await expectFirst('south_t0');
  finish();
  await visible(() => scroller.getAttribute('aria-busy') === 'false', 'background refresh did not complete');
  activate('north');
  await expectFirst('north_t8');
  if (scroller.scrollLeft !== 92) throw Error('hidden search recovery moved columns ' + scroller.scrollLeft);
  search('');
  await expectFirst('north_t288');
  tests.push('browser: restore scrolled rows after eviction, clear searches, sort both ways with missing counts');

  activate('south');
  await expectFirst('south_t0');
  for (const [index, name, kind] of [[1, 'south_t0', 'table'], [2, 'south_v0', 'view'],
    [3, 'south_p1', 'procedure'], [4, 'south_fn', 'function']] as const) {
    category(index);
    await expectFirst(name);
    get('tr.openable').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await visible(() => {
      const state = useApp.getState();
      const tab = state.tabs.find(item => item.id === state.activeTabId);
      if (tab?.kind === 'table') return tab.database === 'south' && tab.objectKind === kind && tab.table === name
        && !!active('.data-grid-area .g-cell');
      return tab?.kind === 'routine' && tab.database === 'south' && tab.routineKind === kind && tab.routineName === name
        && !!active('.routine-parameters');
    }, 'failed to open ' + name);
    activate('south');
    await expectFirst(name);
  }
  tests.push('browser: double-click opens the correct table, view, procedure and function and returns');

  const refresh = () => get('.database-browser .ti-header button:last-child').click();
  failRoutines = true;
  refresh();
  await visible(() => !!active('.object-refresh-error')?.textContent?.includes('routines offline'), 'routine error hidden');
  await expectFirst('south_fn');
  category(2);
  await expectFirst('south_v0');
  if (active('.object-refresh-error')) throw Error('routine error leaked into views');
  failRoutines = false;
  failTables = true;
  refresh();
  await visible(() => !!active('.object-refresh-error')?.textContent?.includes('tables offline'), 'relation error hidden');
  await expectFirst('south_v0');
  failTables = false;
  refresh();
  await visible(() => !active('.object-refresh-error') && !!active('.object-grid-wrap[aria-busy=false]'), 'retry failed');
  await expectFirst('south_v0');
  tests.push('browser: delayed routines do not block relations, independent failures retain rows and recover');
}
