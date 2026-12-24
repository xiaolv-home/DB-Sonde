import React from 'react';
import { flushSync } from 'react-dom';
import type { Root } from 'react-dom/client';
import CanvasOverlay from '../../src/features/canvas/CanvasOverlay';
import { newCanvas } from '../../src/features/canvas/canvasModel';
import { frame, get, until } from './workspace-webkit-helpers';

export async function checkCanvas(root: Root, tests: string[]) {
  const key = 'sonde.lineageCanvases.v1';
  const store = Storage.prototype.setItem;
  const items = () => JSON.parse(localStorage.getItem(key)!);
  const draw = async () => { get('.cv-tool').click(); await frame(); };
  let closed = false;
  try {
    localStorage.setItem(key, '{broken');
    flushSync(() => root.render(<CanvasOverlay onClose={() => { closed = true; }} />));
    await until(() => get('.cv-blank[role="alert"]'), 'missing load error for corrupted library');
    if (!get<HTMLButtonElement>('.cv-side-head button:last-child').disabled ||
        localStorage.getItem(key) !== '{broken') throw Error('load failure exposed writable empty canvas');
    const a = newCanvas('alpha'), b = newCanvas('beta');
    localStorage.setItem(key, JSON.stringify([a, b]));
    get('.cv-blank button').click();
    await until(() => get('.cv-tool'), 'retry did not open editor');
    await draw();
    get('.cv-doc-acts [title="复制一份"]').click();
    await until(() => items().length === 3, 'missing canvas copy');
    if (items()[0].nodes.length !== 1 || items()[1].nodes.length !== 1) throw Error('copy missed latest edits');
    tests.push('canvas: unreadable library blocks writes, retry and immediate copy include recent edits');

    Storage.prototype.setItem = function (k, value) {
      if (k === key || k.includes('.draft.')) throw Error('storage full');
      store.call(this, k, value);
    };
    await draw();
    get('.cv-doc:last-child').click();
    await until(() => get('.confirm-modal'), 'unsaved canvas switched without confirmation');
    if (items()[1].nodes.length !== 1 || !get('.cv-save-error')?.textContent?.includes('草稿也无法写入')) {
      throw Error('incorrect success or backup notice');
    }
    get('.confirm-modal .modal-foot button').click();
    await until(() => !get('.confirm-modal'), 'cancel did not return to draft');
    Storage.prototype.setItem = store;
    get('.cv-doc:last-child').click();
    await until(() => get('.cv-doc:last-child.on'), 'failed save could not be retried');
    if (items()[1].nodes.length !== 2) throw Error('retry lost draft');
    await draw();
    get('.cv-side-head [title="返回"]').click();
    await until(() => closed, 'failed to close canvas');
    if (items()[2].nodes.length !== 1) throw Error('close missed latest edits');
    tests.push('canvas: failed save and backup, cancel navigation, retry, switch and close');
  } finally {
    Storage.prototype.setItem = store;
    flushSync(() => root.render(null));
    localStorage.removeItem(key);
    localStorage.removeItem('sonde.lineageCanvases.history.v1');
  }
}
