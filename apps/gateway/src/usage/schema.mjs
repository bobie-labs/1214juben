const SCHEMA_VERSION = 1

const TARGET_COLUMNS = Object.freeze({
  accounts: ['owner', 'activation_state', 'device_public_key', 'device_key_digest', 'code_id',
    'first_activation_at', 'activation_receipt_id', 'revoked_at', 'expired_at', 'disabled_at',
    'disabled_reason', 'anomaly_fails', 'grant_total_tokens', 'consumed_tokens'],
  vouchers: ['code_id', 'digest', 'tier', 'grant_tokens', 'state', 'issued_by', 'issued_at',
    'redeemed_by', 'redeemed_at', 'idempotency_key', 'receipt', 'reason', 'audit_event_id', 'test'],
  charges: ['call', 'owner', 'started', 'route', 'state', 'rate', 'model', 'task', 'input',
    'output', 'cache', 'paid', 'closed', 'receipt'],
  challenges: ['id', 'owner', 'scope', 'nonce', 'issued_at', 'expires_at', 'used_at'],
  audit: ['audit_event_id', 'actor', 'action', 'target', 'before', 'after', 'timestamp', 'reason'],
})

const LEGACY_COLUMNS = Object.freeze({
  accounts: ['owner', 'balance'],
  vouchers: ['digest', 'owner', 'redeemed', 'grant_size'],
  charges: ['call', 'owner', 'started', 'route', 'state', 'rate', 'model', 'task', 'input',
    'output', 'paid', 'closed'],
})

function tableNames(db) {
  return db.prepare(`SELECT name FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map(row => row.name)
}

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name)
}

function sameColumns(actual, expected) {
  return actual.length === expected.length && actual.every((name, index) => name === expected[index])
}

function hasTable(db, table) {
  return tableNames(db).includes(table)
}

function schemaShape(db, expected) {
  return Object.entries(expected).every(([table, names]) => hasTable(db, table) &&
    sameColumns(columns(db, table), names))
}

function targetShape(db) {
  return schemaShape(db, TARGET_COLUMNS)
}

function legacyShape(db) {
  const names = tableNames(db)
  return names.every(name => Object.hasOwn(LEGACY_COLUMNS, name)) &&
    Object.keys(LEGACY_COLUMNS).every(table => schemaShape(db, { [table]: LEGACY_COLUMNS[table] }))
}

function createTargetTables(db, suffix = '') {
  const table = name => name + suffix
  db.exec(`CREATE TABLE ${table('accounts')} (
    owner TEXT PRIMARY KEY,
    activation_state TEXT NOT NULL DEFAULT 'unactivated',
    device_public_key TEXT, device_key_digest TEXT, code_id TEXT,
    first_activation_at INTEGER, activation_receipt_id TEXT,
    revoked_at INTEGER, expired_at INTEGER, disabled_at INTEGER, disabled_reason TEXT,
    anomaly_fails INTEGER NOT NULL DEFAULT 0,
    grant_total_tokens INTEGER NOT NULL DEFAULT 0,
    consumed_tokens INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE ${table('vouchers')} (
    code_id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, tier INTEGER, grant_tokens INTEGER NOT NULL,
    state TEXT NOT NULL, issued_by TEXT, issued_at INTEGER, redeemed_by TEXT, redeemed_at INTEGER,
    idempotency_key TEXT, receipt TEXT, reason TEXT, audit_event_id TEXT, test INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE ${table('charges')} (
    call TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES ${table('accounts')},
    started INTEGER NOT NULL, route TEXT NOT NULL, state TEXT NOT NULL,
    rate INTEGER NOT NULL DEFAULT 1, model TEXT, task TEXT NOT NULL,
    input INTEGER, output INTEGER, cache INTEGER, paid INTEGER, closed INTEGER, receipt TEXT
  );
  CREATE TABLE ${table('challenges')} (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT NOT NULL, nonce TEXT NOT NULL,
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
  );
  CREATE TABLE ${table('audit')} (
    audit_event_id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT,
    before TEXT, after TEXT, timestamp INTEGER NOT NULL, reason TEXT
  );`)
}

function createIndexes(db) {
  db.exec(`CREATE INDEX by_owner ON charges(owner,started DESC);
    CREATE INDEX by_task ON charges(owner,task);
    CREATE UNIQUE INDEX one_active ON charges(owner)
      WHERE state NOT IN ('settled','rejected');`)
}

function createAuxiliaryTables(db) {
  db.exec(`CREATE TABLE challenges (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT NOT NULL, nonce TEXT NOT NULL,
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
  );
  CREATE TABLE audit (
    audit_event_id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT,
    before TEXT, after TEXT, timestamp INTEGER NOT NULL, reason TEXT
  );`)
}

function validateTarget(db) {
  if (!targetShape(db)) throw new RangeError('账本 schema 不完整或未知。')
  const foreignKeys = db.prepare('PRAGMA foreign_key_list(charges)').all()
  if (!foreignKeys.some(row => row.table === 'accounts' && row.from === 'owner' &&
      (row.to === null || row.to === 'owner')))
    throw new RangeError('账本 schema 外键不完整。')
  const active = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='one_active'").get()
  const ownerIndex = db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='by_owner'").get()
  const taskIndex = db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='by_task'").get()
  if (!active?.sql || !active.sql.includes('rejected') || !ownerIndex || !taskIndex)
    throw new RangeError('账本 schema 索引不完整。')
  const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check
  if (integrity !== 'ok') throw new RangeError('账本 schema 完整性校验失败。')
  if (db.prepare('PRAGMA foreign_key_check').all().length)
    throw new RangeError('账本 schema 外键校验失败。')
}

function validateLegacyInput(db) {
  const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check
  if (integrity !== 'ok') throw new RangeError('旧账本输入完整性校验失败。')
  const invalidAccount = db.prepare(
    'SELECT 1 FROM accounts WHERE typeof(owner) != ? OR length(owner) != 64 OR typeof(balance) != ? OR balance < 0 LIMIT 1',
  ).get('text', 'integer')
  if (invalidAccount) throw new RangeError('旧账本设备或余额输入无效。')
  const invalidVoucher = db.prepare(
    'SELECT 1 FROM vouchers WHERE typeof(digest) != ? OR length(digest) != 64 OR typeof(grant_size) != ? OR grant_size <= 0 LIMIT 1',
  ).get('text', 'integer')
  if (invalidVoucher) throw new RangeError('旧账本兑换码输入无效。')
  const invalidCharge = db.prepare(
    `SELECT 1 FROM charges WHERE state NOT IN ('running','unknown','settled','rejected')
      OR (state='settled' AND (typeof(paid) != 'integer' OR paid < 0))
      OR NOT EXISTS (SELECT 1 FROM accounts WHERE accounts.owner=charges.owner) LIMIT 1`,
  ).get()
  if (invalidCharge) throw new RangeError('旧账本调用输入无效。')
}

function migrateLegacy(db) {
  validateLegacyInput(db)
  const settled = `COALESCE((SELECT SUM(paid) FROM charges
    WHERE owner=a.owner AND state='settled'),0)`
  createTargetTables(db, '_v2')
  db.exec(`INSERT INTO accounts_v2(owner,activation_state,grant_total_tokens,consumed_tokens)
    SELECT owner,'unactivated',balance+${settled},${settled} FROM accounts a;
    INSERT INTO vouchers_v2(code_id,digest,tier,grant_tokens,state,issued_by,issued_at,
      redeemed_by,redeemed_at,test)
    SELECT digest,digest,NULL,grant_size,
      CASE WHEN redeemed IS NULL THEN 'unused' ELSE 'redeemed' END,
      'legacy',0,owner,redeemed,0 FROM vouchers;
    INSERT INTO charges_v2(call,owner,started,route,state,rate,model,task,input,output,
      cache,paid,closed,receipt)
    SELECT call,owner,started,route,state,rate,model,task,input,output,NULL,paid,closed,NULL
      FROM charges;`)
  db.exec('DROP TABLE charges; DROP TABLE vouchers; DROP TABLE accounts;')
  db.exec('ALTER TABLE accounts_v2 RENAME TO accounts; ALTER TABLE vouchers_v2 RENAME TO vouchers; ALTER TABLE charges_v2 RENAME TO charges;')
  db.exec('DROP TABLE challenges_v2; DROP TABLE audit_v2;')
  createAuxiliaryTables(db)
  createIndexes(db)
}

export function ensureLedgerSchema(db) {
  const version = db.prepare('PRAGMA user_version').get()?.user_version ?? 0
  if (version > SCHEMA_VERSION) throw new RangeError('账本 schema 版本不受支持。')
  const names = tableNames(db)
  if (names.length === 0) {
    createTargetTables(db)
    createIndexes(db)
    db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
    validateTarget(db)
    return
  }
  if (targetShape(db)) {
    validateTarget(db)
    if (version === 0) db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
    return
  }
  if (!legacyShape(db)) throw new RangeError('账本 schema 不完整或未知。')
  db.exec('PRAGMA foreign_keys=OFF')
  db.exec('BEGIN IMMEDIATE')
  try {
    migrateLegacy(db)
    db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`)
    validateTarget(db)
    db.exec('COMMIT')
    db.exec('PRAGMA foreign_keys=ON')
  } catch (error) {
    db.exec('ROLLBACK')
    db.exec('PRAGMA foreign_keys=ON')
    throw error
  }
}

export const ledgerSchemaVersion = SCHEMA_VERSION
