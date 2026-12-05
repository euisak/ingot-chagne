import { DatabaseSync } from 'node:sqlite'
import { initializeTradeActivity, openTradeActivity } from './trade-activity.mjs'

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
  function transaction(run) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  try {
    transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS trades (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, nickname TEXT NOT NULL,
        give TEXT NOT NULL, want TEXT NOT NULL, amount INTEGER NOT NULL,
        created INTEGER NOT NULL, display_name TEXT NOT NULL DEFAULT '', availability TEXT NOT NULL DEFAULT '[]'
      )`)
      // Existing databases have only the Java name. Keep it as the display fallback.
      const columns = new Set(db.prepare('PRAGMA table_info(trades)').all().map(column => column.name))
      if (!columns.has('display_name')) {
        db.exec("ALTER TABLE trades ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
      }
      if (!columns.has('availability')) {
        db.exec("ALTER TABLE trades ADD COLUMN availability TEXT NOT NULL DEFAULT '[]'")
      }
      db.exec(`CREATE TABLE IF NOT EXISTS profiles (
        owner TEXT PRIMARY KEY, nickname TEXT NOT NULL, display_name TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
      );`)
      initializeTradeActivity(db)
    })
  } catch (error) {
    db.close()
    throw error
  }

  const activity = openTradeActivity(db)
  const getTrade = db.prepare('SELECT id, owner, give, want, amount, availability FROM trades WHERE id = ?')
  const findOwned = db.prepare('SELECT 1 FROM trades WHERE id = ? AND owner = ?')
  const available = "NOT EXISTS (SELECT 1 FROM trade_matches m WHERE m.trade_id = t.id AND m.state IN ('accepted', 'completed'))"
  const listing = `
    SELECT t.id, coalesce(p.nickname, t.nickname) AS nickname,
      coalesce(p.display_name, t.display_name) AS displayName,
      t.give, t.want, t.amount, t.availability, t.owner = ? AS mine, t.owner LIKE 'discord:%' AS canMatch
    FROM trades t LEFT JOIN profiles p ON t.owner = p.owner
  `
  const list = db.prepare(listing + ' ORDER BY ' + SORT_ORDERS.get('newest'))
  const countAll = db.prepare('SELECT count(*) AS count FROM trades')
  const insert = db.prepare(`
    INSERT INTO trades (id, owner, nickname, display_name, give, want, amount, created, availability)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  // Check ownership in the write itself so a removed row cannot produce a success response.
  const update = db.prepare(`
    UPDATE trades SET nickname = ?, display_name = ?, give = ?, want = ?, amount = ?, availability = ?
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

  function decodeTrade(row) {
    return { ...row, availability: JSON.parse(row.availability) }
  }

  return {
    list(owner) {
      return list.all(owner ?? '').map(decodeTrade)
    },
    page(owner, { view, give, want, amount, sort, page }) {
      const viewer = owner ?? ''
      const conditions = []
      const values = []
      if (view === 'mine') {
        conditions.push('t.owner = ?')
        values.push(viewer)
      }
      if (view !== 'mine') conditions.push(available)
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
        .all(viewer, ...values, PAGE_SIZE, (current - 1) * PAGE_SIZE).map(decodeTrade)
      // Reserve the same number of row slots for both tabs, even after filtering.
      const layoutSlots = Math.min(PAGE_SIZE, where ? countAll.get().count : total)
      return { items, total, page: current, totalPages, layoutSlots }
    },
    create(id, owner, { nickname, displayName, give, want, amount, availability = [] }) {
      return transaction(() => {
        // Keep the limit and insert atomic. The event survives deleting the post.
        const now = Date.now()
        activity.checkPostLimit(owner, now)
        insert.run(id, owner, nickname, displayName, give, want, amount, now, JSON.stringify(availability))
        activity.recordPost(id, owner, now)
      })
    },
    update(id, owner, { nickname, displayName, give, want, amount, availability }) {
      return transaction(() => {
        if (!findOwned.get(id, owner)) return false
        activity.assertUnlocked(id, '수정')
        const previous = getTrade.get(id)
        if (previous.give !== give || previous.want !== want || previous.amount !== amount) activity.cancelPending(id)
        const slots = availability === undefined ? previous.availability : JSON.stringify(availability)
        return update.run(nickname, displayName, give, want, amount, slots, id, owner).changes === 1
      })
    },
    remove(id, owner) {
      return transaction(() => {
        if (!findOwned.get(id, owner)) return false
        activity.assertUnlocked(id, '삭제')
        activity.cancelPending(id)
        return remove.run(id, owner).changes === 1
      })
    },
    requestMatch(matchId, owner, tradeId) {
      return transaction(() => {
        const trade = getTrade.get(tradeId)
        // Only Discord-owned posts can currently receive an authenticated match request.
        if (!trade?.owner.startsWith('discord:')) return false
        activity.request(matchId, owner, trade, Date.now())
        return true
      })
    },
    matches(owner) {
      return activity.history(owner)
    },
    changeMatch(id, owner, action) {
      return transaction(() => activity.change(id, owner, action))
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
      if (!legacyOwner) return 0
      return transaction(() => {
        const moved = claim.run(owner, legacyOwner).changes
        activity.transferPosts(legacyOwner, owner)
        return moved
      })
    },
    close() {
      db.close()
    },
  }
}
