import React from 'react';
import { flushSync } from 'react-dom';
import type { Root } from 'react-dom/client';
import FilesPanel from '../../src/components/SidebarFiles';
import { api } from '../../src/lib/api';
import { useApp } from '../../src/store/appStore';
import { frame, get, until } from './workspace-webkit-helpers';

export async function checkFiles(root: Root, tests: string[]) {
  const app = useApp.getState();
  const original = { ...api };
  const removed: string[] = [];
  const renamed: string[] = [];
  const names = ['report.sql', 'report.html', 'report.py'];
  const file = (name: string) => ({ name, path: '/qa/' + name });
  const triggers = () => document.querySelectorAll<HTMLElement>('.files-panel .sq-del');
  const dialog = () => get('.confirm-modal');
  try {
    useApp.setState({
      tabs: [], savedQueries: [{ id: 'query', name: names[0], sql: 'SELECT 1', updatedAt: 1 }],
      deleteSavedQuery: id => { removed.push(id); },
    });
    Object.assign(api, {
      pyListFiles: async () => [file(names[2])], pyWorkspaceDir: async () => '/qa',
      workspaceListFiles: async () => [file(names[1])],
      pyRenameFile: async (_path: string, name: string) => { renamed.push(name); return file(name + '.py'); },
      pyDeleteFile: async (path: string) => { removed.push(path); },
    });
    root.render(<FilesPanel onOpenHistory={() => {}} />);
    await until(() => triggers().length === 3, 'missing file buttons');
    get('.files-panel .sq-act').click();
    await until(() => get('.sq-rename'), 'rename unavailable');
    const input = get<HTMLInputElement>('.sq-rename');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'draft');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
    input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await frame();
    if (input.value !== 'draft') throw Error('double click discarded the draft filename');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await frame();
    if (renamed.length || get('.sq-rename')) throw Error('Escape did not cancel rename');
    tests.push('files: selecting filename text preserves the draft, Escape cancels rename');
    for (const [index, name] of names.entries()) {
      triggers()[index].click();
      await until(() => dialog()?.textContent?.includes(name), 'missing file confirmation: ' + name);
      if (document.activeElement !== get('.confirm-modal .modal-foot button')) throw Error('Cancel must have focus');
      get('.confirm-modal .modal-foot button').click();
      await until(() => !dialog(), 'cancel failed');
    }
    if (removed.length) throw Error('cancelling file deletion removed a file');
    triggers()[1].click();
    await until(dialog, 'missing confirmation on retry');
    get('.confirm-modal .danger').click();
    await frame();
    if (removed.join() !== '/qa/report.html') throw Error('file deletion targeted the wrong path');
    tests.push('files: SQL, HTML and Python deletion defaults to cancel, confirm only removes the chosen file');
  } finally {
    flushSync(() => root.render(null));
    Object.assign(api, original);
    useApp.setState(app);
  }
}
