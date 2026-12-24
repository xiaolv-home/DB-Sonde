import React from 'react';
import { flushSync } from 'react-dom';
import type { Root } from 'react-dom/client';
import { api } from '../../src/lib/api';
import { useApp, type DashboardTab } from '../../src/store/appStore';
import { useDatasets } from '../../src/features/datasets/datasetsStore';
import DashboardWorkspace from '../../src/features/dashboard/DashboardWorkspace';
import { createDashboard, type DashboardDocument } from '../../src/features/dashboard/domain';
import { dashboardRepository } from '../../src/features/dashboard/repository';
import { deferred, frame, get, until } from './workspace-webkit-helpers';

function Workspace() {
  const tab = useApp(s => s.tabs[0]) as DashboardTab;
  return <DashboardWorkspace tab={tab} />;
}

export async function checkDashboardEdits(root: Root, tests: string[]) {
  const app = useApp.getState();
  const datasets = useDatasets.getState();
  const original = { ...api };
  const tab: DashboardTab = { id: 'qa-board', kind: 'dashboard', title: 'QA', connId: '', connName: '' };
  const other = createDashboard('old title');
  const opening = deferred<DashboardDocument[]>();
  const saving = deferred<DashboardDocument>();
  let snapshot: DashboardDocument | undefined;
  const current = () => useApp.getState().tabs[0] as DashboardTab;
  const title = () => get<HTMLInputElement>('.st-doc-title');
  const save = () => get<HTMLButtonElement>('.st-topbar .primary');
  const item = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.st-menu-item'))
    .find(button => button.textContent?.includes(text));
  async function rename(text: string) {
    const input = title();
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
    input.blur();
    await until(() => current().title === text, 'dashboard name not committed');
  }
  try {
    Object.assign(api, {
      listDashboards: () => opening.promise,
      saveDashboard: (doc: DashboardDocument) => {
        if (doc.id === other.id) return Promise.resolve(doc);
        snapshot = doc;
        return saving.promise;
      },
      dashboardStoragePath: async () => '',
      deleteDashboard: async () => {},
    });
    useDatasets.setState({ datasets: [], loaded: true });
    useApp.setState({ tabs: [tab], activeTabId: tab.id, dirtyTabs: {} });
    flushSync(() => root.render(<Workspace />));
    await dashboardRepository.save({ ...other, title: 'updated title' });
    opening.resolve([other]);
    await until(() => title(), 'dashboard editor not mounted');
    if (!get('.st-save-state.dirty') || current().documentId) throw Error('blank board claims to be saved');
    await rename('first title');
    save().click();
    await until(() => snapshot, 'dashboard save not sent');
    await rename('second title');
    saving.resolve(snapshot!);
    await until(() => !save().disabled && current().documentId === snapshot!.id, 'saved id missing on edited dashboard');
    if (title().value !== 'second title' || !useApp.getState().dirtyTabs[tab.id] || snapshot!.title !== 'first title')
      throw Error('late board save cleared a newer edit');
    tests.push('dashboards: blank board and pending save preserve the correct identity and unsaved title');

    get('.st-pages').click();
    await until(() => item('updated title'), 'older list replaced renamed dashboard');
    await dashboardRepository.delete(other.id);
    await until(() => !item('updated title'), 'deleted dashboard still listed');
    if (!item('复制一份当前看板') || title().value !== 'second title') throw Error('catalogue update disturbed draft');
    item('复制一份当前看板')!.click();
    await until(() => !current().documentId && title().value.includes('副本'), 'copy still bound to original');
    tests.push('dashboards: overlapping list, rename and delete keep open drafts isolated, copy gets a new identity');
  } finally {
    flushSync(() => root.render(null));
    Object.assign(api, original);
    useApp.setState(app);
    useDatasets.setState(datasets);
  }
}
