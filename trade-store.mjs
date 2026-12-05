import { DatabaseSync } from 'node:sqlite'

export function openTradeStore(path) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS trades (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, nickname TEXT NOT NULL,
      give TEXT NOT NULL, want TEXT NOT NULL, amount INTEGER NOT NULL,
      created INTEGER NOT NULL, display_name TEXT NOT NULL DEFAULT ''
    )`)
    // Existing databases have only the Java name. Keep it as the display fallback.
    if (!db.prepare('PRAGMA table_info(trades)').all().some(column => column.name === 'display_name')) {
      db.exec("ALTER TABLE trades ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }

  const list = db.prepare(`
    SELECT id, nickname, display_name AS displayName, give, want, amount, owner = ? AS mine
    FROM trades ORDER BY created DESC, rowid DESC
  `)
  const insert = db.prepare(`
    INSERT INTO trades (id, owner, nickname, display_name, give, want, amount, created)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  // Check ownership in the write itself so a removed row cannot produce a success response.
  const update = db.prepare(`
    UPDATE trades SET nickname = ?, display_name = ?, give = ?, want = ?, amount = ?
    WHERE id = ? AND owner = ?
  `)
  const remove = db.prepare('DELETE FROM trades WHERE id = ? AND owner = ?')

  return {
    list(owner) {
      return list.all(owner ?? '')
    },
    create(id, owner, { nickname, displayName, give, want, amount }) {
      insert.run(id, owner, nickname, displayName, give, want, amount, Date.now())
    },
    update(id, owner, { nickname, displayName, give, want, amount }) {
      return update.run(nickname, displayName, give, want, amount, id, owner).changes === 1
    },
    remove(id, owner) {
      return remove.run(id, owner).changes === 1
    },
    close() {
      db.close()
    },
  }
}
