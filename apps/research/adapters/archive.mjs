import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openArchive(root) {
  if (root !== ':memory:') mkdirSync(root, { recursive: true })
  const db = new DatabaseSync(root === ':memory:' ? root : join(root, 'charts.sqlite'))
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS pages (
      digest TEXT PRIMARY KEY, board TEXT NOT NULL, edition TEXT, entries TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS checks (
      board TEXT NOT NULL, instant TEXT NOT NULL, digest TEXT REFERENCES pages, error TEXT
    );
    CREATE INDEX IF NOT EXISTS by_board ON checks(board, instant DESC);`)
  const last = db.prepare(`SELECT instant,digest,error,edition FROM checks
    LEFT JOIN pages USING(digest) WHERE checks.board=? ORDER BY instant DESC,checks.rowid DESC LIMIT 1`)
  const history = db.prepare(`SELECT edition,digest,entries,instant FROM (
    SELECT edition,digest,entries,instant,
           row_number() OVER (PARTITION BY edition ORDER BY instant DESC,checks.rowid DESC) AS revision
    FROM checks JOIN pages USING(digest) WHERE checks.board=? AND edition BETWEEN ? AND ?
  ) WHERE revision=1 ORDER BY edition DESC`)

  return {
    last: board => last.get(board),
    history(board, since, until) {
      return history.all(board, since, until).map(({ entries, ...page }) =>
        ({ ...page, rows: JSON.parse(entries) }))
    },
    record(board, at, page, error = null) {
      const digest = page && createHash('sha256').update(JSON.stringify([board, page])).digest('hex')
      db.exec('BEGIN IMMEDIATE')
      try {
        const previous = last.get(board)
        if (page) db.prepare('INSERT OR IGNORE INTO pages VALUES(?,?,?,?)')
          .run(digest, board, page.day, JSON.stringify(page.rows))
        db.prepare('INSERT INTO checks VALUES(?,?,?,?)').run(board, at.toISOString(), digest, error)
        db.exec('COMMIT')
        return digest && previous?.digest === digest ? 'unchanged' : 'updated'
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    close: () => db.close(),
  }
}
