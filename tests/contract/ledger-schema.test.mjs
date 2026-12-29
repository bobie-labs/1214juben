import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'

function temporaryFile(t, name) {
  const directory = mkdtempSync(join(process.cwd(), 'tmp-ledger-schema-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, name)
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name)
}

function createLegacy(file, { invalid = false } = {}) {
  const db = new DatabaseSync(file)
  if (invalid) db.exec('PRAGMA foreign_keys=OFF')
  db.exec(`CREATE TABLE vouchers(
    digest TEXT PRIMARY KEY, owner TEXT, redeemed INTEGER, grant_size INTEGER NOT NULL
  );
  CREATE TABLE accounts(owner TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance>=0));
  CREATE TABLE charges(
    call TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts,
    started INTEGER NOT NULL, route TEXT NOT NULL, state TEXT NOT NULL,
    rate INTEGER NOT NULL DEFAULT 1, model TEXT, task TEXT NOT NULL,
    input INTEGER, output INTEGER, paid INTEGER, closed INTEGER
  );`)
  const owner = 'a'.repeat(64)
  db.prepare('INSERT INTO accounts VALUES(?,?)').run(owner, 500)
  db.prepare('INSERT INTO vouchers VALUES(?,?,?,?)').run('d'.repeat(64), owner, null, 100)
  db.prepare('INSERT INTO charges VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
    'call', invalid ? 'b'.repeat(64) : owner, 1, 'primary', 'settled', 1, 'model', 'task',
    10, 5, 15, 2,
  )
  db.close()
}

test('activation ledger uses versioned canonical counters without accounts.balance', t => {
  const file = temporaryFile(t, 'activation.sqlite')
  const ledger = openLedger(file)
  ledger.close()
  const db = new DatabaseSync(file)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
    assert.equal(tableColumns(db, 'accounts').includes('balance'), false)
    assert.deepEqual(tableColumns(db, 'accounts').slice(-2), ['grant_total_tokens', 'consumed_tokens'])
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
  } finally {
    db.close()
  }
})

test('unknown or mixed ledger shapes fail before creating an empty schema', t => {
  const unknown = temporaryFile(t, 'unknown.sqlite')
  const db = new DatabaseSync(unknown)
  db.exec('CREATE TABLE accounts(owner TEXT PRIMARY KEY, balance INTEGER)')
  db.close()
  assert.throws(() => openLedger(unknown), /schema 不完整或未知/)
  const reopened = new DatabaseSync(unknown)
  try {
    assert.deepEqual(tableColumns(reopened, 'accounts'), ['owner', 'balance'])
    assert.equal(reopened.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vouchers'").get(), undefined)
  } finally {
    reopened.close()
  }
})

test('legacy migration is transactional, versioned, and derives balance from counters', t => {
  const file = temporaryFile(t, 'legacy.sqlite')
  createLegacy(file)
  const ledger = openLedger(file)
  try {
    assert.equal(ledger.balance('a'.repeat(64)).balance_tokens, 500)
    assert.equal(ledger.balance('a'.repeat(64)).grant_total_tokens, 515)
    assert.equal(ledger.balance('a'.repeat(64)).consumed_tokens, 15)
  } finally {
    ledger.close()
  }
  const db = new DatabaseSync(file)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
    assert.deepEqual(db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all().map(row => row.name), ['accounts', 'audit', 'challenges', 'charges', 'vouchers'])
  } finally {
    db.close()
  }
})

test('failed legacy input rolls back and remains reopenable in its original shape', t => {
  const file = temporaryFile(t, 'rollback.sqlite')
  createLegacy(file, { invalid: true })
  assert.throws(() => openLedger(file), /旧账本调用输入无效/)
  const db = new DatabaseSync(file)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0)
    assert.deepEqual(tableColumns(db, 'accounts'), ['owner', 'balance'])
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM charges').get().count, 1)
  } finally {
    db.close()
  }
  const reopened = new DatabaseSync(file)
  reopened.close()
})
