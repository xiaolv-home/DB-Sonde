import React, { useEffect } from 'react';
import type { Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { api } from '../../src/lib/api';
import { useApp } from '../../src/store/appStore';
import { useDatasets } from '../../src/features/datasets/datasetsStore';
import { createDataset, type Dataset } from '../../src/features/datasets/domain';
import { useDatasetPreview, useTableColumns } from '../../src/features/datasets/datasetHooks';
import DatasetStudio from '../../src/features/datasets/studio/DatasetStudio';
import type { QueryResult } from '../../src/types';
import { deferred, frame, get, until } from './workspace-webkit-helpers';

function Source({ draft }: { draft: Dataset }) {
  const { columns, load } = useTableColumns(draft.connectionId, draft.database);
  const { preview, runPreview } = useDatasetPreview(draft, 'mysql', draft.database!, false);
  useEffect(() => {
    void load('orders');
    void load('orders');
    runPreview();
  }, [load, runPreview]);
  return <output id="dataset-qa">{columns.orders?.join(',')}/{String(preview.result?.rows[0][0] ?? '')}</output>;
}

export async function checkDatasets(root: Root, result: QueryResult, tests: string[]) {
  const original = { ...api };
  const app = useApp.getState();
  const store = useDatasets.getState();
  const draft: Dataset = { ...createDataset('Sales', 'qa', 'a'),
    source: { kind: 'sql', sql: 'SELECT id FROM orders' }, fields: [{ name: 'id', role: 'measure' }] };
  try {
    const requests = () => ({ columns: deferred<{name: string}[]>(), preview: deferred<QueryResult>(), reads: 0, previews: 0 });
    const sources = { a: requests(), b: requests() };
    Object.assign(api, {
      listColumns: (_id: string, db: 'a' | 'b') => {
        sources[db].reads++;
        return sources[db].columns.promise;
      },
      runReadOnlyQuery: (_id: string, db: 'a' | 'b') => {
        sources[db].previews++;
        return sources[db].preview.promise;
      },
    });
    root.render(<Source draft={draft} />);
    await until(() => sources.a.reads && sources.a.previews, 'first database not queried');
    root.render(<Source draft={{ ...draft, database: 'b' }} />);
    await until(() => sources.b.reads && sources.b.previews, 'second database not queried');
    sources.b.columns.resolve([{ name: 'new_id' }]);
    sources.b.preview.resolve({ ...result, rows: [[22]] });
    await until(() => get('#dataset-qa').textContent === 'new_id/22', 'new columns or preview missing');
    sources.a.columns.resolve([{ name: 'old_id' }]);
    sources.a.preview.resolve({ ...result, rows: [[11]] });
    await frame();
    await frame();
    if (get('#dataset-qa').textContent !== 'new_id/22' || sources.a.reads !== 1 || sources.b.reads !== 1)
      throw Error('late dataset response or duplicate column request');
    tests.push('datasets: same table name across databases, deduplicated columns and out-of-order preview');

    const pending = deferred<Dataset>();
    const writes: Dataset[] = [];
    Object.assign(api, {
      listDatabases: async () => ['a', 'b'], listTables: async () => [],
      saveDataset: (value: Dataset) => { writes.push(value); return pending.promise; },
    });
    useDatasets.setState({ datasets: [draft], loaded: true });
    useApp.setState({ connections: [{ id: 'qa', kind: 'mysql', name: 'QA' } as any] });
    root.render(<DatasetStudio startId={draft.id} usage={{}} onClose={() => {}} />);
    await until(() => get('.dst-name'), 'dataset editor not mounted');
    const rename = (name: string) => {
      const input = get<HTMLInputElement>('.dst-name');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    rename('saved name');
    await frame();
    get('.dst-top .btn.primary').click();
    await until(() => writes.length, 'save was not sent');
    rename('newer edit');
    await frame();
    pending.resolve(writes[0]);
    await until(() => !get<HTMLButtonElement>('.dst-top .btn.primary').disabled, 'save never finished');
    if (writes.length !== 1 || writes[0].name !== 'saved name' || get<HTMLInputElement>('.dst-name').value !== 'newer edit'
        || !get('.dst-status.warn')) throw Error('late dataset save overwrote a newer edit');
    tests.push('datasets: edits made during save stay visible and unsaved');
    const lookup = deferred<QueryResult>();
    let attempts = 0;
    Object.assign(api, {
      runReadOnlyQuery: async (_conn: string, db: string, _sql: string, limit: number) => {
        if (db !== 'b' || limit !== 1) return result;
        if (++attempts === 1) throw Error('offline');
        return lookup.promise;
      },
      saveDataset: async (value: Dataset) => { writes.push(value); return value; },
    });
    const database = get<HTMLSelectElement>('.dst-crumbs select:last-child');
    database.value = 'b';
    database.dispatchEvent(new Event('change', { bubbles: true }));
    await frame();
    const save = get<HTMLButtonElement>('.dst-top .btn.primary');
    save.click();
    await until(() => !save.disabled && get('.dst-status')?.textContent?.includes('字段识别失败'), 'failed probe did not stop save');
    save.click();
    await until(() => attempts === 2, 'failed probe not retried');
    if (writes.length !== 1) throw Error('saved without matching fields');
    lookup.resolve({ ...result, columns: [{ name: 'b_only', typeName: 'INT' }], rows: [[7]] });
    await until(() => writes.length === 2 && !save.disabled, 'save did not resume after probe');
    if (writes[1].database !== 'b' || writes[1].fields[0]?.name !== 'b_only' || writes[1].name !== 'newer edit')
      throw Error('wrong dataset snapshot saved');
    tests.push('datasets: immediate save after database change waits for fields and supports retry');
  } finally {
    flushSync(() => root.render(null));
    Object.assign(api, original);
    useApp.setState(app);
    useDatasets.setState(store);
  }
}
