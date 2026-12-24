// Python 缺包识别:从报错里认出模块名、换成 pip 包名。
import { loadSrc } from './lib/load-src.mjs';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const dir = mkdtempSync(join(tmpdir(), 'sonde-pymiss-'));
try {
  const outfile = join(dir, 't.cjs');
  await build({ entryPoints: [resolve('src/lib/pyMissingModule.ts')], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent' });
  const m = createRequire(import.meta.url)(outfile);
  assert.equal(m.missingModule("ModuleNotFoundError: No module named 'oracledb'"), 'oracledb');
  assert.equal(m.missingModule('ModuleNotFoundError: No module named "google.cloud.bigquery"'), 'google', '子模块取顶层名');
  assert.equal(m.missingModule('Traceback (most recent call last):'), null);
  assert.equal(m.missingModule("ImportError: cannot import name 'x' from 'y'"), null, '不是缺包的报错不认');
  assert.equal(m.pipNameFor('oracledb'), 'oracledb');
  assert.equal(m.pipNameFor('cv2'), 'opencv-python');
  assert.equal(m.pipNameFor('yaml'), 'pyyaml');
  assert.equal(m.pipNameFor('sklearn'), 'scikit-learn');
  console.log('py missing module: 认模块名 / 换 pip 包名 全部通过');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// No network or Python process. Multiple tabs must not reissue installation commands.
const { createPythonRuntime } = loadSrc('python-runtime', {
  'src/lib/pythonRuntime.ts': '{ createPythonRuntime }',
});
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
let installs = 0, checks = 0, starts = 0, finish;
const idle = {downloadable:true,progress:0,downloading:false,extracting:false,installed:false};
const mock = {
  pythonEnsure: async () => { starts++;return idle; },
  pythonInstall: async () => { installs++;return {...idle,downloading:true}; },
  pythonStatus: async () => { checks++;return new Promise(resolve => {finish = resolve;}); },
};
const runtime = createPythonRuntime(mock, 1);
const first = runtime.subscribe(() => {});
const second = runtime.subscribe(() => {});
await tick();
assert.deepEqual([starts,installs,checks],[1,0,0]);
await Promise.all([runtime.install(),runtime.install()]);
first();
await tick();
await tick();
assert.equal(runtime.getSnapshot().installing,true);
assert.deepEqual([installs,checks],[1,1],'zero progress is active and a slow poll never overlaps');
finish({...idle,error:'download failed'});
await tick();
assert.equal(runtime.getSnapshot().installing,false);
assert.deepEqual([installs,checks],[1,1],'failure is terminal until an explicit retry');
mock.pythonStatus = async () => {checks++;throw Error('status unavailable');};
await runtime.install();
await tick();
assert.match(runtime.getSnapshot().error,/status unavailable/);
mock.pythonStatus = async () => {checks++;return {...idle,installed:true};};
await runtime.retry();
assert.equal(runtime.getSnapshot().status.installed,true);
assert.equal(installs,2);
second();
mock.pythonEnsure = async () => ({...idle,downloading:true});
const last = runtime.subscribe(() => {});
await Promise.resolve();
last();
await tick();
assert.equal(checks,3,'the last tab cancelled its timer');

const { createPythonTask } = loadSrc('python-task', { 'src/lib/pythonTask.ts':'{ createPythonTask }' });
const calls = [], events = [], errors = [];
let receive, release, activeId, unsubscribed = 0;
const runner = createPythonTask(async id => calls.push(['stop',id]),async callback => {
  receive = callback;
  return () => {unsubscribed++;};
});
const task = {
  busy: value => calls.push(value), error: error => errors.push(String(error)),
  launch: async id => { activeId=id; calls.push('started'); },
  event: event => events.push(event.kind), cancelled: () => calls.push('cancelled'),
};
const saving = runner.start({...task,prepare:()=>new Promise(resolve=>{release=resolve;})});
await runner.start(task);
runner.stop();
release();
await saving;
assert.deepEqual(calls,[true,false,'cancelled'],'stop during save must prevent execution');
calls.length=0;
const launching=runner.start({...task,launch:id=>new Promise(resolve=>{activeId=id;release=resolve;})});
await tick();
runner.stop();
runner.stop();
release();
await launching;
assert.deepEqual(calls,[true,['stop',activeId]],'stop once the process has registered');
receive({kind:'exit',runId:'stale'});
assert.deepEqual(events,[]);
receive({kind:'exit',runId:activeId});
assert.deepEqual(events,['exit']);
assert.equal(calls.at(-1),false);
assert.equal(unsubscribed,1);
await runner.start({...task,launch:async()=>{throw Error('failed to start');}});
assert.equal(unsubscribed,2);
assert.match(errors[0],/failed to start/);
const badStream = createPythonTask(async()=>{},async()=>{throw Error('no event stream');});
await badStream.start(task);
assert.match(errors[1],/no event stream/);
assert.equal(calls.at(-1),false);
const closed = createPythonTask(async()=>{}, () => new Promise(resolve=>{release=resolve;}));
const pending = closed.start(task);
await tick();
closed.dispose();
release(()=>{unsubscribed++;});
await pending;
assert.equal(unsubscribed,3,'listener registered after closing must be released');
assert.ok(!calls.includes('started'));
console.log('Python runtime polling, stop during preparation and listener lifecycle passed');
