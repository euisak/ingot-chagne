export class TradeConflict extends Error {}

const POST_LIMIT = 5
const DAY = 24 * 60 * 60 * 1000
const SEOUL_OFFSET = 9 * 60 * 60 * 1000

export function seoulDay(now = Date.now()) {
  return Math.floor((now + SEOUL_OFFSET) / DAY) * DAY - SEOUL_OFFSET
}

export function initializeTradeActivity(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trade_post_events (
      trade_id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trade_post_events_owner_day ON trade_post_events (owner, created);
    INSERT OR IGNORE INTO trade_post_events (trade_id, owner, created)
      SELECT id, owner, created FROM trades;
    CREATE TABLE IF NOT EXISTS trade_matches (
      id TEXT PRIMARY KEY,
      trade_id TEXT NOT NULL,
      requester TEXT NOT NULL,
      author TEXT NOT NULL,
      give TEXT NOT NULL,
      want TEXT NOT NULL,
      amount INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      created INTEGER NOT NULL,
      requester_done INTEGER NOT NULL DEFAULT 0,
      author_done INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS trade_active_match ON trade_matches (trade_id) WHERE state = 'accepted';
    CREATE UNIQUE INDEX IF NOT EXISTS trade_pending_pair ON trade_matches (trade_id, requester) WHERE state = 'pending';
  `)
}

export function openTradeActivity(db) {
  const postsToday = db.prepare('SELECT count(*) AS count FROM trade_post_events WHERE owner = ? AND created >= ? AND created < ?')
  const recordPost = db.prepare('INSERT INTO trade_post_events VALUES (?, ?, ?)')
  const transferPosts = db.prepare('UPDATE trade_post_events SET owner = ? WHERE owner = ?')
  const active = db.prepare("SELECT 1 FROM trade_matches WHERE trade_id = ? AND state = 'accepted'")
  const completed = db.prepare("SELECT 1 FROM trade_matches WHERE trade_id = ? AND state = 'completed'")
  const pending = db.prepare("SELECT 1 FROM trade_matches WHERE trade_id = ? AND requester = ? AND state = 'pending'")
  const todayRequests = db.prepare('SELECT count(*) AS count FROM trade_matches WHERE requester = ? AND created >= ? AND created < ?')
  const ongoing = db.prepare(`
    SELECT count(*) AS count FROM trade_matches
    WHERE (requester = ? AND state IN ('pending', 'accepted')) OR (author = ? AND state = 'accepted')
  `)
  const insertMatch = db.prepare(`
    INSERT INTO trade_matches (id, trade_id, requester, author, give, want, amount, created)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const getMatch = db.prepare('SELECT * FROM trade_matches WHERE id = ? AND (requester = ? OR author = ?)')
  const moveMatch = db.prepare('UPDATE trade_matches SET state = ?, requester_done = ?, author_done = ? WHERE id = ?')
  const rejectOthers = db.prepare("UPDATE trade_matches SET state = 'declined' WHERE trade_id = ? AND id <> ? AND state = 'pending'")
  const cancelPending = db.prepare("UPDATE trade_matches SET state = 'cancelled' WHERE trade_id = ? AND state = 'pending'")
  const history = db.prepare(`
    SELECT m.id, m.state, m.amount, m.created,
      CASE WHEN m.requester = ? THEN 'requester' ELSE 'author' END AS role,
      CASE WHEN m.requester = ? THEN m.want ELSE m.give END AS give,
      CASE WHEN m.requester = ? THEN m.give ELSE m.want END AS want,
      CASE WHEN m.requester = ? THEN m.requester_done ELSE m.author_done END AS myDone,
      CASE WHEN m.requester = ? THEN m.author_done ELSE m.requester_done END AS otherDone,
      coalesce(nullif(p.display_name, ''), p.nickname, '교환 상대') AS counterpart
    FROM trade_matches m LEFT JOIN profiles p ON p.owner =
      CASE WHEN m.requester = ? THEN m.author ELSE m.requester END
    WHERE m.requester = ? OR m.author = ? ORDER BY m.created DESC, m.rowid DESC
  `)

  return {
    checkPostLimit(owner, now) {
      const start = seoulDay(now)
      if (postsToday.get(owner, start, start + DAY).count >= POST_LIMIT) {
        throw new TradeConflict('하루에 교환글을 최대 5개 등록할 수 있어요. 한국 시간 자정 이후에 다시 등록해 주세요.')
      }
    },
    recordPost(id, owner, now) {
      recordPost.run(id, owner, now)
    },
    transferPosts(from, to) {
      transferPosts.run(to, from)
    },
    assertUnlocked(id, action) {
      if (active.get(id)) throw new TradeConflict('진행 중인 매칭을 취소하거나 완료한 뒤 교환글을 ' + action + '할 수 있어요.')
    },
    cancelPending(id) {
      cancelPending.run(id)
    },
    history(owner) {
      return history.all(owner, owner, owner, owner, owner, owner, owner, owner)
    },
    request(id, requester, trade, now) {
      if (trade.owner === requester) throw new TradeConflict('내 교환글에는 신청할 수 없어요.')
      if (active.get(trade.id) || completed.get(trade.id)) throw new TradeConflict('이미 매칭된 교환글이에요.')
      if (pending.get(trade.id, requester)) throw new TradeConflict('이미 이 글에 교환을 신청했어요.')
      const start = seoulDay(now)
      if (todayRequests.get(requester, start, start + DAY).count >= 5) {
        throw new TradeConflict('교환 신청은 하루에 최대 5번 보낼 수 있어요.')
      }
      if (ongoing.get(requester, requester).count >= 5) {
        throw new TradeConflict('동시에 진행할 수 있는 매칭은 최대 5건이에요.')
      }
      insertMatch.run(id, trade.id, requester, trade.owner, trade.give, trade.want, trade.amount, now)
    },
    change(id, owner, action) {
      const match = getMatch.get(id, owner, owner)
      if (!match) return false
      const { trade_id: tradeId, requester, author, state } = match
      let requesterDone = match.requester_done
      let authorDone = match.author_done
      let next
      if (action === 'accept' && state === 'pending' && owner === author) {
        this.assertUnlocked(tradeId, '수락')
        if (ongoing.get(author, author).count >= 5) {
          throw new TradeConflict('동시에 진행할 수 있는 매칭은 최대 5건이에요.')
        }
        next = 'accepted'
        rejectOthers.run(tradeId, id)
      } else if (action === 'decline' && state === 'pending' && owner === author) {
        next = 'declined'
      } else if (action === 'cancel' && (state === 'accepted' || (state === 'pending' && owner === requester))) {
        next = 'cancelled'
      } else if (action === 'complete' && state === 'accepted') {
        if (owner === requester) requesterDone = 1
        else authorDone = 1
        next = requesterDone && authorDone ? 'completed' : 'accepted'
      } else {
        throw new TradeConflict('현재 상태에서는 이 작업을 할 수 없어요.')
      }
      moveMatch.run(next, requesterDone, authorDone, id)
      return true
    },
  }
}
