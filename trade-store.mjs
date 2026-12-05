import { DatabaseSync } from 'node:sqlite'

const PAGE_SIZE = 20
const SORT_ORDERS = new Map([
  ['newest', 't.created DESC, t.rowid DESC'],
  ['oldest', 't.created ASC, t.rowid ASC'],
  ['quantity-asc', 't.amount ASC, t.created DESC, t.rowid DESC'],
  ['quantity-desc', 't.amount DESC, t.created DESC, t.rowid DESC'],
])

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
    db.exec(`CREATE TABLE IF NOT EXISTS profiles (
      owner TEXT PRIMARY KEY, nickname TEXT NOT NULL, display_name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
    );`)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }

  const listing = `
    SELECT t.id, coalesce(p.nickname, t.nickname) AS nickname,
      coalesce(p.display_name, t.display_name) AS displayName,
      t.give, t.want, t.amount, t.owner = ? AS mine
    FROM trades t LEFT JOIN profiles p ON t.owner = p.owner
  `
  const list = db.prepare(listing + ' ORDER BY ' + SORT_ORDERS.get('newest'))
  const countAll = db.prepare('SELECT count(*) AS count FROM trades')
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
  const profile = db.prepare('SELECT nickname, display_name AS displayName FROM profiles WHERE owner = ?')
  const saveProfile = db.prepare(`
    INSERT INTO profiles (owner, nickname, display_name) VALUES (?, ?, ?)
    ON CONFLICT(owner) DO UPDATE SET nickname = excluded.nickname, display_name = excluded.display_name
  `)
  const session = db.prepare('SELECT owner FROM sessions WHERE token_hash = ? AND expires > ?')
  const saveSession = db.prepare('INSERT INTO sessions VALUES (?, ?, ?)')
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?')
  const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires <= ?')
  const legacyCount = db.prepare('SELECT count(*) AS count FROM trades WHERE owner = ?')
  const claim = db.prepare('UPDATE trades SET owner = ? WHERE owner = ?')

  return {
    list(owner) {
      return list.all(owner ?? '')
    },
    page(owner, { view, give, want, amount, sort, page }) {
      const viewer = owner ?? ''
      const conditions = []
      const values = []
      if (view === 'mine') {
        conditions.push('t.owner = ?')
        values.push(viewer)
      }
      if (view === 'matches') {
        conditions.push('t.owner <> ?')
        values.push(viewer)
      }
      // Apply the author's Offering / Looking for filters before counting or slicing.
      if (view !== 'mine') {
        for (const [column, value] of [['give', give], ['want', want], ['amount', amount]]) {
          if (!value) continue
          conditions.push('t.' + column + ' = ?')
          values.push(value)
        }
      }
      const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : ''
      const order = SORT_ORDERS.get(sort) ?? SORT_ORDERS.get('newest')
      const total = db.prepare('SELECT count(*) AS count FROM trades t' + where).get(...values).count
      // If the last row on the last page is deleted, return the previous page.
      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
      const current = Math.min(page, totalPages)
      const items = db.prepare(listing + where + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?')
        .all(viewer, ...values, PAGE_SIZE, (current - 1) * PAGE_SIZE)
      // Reserve the same number of row slots for both tabs, even after filtering.
      const layoutSlots = Math.min(PAGE_SIZE, where ? countAll.get().count : total)
      return { items, total, page: current, totalPages, layoutSlots }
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
    profile(owner) {
      return profile.get(owner) ?? null
    },
    saveProfile(owner, { nickname, displayName }) {
      saveProfile.run(owner, nickname, displayName)
    },
    sessionOwner(hash) {
      return session.get(hash, Date.now())?.owner
    },
    createSession(hash, owner, expires) {
      deleteExpired.run(Date.now())
      saveSession.run(hash, owner, expires)
    },
    deleteSession(hash) {
      deleteSession.run(hash)
    },
    legacyCount(owner) {
      return owner ? legacyCount.get(owner).count : 0
    },
    claimLegacy(legacyOwner, owner) {
      return legacyOwner ? claim.run(owner, legacyOwner).changes : 0
    },
    close() {
      db.close()
    },
  }
}
