// Deleting a view/table/routine or refreshing a database node must reconcile
// the sidebar tree in place: never flash to empty childKeys while fetching,
// and never reset user-chosen folder/column expansion or custom drag order.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const dir = mkdtempSync(join(tmpdir(), 'sonde-tree-stability-'));
try {
  const outfile = join(dir, 'tests.cjs');
  buildSync({
    stdin: {
      contents: "export {treeRows} from './src/components/treeRows'; export {useApp} from './src/store/appStore'; export {api} from './src/lib/api'; export {connKey, dbKey, schemaKey} from './src/store/stateKeys';",
      resolveDir: resolve('.'),
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
  });
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.document = { documentElement: { setAttribute() {}, lang: '' } };
  const { useApp, api, connKey, dbKey, schemaKey, treeRows } = createRequire(import.meta.url)(outfile);
  const branch = (key, childKeys = [], expanded = true) => ({key, childKeys, expanded});
  const sample = { root: branch('root', ['b','missing','a']), a: branch('a'), b: branch('b', ['c']), c: branch('c') };
  const visible = (hidden, show = false) => treeRows(['root'], sample, hidden, show);
  assert.deepEqual(visible(['b']).map(row => row.node.key), ['root','a']);
  assert.deepEqual(visible(['b'], true).map(({node,depth,parentKey,hidden}) => [node.key,depth,parentKey,hidden]), [
    ['root',0,undefined,false], ['b',1,'root',true], ['c',2,'b',false], ['a',1,'root',false],
  ]);
  sample.b.expanded = false;
  assert.deepEqual(visible([]).map(row => row.node.key), ['root','b','a']);

  let serverObjects = [
    { name: 't_orders', kind: 'table' },
    { name: 't_users', kind: 'table' },
    { name: 'v_daily_sales', kind: 'view' },
    { name: 'v_valid_orders', kind: 'view' },
    { name: 'v_user_stats', kind: 'view' },
  ];
  let resolveFetch = null;
  let gateFetch = false;

  api.listDatabases = async () => ['demo_ads'];
  api.listTables = async () => {
    if (gateFetch) {
      await new Promise((r) => {
        resolveFetch = r;
      });
    }
    return [...serverObjects];
  };
  api.listRoutines = async () => [];
  api.listColumns = async (_c, _db, _s, table) => [
    { name: `${table}_id`, dataType: 'bigint', nullable: false, isPrimaryKey: true },
  ];
  api.getCatalog = async () => ({ tables: [], columns: {} });

  const connId = 'c1';
  const rootConnKey = connKey(connId);
  const dbNodeKey = dbKey(connId, 'demo_ads');
  const tablesFolderKey = `${dbNodeKey}/f:tables`;
  const viewsFolderKey = `${dbNodeKey}/f:views`;

  useApp.setState({
    language: 'zh-CN',
    connections: [{ id: connId, name: '应用库', kind: 'mysql', host: '127.0.0.1', port: 3306, username: 'root' }],
    meta: { [connId]: { kind: 'mysql', version: '8.0', currentDatabase: 'demo_ads', hasMultipleDatabases: true, hasSchemas: false } },
    rootKeys: [rootConnKey],
    nodes: {
      [rootConnKey]: {
        key: rootConnKey,
        kind: 'connection',
        label: '应用库',
        connId,
        childKeys: [],
        hasChildren: true,
        loaded: false,
        loading: false,
        expanded: false,
      },
    },
  });

  await useApp.getState().toggleNode(rootConnKey);
  await useApp.getState().toggleNode(dbNodeKey);

  // Initial state: tables expanded by default (2 <= 40), views collapsed by default.
  assert.equal(useApp.getState().nodes[tablesFolderKey].expanded, true);
  assert.equal(useApp.getState().nodes[viewsFolderKey].expanded, false);

  // User collapses tables, expands views, expands columns on t_orders, and reorders views.
  await useApp.getState().toggleNode(tablesFolderKey);
  await useApp.getState().toggleNode(viewsFolderKey);
  await useApp.getState().toggleNode(`${dbNodeKey}/t:t_orders`);
  useApp.getState().reorderChild(viewsFolderKey, `${dbNodeKey}/t:v_user_stats`, `${dbNodeKey}/t:v_daily_sales`);
  useApp.getState().selectNode(`${dbNodeKey}/t:v_valid_orders`);

  assert.equal(useApp.getState().nodes[tablesFolderKey].expanded, false, 'user collapsed tables');
  assert.equal(useApp.getState().nodes[viewsFolderKey].expanded, true, 'user expanded views');
  assert.equal(useApp.getState().nodes[`${dbNodeKey}/t:t_orders`].expanded, true, 'user expanded t_orders columns');

  // Drop v_valid_orders while gating the background listTables call so we can inspect mid-flight state!
  serverObjects = serverObjects.filter((o) => o.name !== 'v_valid_orders');
  gateFetch = true;
  const droppedNode = useApp.getState().nodes[`${dbNodeKey}/t:v_valid_orders`];
  const dropPromise = useApp.getState().afterObjectDrop(droppedNode);

  // Mid-flight check (before listTables resolves): zero flash, deleted view already gone, views still expanded!
  const mid = useApp.getState().nodes;
  assert.equal(mid[dbNodeKey].childKeys.length, 4, 'database folder children must never blank out during drop');
  assert.equal(mid[dbNodeKey].loading, false, 'silent post-drop reconcile does not show spinner flash');
  assert.equal(mid[viewsFolderKey].expanded, true, 'views folder stays open mid-flight');
  assert.equal(mid[tablesFolderKey].expanded, false, 'collapsed tables folder stays collapsed mid-flight');
  assert.equal(mid[viewsFolderKey].label, '视图 (2)', 'folder count updates immediately');
  assert(!mid[`${dbNodeKey}/t:v_valid_orders`], 'dropped view removed immediately');
  assert.equal(useApp.getState().selectedKey, `${dbNodeKey}/t:v_daily_sales`, 'selection advances to adjacent view');

  resolveFetch();
  gateFetch = false;
  await dropPromise;

  // Post-reconcile check: views STILL open, tables STILL collapsed, custom order & loaded columns preserved!
  const after = useApp.getState().nodes;
  assert.equal(after[viewsFolderKey].expanded, true, 'views folder remains open after reconcile');
  assert.equal(after[tablesFolderKey].expanded, false, 'collapsed tables folder does not pop back open');
  assert.deepEqual(after[viewsFolderKey].childKeys, [
    `${dbNodeKey}/t:v_user_stats`,
    `${dbNodeKey}/t:v_daily_sales`,
  ], 'custom drag order inside views folder survives drop & refresh');
  assert.equal(after[`${dbNodeKey}/t:t_orders`].loaded, true, 'loaded sibling table columns survive drop');
  assert(after[`${dbNodeKey}/t:t_orders/col:t_orders_id`], 'column child node retained in store');

  // Manual refresh check: also preserves expanded views and never clears childKeys mid-flight.
  gateFetch = true;
  const manualRefresh = useApp.getState().refreshNode(viewsFolderKey);
  assert.equal(useApp.getState().nodes[dbNodeKey].childKeys.length, 4, 'manual refresh keeps existing tree visible');
  assert.equal(useApp.getState().nodes[viewsFolderKey].expanded, true);
  resolveFetch();
  gateFetch = false;
  await manualRefresh;
  assert.equal(useApp.getState().nodes[viewsFolderKey].expanded, true, 'manual refresh preserves open views folder');

  // Deleting the remaining two views collapses the views folder only when count reaches 0.
  for (const viewName of ['v_user_stats', 'v_daily_sales']) {
    serverObjects = serverObjects.filter((o) => o.name !== viewName);
    await useApp.getState().afterObjectDrop(useApp.getState().nodes[`${dbNodeKey}/t:${viewName}`]);
  }
  const emptyViews = useApp.getState().nodes[viewsFolderKey];
  assert.equal(emptyViews.label, '视图 (0)');
  assert.equal(emptyViews.hasChildren, false);
  assert.equal(emptyViews.expanded, false, 'empty folder becomes collapsed leaf');

  // A late database list must not undo a newer list used by the SQL picker.
  let finishOldList;
  api.listDatabases = () => new Promise(resolve => { finishOldList = resolve; });
  const oldRefresh = useApp.getState().refreshNode(rootConnKey, { silent: true });
  api.listDatabases = async () => ['demo_ads', 'empty_database'];
  await useApp.getState().refreshNode(rootConnKey, { silent: true });
  finishOldList(['demo_ads']);
  await oldRefresh;
  assert(useApp.getState().nodes[rootConnKey].childKeys.includes(dbKey(connId, 'empty_database')));

  // Successful editor DDL refreshes both the connection list and already loaded tables.
  // A failed statement later in the same batch must not suppress that refresh.
  const tabId = useApp.getState().openQueryTab({
    connId, database: 'demo_ads', sql: '-- create in this batch\nCREATE DATABASE fresh; CREATE TABLE created (id INT); SELECT broken',
  });
  api.runQuery = async (_conn, _db, sql) => {
    if (sql.includes('CREATE DATABASE')) api.listDatabases = async () => ['demo_ads', 'empty_database', 'fresh'];
    else if (sql.startsWith('CREATE TABLE')) serverObjects.push({ name: 'created', kind: 'table' });
    else throw new Error('bad statement');
    return { columns: [], rows: [], rowsAffected: 0, elapsedMs: 1 };
  };
  await useApp.getState().runTab(tabId);
  await new Promise(resolve => setImmediate(resolve));
  const updated = useApp.getState().nodes;
  assert(updated[rootConnKey].childKeys.includes(dbKey(connId, 'fresh')));
  assert(updated[tablesFolderKey].childKeys.includes(`${dbNodeKey}/t:created`));
  assert.equal(updated[tablesFolderKey].expanded, false);
  assert.match(useApp.getState().tabs.find(t => t.id === tabId).error, /bad statement/);

  // Missing routine privileges must not hide tables, views or a previously opened column.
  const notices = [];
  useApp.setState({ showToast: toast => notices.push(toast.text) });
  const fresh = dbKey(connId, 'fresh');
  const view = fresh + '/t:monthly';
  const column = view + '/col:monthly_id';
  const routines = fresh + '/f:procedures';
  const views = fresh + '/f:views';
  api.listTables = async () => [{ name: 'monthly', kind: 'view' }, { name: 'orders', kind: 'table' }];
  api.listRoutines = async () => { throw Error('routine access denied'); };
  await useApp.getState().toggleNode(fresh);
  assert.match(notices.at(-1), /routine access denied/);
  assert.deepEqual(useApp.getState().nodes[views].childKeys, [view]);
  assert.equal(useApp.getState().nodes[routines].label, '存储过程 (—)');
  useApp.getState().setLanguage('en');
  assert.match(useApp.getState().nodes[routines].label, /—/);
  await useApp.getState().toggleNode(view);
  useApp.getState().selectNode(column);
  assert(useApp.getState().nodes[column]);

  api.listTables = async () => { throw Error('view access denied'); };
  api.listRoutines = async () => [{ name: 'report', kind: 'procedure' }];
  await useApp.getState().refreshNode(fresh);
  assert.match(notices.at(-1), /view access denied/);
  assert.equal(useApp.getState().nodes[view].expanded, true);
  assert(useApp.getState().nodes[column]);
  assert.equal(useApp.getState().selectedKey, column);
  assert.deepEqual(useApp.getState().nodes[routines].childKeys, [fresh + '/r:procedure:report']);
  api.listRoutines = async () => { throw Error('both unavailable'); };
  await useApp.getState().refreshNode(fresh);
  assert.match(notices.at(-1), /both unavailable/);
  assert(useApp.getState().nodes[column]);
  assert.equal(useApp.getState().nodes[fresh].loading, false);
  api.listTables = async () => [];
  await useApp.getState().refreshNode(views);
  assert.equal(useApp.getState().nodes[views].childKeys.length, 0);
  assert.equal(useApp.getState().nodes[column], undefined);
  assert.equal(useApp.getState().selectedKey, undefined);
  assert(useApp.getState().nodes[fresh + '/r:procedure:report']);

  // The same partial failure and recovery must work one level down in a schema.
  const schema = schemaKey(connId, 'empty_database', 'sales');
  useApp.setState({ meta: { [connId]: { kind: 'postgres', hasSchemas: true } } });
  api.listSchemas = async () => ['sales'];
  api.listTables = async (_, db, namespace) => {
    assert.equal(namespace, 'sales');
    assert.equal(db, 'empty_database');
    return [{ name: 'live', kind: 'view' }];
  };
  await useApp.getState().toggleNode(dbKey(connId, 'empty_database'));
  await useApp.getState().toggleNode(schema);
  assert.equal(useApp.getState().nodes[schema + '/t:live'].kind, 'view');
  assert.equal(useApp.getState().nodes[schema + '/f:functions'].loaded, false);
  api.listRoutines = async () => [];
  await useApp.getState().refreshNode(schema);
  assert.equal(useApp.getState().nodes[schema + '/f:functions'].loaded, true);
  assert.match(useApp.getState().nodes[schema + '/f:functions'].label, /\(0\)/);
  console.log('tree stability: in-place drop, partial catalogue failures and recovery passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
