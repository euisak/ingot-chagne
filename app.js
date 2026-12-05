import {
  AVAILABILITY_DAYS, DAY_MS, JAVA_NAME_PATTERN, MINERALS, SET_SIZE, SLOT_MS,
  availabilityWindows, normalizeDisplayName, seoulDay, totalPieces, validPair,
} from './trade-rules.mjs'

const find = selector => document.querySelector(selector)
const filter = find('#ingot-filter')
const form = find('#ingot-new')
const availabilityGrid = find('#ingot-availability-grid')
const availabilityDays = find('#ingot-availability-days')
const availabilitySlots = find('#ingot-availability-slots')
const dialog = find('#ingot-compose')
const detailDialog = find('#ingot-detail')
const historyDialog = find('#ingot-matches')
const historyButton = find('#ingot-matches-open')
const matchButton = find('#ingot-request-match')
const postButton = find('#ingot-open')
const submitButton = find('#ingot-submit')
const matchWarning = find('#ingot-match-warning')
const moreMatches = find('#ingot-match-more')
const loginButton = find('#ingot-auth')
const profileButton = find('#ingot-profile-open')
const profileDialog = find('#ingot-profile')
const profileForm = find('#ingot-profile-form')
const claimButton = find('#ingot-claim')
const results = find('#ingot-results')
const tradeList = find('#ingot-trade-list')
const previousPage = find('#ingot-prev')
const nextPage = find('#ingot-next')
const tabs = [...document.querySelectorAll('[data-view]')]
const spriteClasses = ['corum', 'lifton', 'serent']
const numberFormat = new Intl.NumberFormat('en-US')
const dateFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short' })
const timeFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const emptyFilters = { give: '', want: '', amount: 0, sort: 'newest' }

let trades = []
let currentPage = 1
let totalPages = 1
let totalTrades = 0
let listRequest = 0
let activeView = 'all'
let appliedFilters = emptyFilters
let editingId = null
let checkedDraft = null
let matchPage = 1
let saving = false
let noticeTimer
let detailTrade = null
let scheduleStart
const selectedSlots = new Set()
let session = { enabled: false, signedIn: false, profile: null, legacyCount: 0 }

function node(tag, className, text = '') {
  const element = document.createElement(tag)
  element.className = className
  element.textContent = text
  return element
}

async function request(path, method = 'GET', payload) {
  const response = await fetch(path, {
    method,
    headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '잠시 후 다시 시도해 주세요.')
  return data
}

function showNotice(text) {
  const notice = find('#ingot-feedback')
  // Replace the current notice and restart its timer when a new action finishes.
  window.clearTimeout(noticeTimer)
  notice.textContent = text
  noticeTimer = window.setTimeout(() => { notice.textContent = '' }, 4500)
}

function initInputs(target, placeholder) {
  for (const field of [target.elements.give, target.elements.want]) {
    field.add(new Option(placeholder, ''))
    for (const mineral of MINERALS) field.add(new Option(mineral, mineral))
  }
  for (const input of target.querySelectorAll('input[inputmode="numeric"]')) {
    input.addEventListener('input', () => {
      // Keep the cursor in place when typing or pasting removes non-digits.
      const digits = input.value.replace(/[^0-9]/g, '')
      if (digits === input.value) return
      const caret = input.value.slice(0, input.selectionStart).replace(/[^0-9]/g, '').length
      input.value = digits
      input.setSelectionRange(caret, caret)
    })
  }
}

function syncInputs(target, output) {
  const { give, want, sets, amount } = target.elements
  for (const [field, other] of [[give, want], [want, give]]) {
    for (const option of field.options) {
      option.hidden = option.disabled = Boolean(option.value && option.value === other.value)
    }
  }
  const total = totalPieces(sets.value, amount.value)
  output.textContent = total === null ? '수량을 확인해 주세요.'
    : total > 0 ? 'Total ' + numberFormat.format(total) : ''
  // In the filter, preserve the total's space before a value is entered.
  if (target === form) output.hidden = !output.textContent
  return total
}

function quantityLabel(amount) {
  const sets = Math.floor(amount / SET_SIZE)
  if (!sets) return numberFormat.format(amount)
  const pieces = amount % SET_SIZE
  return sets + (sets === 1 ? ' Set' : ' Sets') + (pieces ? ' + ' + pieces : '')
}

function ore(mineral, label) {
  const badge = node('span', 'ore ' + spriteClasses[MINERALS.indexOf(mineral)], mineral)
  badge.setAttribute('aria-label', label + ': ' + mineral)
  return badge
}

function tradeRow(trade) {
  const highlightOwnPost = activeView === 'all' && trade.mine
  const row = node('li', highlightOwnPost ? 'trade own-trade' : 'trade')
  const quantity = node('div', 'qty', quantityLabel(trade.amount))
  if (trade.amount >= SET_SIZE) {
    quantity.append(node('small', 'total', 'Total ' + numberFormat.format(trade.amount)))
  }

  const author = node('div', 'author')
  const name = trade.displayName || trade.nickname
  author.append(node('span', 'author-name', name))
  if (activeView === 'mine' && trade.mine) {
    const menu = node('details', 'trade-menu')
    // Sharing a name lets the browser keep only one row menu open at a time.
    menu.setAttribute('name', 'trade-actions')
    const toggle = node('summary', 'trade-menu-toggle', '⋮')
    toggle.setAttribute('aria-label', '교환글 작업')
    const actions = node('div', 'trade-actions')
    for (const [action, label] of [['edit', '수정'], ['delete', '삭제']]) {
      const button = node('button', 'secondary', label)
      button.type = 'button'
      button.dataset.action = action
      button.dataset.id = trade.id
      actions.append(button)
    }
    menu.append(toggle, actions)
    author.append(menu)
  }

  const arrow = node('span', 'trade-arrow', '→')
  arrow.setAttribute('aria-hidden', 'true')
  const open = node('button', 'trade-open')
  open.type = 'button'
  open.setAttribute('aria-label', name + '의 ' + trade.give + ' → ' + trade.want + ' 교환글 상세 보기')
  open.setAttribute('aria-haspopup', 'dialog')
  open.addEventListener('click', () => openTradeDetail(trade))
  row.append(ore(trade.give, 'Offering'), ore(trade.want, 'Looking for'), quantity, author, arrow, open)
  return row
}

function openTradeDetail(trade) {
  detailTrade = trade
  matchButton.hidden = !(session.profile && trade.canMatch && !trade.mine)
  matchButton.disabled = false
  dialogError('#ingot-detail-error', '')
  const fields = [
    ['Offering', ore(trade.give, 'Offering')],
    ['Looking for', ore(trade.want, 'Looking for')],
    ['Quantity', node('span', 'detail-value', quantityLabel(trade.amount) + (trade.amount >= SET_SIZE
      ? ' · Total ' + numberFormat.format(trade.amount) : ''))],
    ['Posted by', node('span', 'detail-value', trade.displayName || trade.nickname)],
  ]
  const content = find('#ingot-detail-fields')
  content.replaceChildren()
  for (const [label, value] of fields) {
    const group = node('div', 'detail-field')
    const description = node('dd', '')
    description.append(value)
    group.append(node('dt', '', label), description)
    content.append(group)
  }
  const availability = find('#ingot-detail-availability')
  const windows = availabilityWindows(trade.availability ?? [])
  const times = node('ul', '')
  for (const { day, start, end } of windows) {
    times.append(node('li', '', dateFormat.format(day) + ' ' + slotRange(start, end)))
  }
  availability.replaceChildren(windows.length ? times : node('p', '', '등록된 가능 시간이 없어요.'))
  detailDialog.showModal()
}

function dialogError(selector, text) {
  const message = find(selector)
  message.textContent = text
  message.hidden = !text
}

const matchStatus = {
  pending: '수락 대기', accepted: '매칭 진행 중', completed: '완료', cancelled: '취소됨', declined: '거절됨',
}

function historyRow(match) {
  const row = node('li', 'match-history-row')
  row.append(node('strong', '', match.counterpart))
  row.append(node('div', '', match.give + ' → ' + match.want + ' · Total ' + numberFormat.format(match.amount)))
  row.append(node('small', '', match.state === 'accepted' && match.myDone ? '상대 완료 확인 대기 중' : matchStatus[match.state]))
  const actions = node('div', 'match-history-actions')
  const buttons = []
  if (match.state === 'pending' && match.role === 'author') buttons.push(['accept', '수락'], ['decline', '거절'])
  if (match.state === 'accepted' || (match.state === 'pending' && match.role === 'requester')) buttons.push(['cancel', '매칭 취소'])
  if (match.state === 'accepted' && !match.myDone) buttons.push(['complete', '교환 완료'])
  for (const [action, label] of buttons) {
    const button = node('button', 'secondary', label)
    button.type = 'button'
    button.addEventListener('click', () => changeMatch(match, action, button))
    actions.append(button)
  }
  if (buttons.length) row.append(actions)
  return row
}

async function refreshHistory() {
  const matches = await request('/matches')
  find('#ingot-matches-list').replaceChildren(...(matches.length
    ? matches.map(historyRow) : [node('li', 'empty', '아직 매칭 기록이 없어요.')]))
}

async function changeMatch(match, action, button) {
  if (action === 'cancel' && !window.confirm('이 매칭을 취소할까요?')) return
  button.disabled = true
  dialogError('#ingot-matches-error', '')
  try {
    await request('/matches/' + match.id, 'PATCH', { action })
    await Promise.all([refreshHistory(), refresh()])
  } catch (error) {
    dialogError('#ingot-matches-error', error.message)
  } finally {
    button.disabled = false
  }
}

async function openHistory() {
  dialogError('#ingot-matches-error', '')
  find('#ingot-matches-list').replaceChildren()
  historyDialog.showModal()
  try {
    await refreshHistory()
  } catch (error) {
    dialogError('#ingot-matches-error', error.message)
  }
}

historyButton.addEventListener('click', openHistory)
matchButton.addEventListener('click', async () => {
  if (matchButton.disabled) return
  matchButton.disabled = true
  dialogError('#ingot-detail-error', '')
  try {
    await request('/matches', 'POST', { tradeId: detailTrade.id })
    detailDialog.close()
    await openHistory()
  } catch (error) {
    dialogError('#ingot-detail-error', error.message)
  } finally {
    matchButton.disabled = false
  }
})

function centerArrows() {
  // Center each arrow in the actual gap between item labels without moving the columns.
  const positions = [...results.querySelectorAll('.trade')].map(row => {
    const [offered, wanted] = row.querySelectorAll('.ore')
    const center = (offered.getBoundingClientRect().right + wanted.getBoundingClientRect().left) / 2
    return {
      arrow: row.querySelector('.trade-arrow'),
      offset: center - row.getBoundingClientRect().left - row.clientLeft,
    }
  })
  for (const { arrow, offset } of positions) arrow.style.left = offset + 'px'
}

function render() {
  find('#ingot-count').textContent = totalTrades
  find('#ingot-columns').classList.toggle('columns-empty', trades.length === 0)
  results.replaceChildren(...trades.map(tradeRow))
  if (!trades.length) {
    results.append(node('li', 'empty', activeView === 'mine'
      ? '아직 작성한 교환글이 없어요.' : '조건에 맞는 교환글이 없어요.'))
  }
  find('#ingot-page').textContent = currentPage + ' / ' + totalPages
  centerArrows()
}

function setListBusy(busy) {
  results.setAttribute('aria-busy', String(busy))
  previousPage.disabled = busy || currentPage <= 1
  nextPage.disabled = busy || currentPage >= totalPages
}

async function refresh(page = currentPage, scrollToResults = false) {
  // Ignore responses for an older tab or filter after a new list request starts.
  const requestId = ++listRequest
  const filters = activeView === 'all' ? appliedFilters : emptyFilters
  const params = new URLSearchParams({ view: activeView, page, ...filters })
  setListBusy(true)
  try {
    const data = await request('/trades/page?' + params)
    if (requestId !== listRequest) return
    trades = data.items
    currentPage = data.page
    totalPages = data.totalPages
    totalTrades = data.total
    tradeList.style.setProperty('--trade-slots', data.layoutSlots)
    render()
    if (scrollToResults) tradeList.scrollIntoView({ block: 'start' })
  } catch (error) {
    if (requestId === listRequest) throw error
  } finally {
    if (requestId === listRequest) setListBusy(false)
  }
}

function loadPage(page, scrollToResults = false) {
  return refresh(page, scrollToResults).catch(error => showNotice(error.message))
}

function renderAccount() {
  loginButton.disabled = !session.enabled
  loginButton.title = session.enabled ? '' : 'Discord 로그인 설정이 필요해요.'
  loginButton.textContent = session.signedIn ? 'Log out' : 'Log in'
  profileButton.hidden = !session.signedIn
  historyButton.hidden = !session.signedIn
  claimButton.hidden = activeView !== 'mine' || !session.profile || !session.legacyCount
  claimButton.textContent = '이전 교환글 가져오기 (' + session.legacyCount + ')'
  const guestNames = find('#ingot-guest-names')
  guestNames.hidden = guestNames.disabled = session.signedIn
}

function selectView(view) {
  if (activeView !== view) {
    trades = []
    currentPage = totalPages = 1
    totalTrades = 0
    find('#ingot-count').textContent = ''
    find('#ingot-page').textContent = '1 / 1'
    find('#ingot-columns').classList.add('columns-empty')
    results.replaceChildren()
  }
  activeView = view
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === view))
  filter.inert = view === 'mine'
  find('#ingot-list-label').textContent = view === 'mine' ? '내 교환글' : '교환글'
  renderAccount()
  return refresh(1)
}

function showFormError(text) {
  const error = find('#ingot-error')
  error.textContent = text
  error.hidden = !text
}

function clearMatchWarning() {
  checkedDraft = null
  matchWarning.hidden = true
  submitButton.textContent = editingId ? '저장' : '등록'
}

function appendMatchRows({ items, page, totalPages }) {
  find('#ingot-match-rows').append(...items.map(trade => {
    const author = trade.displayName || trade.nickname
    const card = node('button', 'match-card')
    card.type = 'button'
    card.setAttribute('aria-haspopup', 'dialog')
    card.addEventListener('click', () => openTradeDetail(trade))

    card.append(node('span', 'match-author', author), node('span', 'match-card-link', '상세 보기 ›'))

    const row = node('li', '')
    row.append(card)
    return row
  }))
  matchPage = page
  moreMatches.hidden = page >= totalPages
}

function showMatchWarning(matches, key) {
  checkedDraft = key
  // Exact matches share one exchange direction and quantity; show those once above the cards.
  const { give, want, amount } = matches.items[0]
  const arrow = node('span', 'match-arrow', '→')
  arrow.setAttribute('aria-hidden', 'true')
  find('#ingot-match-condition').replaceChildren(
    ore(give, 'Offering'), arrow, ore(want, 'Looking for'),
    node('span', 'match-total', 'Total ' + numberFormat.format(amount)),
  )
  find('#ingot-match-rows').replaceChildren()
  appendMatchRows(matches)
  matchWarning.hidden = false
  const heading = find('#ingot-match-heading')
  heading.textContent = '조건이 맞는 교환글이 ' + matches.total + '건 있어요.'
  heading.scrollIntoView({ block: 'nearest' })
}

moreMatches.addEventListener('click', async () => {
  const key = checkedDraft
  if (!key || moreMatches.disabled) return
  moreMatches.disabled = true
  const params = new URLSearchParams(key)
  params.set('page', matchPage + 1)
  try {
    const matches = await request('/trades/page?' + params)
    // A response must still belong to this draft and advance the list.
    if (checkedDraft !== key || !dialog.open) return
    if (matches.page > matchPage) appendMatchRows(matches)
    else moreMatches.hidden = true
  } catch (error) {
    if (checkedDraft === key) showFormError(error.message)
  } finally {
    moreMatches.disabled = false
  }
})

function slotRange(start, end = start + SLOT_MS) {
  return timeFormat.format(start) + '–' + (end === seoulDay(start) + DAY_MS ? '24:00' : timeFormat.format(end))
}

function renderSelectedSlotCount() {
  find('#ingot-availability-count').textContent = selectedSlots.size ? selectedSlots.size + '개 시간대 선택됨' : ''
}

function initializeSchedule(previous = []) {
  scheduleStart = seoulDay()
  selectedSlots.clear()
  const now = Date.now()
  for (const slot of previous) {
    if (slot >= now && slot < scheduleStart + AVAILABILITY_DAYS * DAY_MS) selectedSlots.add(slot)
  }
  const days = Array.from({ length: AVAILABILITY_DAYS }, (_, index) => scheduleStart + index * DAY_MS)
  const headings = ['시간', ...days.map(day => dateFormat.format(day))].map(label => {
    const heading = node('th', '', label)
    heading.scope = 'col'
    return heading
  })
  availabilityDays.replaceChildren(...headings)

  const rows = []
  // A row represents one local time across all three dates, including disabled past slots.
  for (let offset = 0; offset < DAY_MS; offset += SLOT_MS) {
    const row = node('tr', '')
    const time = node('th', '', timeFormat.format(scheduleStart + offset))
    time.scope = 'row'
    row.append(time)
    for (const day of days) {
      const slot = day + offset
      const cell = node('td', '')
      const button = node('button', 'schedule-cell')
      button.type = 'button'
      button.dataset.slot = slot
      button.disabled = slot < now
      button.setAttribute('aria-label', dateFormat.format(day) + ' ' + slotRange(slot))
      button.setAttribute('aria-pressed', String(selectedSlots.has(slot)))
      cell.append(button)
      row.append(cell)
    }
    rows.push(row)
  }
  availabilitySlots.replaceChildren(...rows)
  // Start around evening, or at the first checked clock time when revisiting a draft.
  const first = Math.min(...selectedSlots)
  const startRow = Number.isFinite(first) ? (first - seoulDay(first)) / SLOT_MS : 36
  availabilityGrid.scrollTop = availabilitySlots.children[startRow].offsetTop - availabilitySlots.offsetTop
  renderSelectedSlotCount()
}

availabilitySlots.addEventListener('click', event => {
  const button = event.target.closest('button[data-slot]')
  if (!button) return
  const slot = Number(button.dataset.slot)
  if (selectedSlots.has(slot)) selectedSlots.delete(slot)
  else selectedSlots.add(slot)
  button.setAttribute('aria-pressed', String(selectedSlots.has(slot)))
  renderSelectedSlotCount()
})

function draft() {
  const amount = syncInputs(form, find('#ingot-quantity'))
  const { give, want } = form.elements
  const { nickname, displayName } = session.profile ?? Object.fromEntries(new FormData(form))
  const author = normalizeDisplayName(displayName)
  return { nickname, displayName: author, give: give.value, want: want.value, amount, availability: [...selectedSlots].sort((left, right) => left - right) }
}

function openForm(trade) {
  if (session.enabled && !session.signedIn) return window.location.assign('/auth/discord')
  if (session.signedIn && !session.profile) return openProfile()
  editingId = trade?.id ?? null
  form.reset()
  if (trade) {
    for (const field of ['nickname', 'displayName', 'give', 'want']) {
      form.elements[field].value = trade[field]
    }
    const sets = Math.floor(trade.amount / SET_SIZE)
    const pieces = trade.amount % SET_SIZE
    form.elements.sets.value = sets || ''
    form.elements.amount.value = pieces || ''
  }
  find('#ingot-compose-title').textContent = trade ? '교환글 수정' : 'Post'
  clearMatchWarning()
  showFormError('')
  syncInputs(form, find('#ingot-quantity'))
  postButton.setAttribute('aria-expanded', 'true')
  dialog.showModal()
  initializeSchedule(trade?.availability)
  find('#ingot-compose-fields').scrollTop = 0
}

function showProfileError(text) {
  const error = find('#ingot-profile-error')
  error.textContent = text
  error.hidden = !text
}

function openProfile() {
  profileForm.reset()
  for (const field of ['nickname', 'displayName']) {
    profileForm.elements[field].value = session.profile?.[field] ?? ''
  }
  showProfileError('')
  profileDialog.showModal()
}

profileButton.addEventListener('click', openProfile)
find('#ingot-profile-close').addEventListener('click', () => profileDialog.close())
profileForm.addEventListener('submit', async event => {
  event.preventDefault()
  const button = profileForm.querySelector('button[type="submit"]')
  if (button.disabled) return
  button.disabled = true
  showProfileError('')
  try {
    session.profile = await request('/profile', 'PUT', Object.fromEntries(new FormData(profileForm)))
    profileDialog.close()
    renderAccount()
    showNotice('프로필을 저장했어요.')
    await refresh()
  } catch (error) {
    if (profileDialog.open) showProfileError(error.message)
    else showNotice('프로필은 저장됐어요. 목록을 다시 불러와 주세요.')
  } finally {
    button.disabled = false
  }
})

loginButton.addEventListener('click', async () => {
  if (!session.signedIn) return window.location.assign('/auth/discord')
  loginButton.disabled = true
  try {
    await request('/session', 'DELETE')
    window.location.reload()
  } catch (error) {
    loginButton.disabled = false
    showNotice(error.message)
  }
})

claimButton.addEventListener('click', async () => {
  if (!window.confirm('이 브라우저에서 작성한 기존 교환글을 현재 Discord 계정으로 가져올까요?')) return
  claimButton.disabled = true
  try {
    const { moved } = await request('/trades/claim', 'POST', {})
    session.legacyCount = 0
    renderAccount()
    showNotice(moved + '개의 교환글을 가져왔어요.')
    await refresh()
  } catch (error) {
    showNotice(error.message)
  } finally {
    claimButton.disabled = false
  }
})

initInputs(filter, 'All')
initInputs(form, '선택')
filter.addEventListener('input', () => syncInputs(filter, find('#ingot-filter-total')))
filter.addEventListener('submit', event => {
  event.preventDefault()
  const amount = syncInputs(filter, find('#ingot-filter-total'))
  if (amount === null) return
  appliedFilters = { give: filter.elements.give.value, want: filter.elements.want.value, amount, sort: filter.elements.sort.value }
  loadPage(1)
})
filter.addEventListener('reset', () => queueMicrotask(() => {
  appliedFilters = emptyFilters
  syncInputs(filter, find('#ingot-filter-total'))
  loadPage(1)
}))

for (const tab of tabs) tab.addEventListener('click', () => {
  if (activeView !== tab.dataset.view) selectView(tab.dataset.view).catch(error => showNotice(error.message))
})
previousPage.addEventListener('click', () => loadPage(currentPage - 1, true))
nextPage.addEventListener('click', () => loadPage(currentPage + 1, true))
postButton.addEventListener('click', () => openForm())
find('#ingot-close').addEventListener('click', () => { if (!saving) dialog.close() })
dialog.addEventListener('cancel', event => { if (saving) event.preventDefault() })
dialog.addEventListener('close', () => {
  postButton.setAttribute('aria-expanded', 'false')
  postButton.focus()
})

form.addEventListener('input', () => {
  showFormError('')
  clearMatchWarning()
  syncInputs(form, find('#ingot-quantity'))
})
form.addEventListener('submit', async event => {
  event.preventDefault()
  if (saving) return
  if (scheduleStart !== seoulDay()) {
    initializeSchedule([...selectedSlots])
    showFormError('날짜가 바뀌어서 시간표를 갱신했어요. 선택한 시간을 확인해 주세요.')
    return
  }
  const data = draft()
  if (!JAVA_NAME_PATTERN.test(data.nickname) || !validPair(data.give, data.want) || !data.amount) {
    showFormError('Java 이름, 주괴와 수량을 확인해 주세요.')
    return
  }

  saving = submitButton.disabled = true
  try {
    if (!editingId) {
      const params = new URLSearchParams({ view: 'matches', give: data.give, want: data.want, amount: data.amount })
      const key = params.toString()
      if (checkedDraft !== key) {
        // This check is advisory: a compatible post never blocks creating a new listing.
        const matches = await request('/trades/page?' + params)
        const current = draft()
        if (JSON.stringify(current) !== JSON.stringify(data)) return
        if (matches.total) {
          showMatchWarning(matches, key)
          return
        }
      }
    }
    const payload = session.signedIn
      ? { give: data.give, want: data.want, amount: data.amount, availability: data.availability } : data
    await request(editingId ? '/trades/' + editingId : '/trades', editingId ? 'PUT' : 'POST', payload)
  } catch (error) {
    showFormError(error.message)
    return
  } finally {
    saving = submitButton.disabled = false
  }
  dialog.close()
  try {
    if (editingId) await refresh()
    else await selectView('mine')
    showNotice('교환글을 저장했어요.')
  } catch {
    showNotice('교환글은 저장됐어요. 목록을 불러오려면 페이지를 새로고침해 주세요.')
  }
})

results.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]')
  if (!button) return
  const trade = trades.find(post => post.id === button.dataset.id)
  if (!trade?.mine) return
  const menu = button.closest('.trade-menu')
  menu.open = false
  menu.querySelector('summary').focus()
  if (button.dataset.action === 'edit') {
    openForm(trade)
    return
  }
  if (!window.confirm('이 교환글을 삭제할까요?')) return
  button.disabled = true
  try {
    await request('/trades/' + trade.id, 'DELETE')
    await refresh()
    showNotice('교환글을 삭제했어요.')
  } catch (error) {
    button.disabled = false
    showNotice(error.message)
  }
})

document.addEventListener('click', event => {
  const menu = results.querySelector('.trade-menu[open]')
  if (menu && !menu.contains(event.target)) menu.open = false
})
results.addEventListener('keydown', event => {
  const menu = event.target.closest('.trade-menu[open]')
  if (event.key !== 'Escape' || !menu) return
  event.preventDefault()
  menu.open = false
  menu.querySelector('summary').focus()
})

new ResizeObserver(centerArrows).observe(results)
// Keep the page controls aligned when My posts uses the space normally taken by filters.
new ResizeObserver(() => {
  const height = filter.getBoundingClientRect().height + parseFloat(getComputedStyle(filter).marginBlockEnd)
  filter.parentElement.style.setProperty('--filter-space', height + 'px')
}).observe(filter)
document.fonts.ready.then(centerArrows)

async function start() {
  postButton.disabled = true
  try {
    session = await request('/session')
    renderAccount()
    const url = new URL(window.location.href)
    const loginStatus = url.searchParams.get('auth')
    if (loginStatus) {
      url.searchParams.delete('auth')
      window.history.replaceState(null, '', url)
      showNotice(loginStatus === 'cancelled' ? 'Discord 로그인을 취소했어요.' : 'Discord 로그인에 실패했어요. 다시 시도해 주세요.')
    }
    if (session.signedIn && !session.profile) openProfile()
    await refresh()
  } finally {
    postButton.disabled = false
  }
}

start().catch(error => showNotice(error.message))
