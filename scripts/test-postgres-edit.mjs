import { loadSrc } from './lib/load-src.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
const dir = mkdtempSync(join(tmpdir(), 'sonde-pg-edit-'));
const pg = new PGlite();
try {
  const output = join(dir, 'query.json');
  execFileSync('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'postgres_edit_query_fixture'],
    { env: { ...process.env, SONDE_TEST_PG_QUERY: output }, stdio: 'pipe' });
  const { sql, params } = JSON.parse(readFileSync(output, 'utf8'));
  await pg.exec("CREATE TABLE items(id bigint PRIMARY KEY, name text); INSERT INTO items VALUES (9007199254740992,'before'),(9007199254740993,'before');");
  assert.equal((await pg.query(sql, params)).affectedRows, 1);
  assert.deepEqual((await pg.query('SELECT id::text id, name FROM items ORDER BY id')).rows,
    [{id:'9007199254740992',name:'before'},{id:'9007199254740993',name:'after'}]);
  assert.equal((await pg.query(sql, params)).affectedRows, 0, 'stale old value refuses overwrite');
  params[0] = JSON.stringify({ name: null }); params[2] = JSON.stringify({ name: 'after' });
  assert.equal((await pg.query(sql, params)).affectedRows, 1);
  params[0] = JSON.stringify({ name: 'restored' }); params[2] = JSON.stringify({ name: null });
  assert.equal((await pg.query(sql, params)).affectedRows, 1, 'SQL NULL optimistic guard works');
  const { planTableWrite } = loadSrc('pg-write', { 'src/lib/tableWrite.ts': '*' });
  const target = { kind: 'postgres', connId: 'test', database: 'test', schema: 'public', table: 'items', transactional: true };
  const columns = [{ name: 'id', dataType: 'bigint', isPrimaryKey: true }, { name: 'name', dataType: 'text' }];
  const changes = { columns: [], edits: [{ row: 0, column: 1, newValue: "D'Arcy" }], deletes: [1], inserts: [['9007199254740995', null]] };
  const rows = [['9007199254740993', 'restored'], ['9007199254740992', 'before']];
  const plan = planTableWrite(target, columns, { rows, columns }, '', changes, key => key);
  await pg.transaction(async tx => {
    for (const [i, statement] of plan.statements.entries()) {
      assert.equal((await tx.query(statement)).affectedRows, plan.expect[i]);
    }
  });
  assert.deepEqual((await pg.query('SELECT id::text id, name FROM items ORDER BY id')).rows,
    [{id:'9007199254740993',name:"D'Arcy"},{id:'9007199254740995',name:null}]);
  console.log('PostgreSQL edit: actual Rust-generated SQL executes; exact bigint identity, stale value and NULL guards verified.');
} finally { await pg.close(); rmSync(dir, { recursive: true, force: true }); }
