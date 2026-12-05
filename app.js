import {
  JAVA_NAME_PATTERN, MINERALS, SET_SIZE, normalizeDisplayName, totalPieces, validPair,
} from './trade-rules.mjs'

const find = selector => document.querySelector(selector)
const filter = find('#ingot-filter')
const form = find('#ingot-new')
const dialog = find('#ingot-compose')
const postButton = find('#ingot-open')
const submitButton = find('#ingot-submit')
const loginButton = find('#ingot-auth')
const profileButton = find('#ingot-profile-open')
const profileDialog = find('#ingot-profile')
const profileForm = find('#ingot-profile-form')
const claimButton = find('#ingot-claim')
const results = find('#ingot-results')
const tabs = [...document.querySelectorAll('[data-view]')]
const spriteClasses = ['corum', 'lifton', 'serent']
const numberFormat = new Intl.NumberFormat('en-US')
const emptyFilters = { give: '', want: '', amount: 0 }

let trades = []
let activeView = 'all'
let appliedFilters = emptyFilters
let editingId = null
let saving = false
let noticeTimer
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

function visibleTrades() {
  if (activeView === 'mine') return trades.filter(trade => trade.mine)

  // Search and display are both in the author's order: offering, then looking for.
  const { give, want, amount } = appliedFilters
  return trades.filter(trade => !trade.mine
    && (!give || trade.give === give)
    && (!want || trade.want === want)
    && (!amount || trade.amount === amount))
}

function ore(mineral, label) {
  const badge = node('span', 'ore ' + spriteClasses[MINERALS.indexOf(mineral)], mineral)
  badge.setAttribute('aria-label', label + ': ' + mineral)
  return badge
}

function tradeRow(trade) {
  const row = node('li', 'trade')
  const quantity = node('div', 'qty', quantityLabel(trade.amount))
  if (trade.amount >= SET_SIZE) {
    quantity.append(node('small', 'total', 'Total ' + numberFormat.format(trade.amount)))
  }

  const author = node('div', 'author')
  author.append(node('span', 'author-name', trade.displayName || trade.nickname))
  if (trade.mine) {
    const menu = node('details', 'trade-menu')
    // Sharing a name lets the browser keep only one row menu open at a time.
    menu.setAttribute('name', 'trade-actions')
    const toggle = node('summary', 'trade-menu-toggle', '⋮')
    toggle.setAttribute('aria-label', '교환글 작업')
    const actions = node('div', 'trade-actions')
    for (const [action, label] of [['edit', '수정'], ['cancel', '등록 취소']]) {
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
  row.append(ore(trade.give, 'Offering'), ore(trade.want, 'Looking for'), quantity, author, arrow)
  return row
}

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
  const shown = visibleTrades()
  find('#ingot-count').textContent = shown.length
  find('#ingot-columns').hidden = shown.length === 0
  results.replaceChildren(...shown.map(tradeRow))
  if (!shown.length) {
    results.append(node('li', 'empty', activeView === 'mine'
      ? '아직 작성한 교환글이 없어요.' : '조건에 맞는 교환글이 없어요.'))
  }
  centerArrows()
}

async function refresh() {
  trades = await request('/trades')
  render()
}

function renderAccount() {
  loginButton.disabled = !session.enabled
  loginButton.title = session.enabled ? '' : 'Discord 로그인 설정이 필요해요.'
  loginButton.textContent = session.signedIn ? 'Log out' : 'Log in'
  profileButton.hidden = !session.signedIn
  claimButton.hidden = activeView !== 'mine' || !session.profile || !session.legacyCount
  claimButton.textContent = '이전 교환글 가져오기 (' + session.legacyCount + ')'
  const guestNames = find('#ingot-guest-names')
  guestNames.hidden = guestNames.disabled = session.signedIn
}

function selectView(view) {
  activeView = view
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.view === view))
  filter.hidden = view === 'mine'
  find('#ingot-list-label').textContent = view === 'mine' ? '내 교환글' : '교환글'
  renderAccount()
  render()
}

function showFormError(text) {
  const error = find('#ingot-error')
  error.textContent = text
  error.hidden = !text
}

function draft() {
  const amount = syncInputs(form, find('#ingot-quantity'))
  const { give, want } = form.elements
  const { nickname, displayName } = session.profile ?? Object.fromEntries(new FormData(form))
  const author = normalizeDisplayName(displayName)
  return { nickname, displayName: author, give: give.value, want: want.value, amount }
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
  submitButton.textContent = trade ? '저장' : '등록'
  showFormError('')
  syncInputs(form, find('#ingot-quantity'))
  postButton.setAttribute('aria-expanded', 'true')
  dialog.showModal()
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
  appliedFilters = { give: filter.elements.give.value, want: filter.elements.want.value, amount }
  render()
})
filter.addEventListener('reset', () => queueMicrotask(() => {
  appliedFilters = emptyFilters
  syncInputs(filter, find('#ingot-filter-total'))
  render()
}))

for (const tab of tabs) tab.addEventListener('click', () => selectView(tab.dataset.view))
postButton.addEventListener('click', () => openForm())
find('#ingot-close').addEventListener('click', () => { if (!saving) dialog.close() })
dialog.addEventListener('cancel', event => { if (saving) event.preventDefault() })
dialog.addEventListener('close', () => {
  postButton.setAttribute('aria-expanded', 'false')
  postButton.focus()
})

form.addEventListener('input', () => {
  showFormError('')
  syncInputs(form, find('#ingot-quantity'))
})
form.addEventListener('submit', async event => {
  event.preventDefault()
  if (saving) return
  const data = draft()
  if (!JAVA_NAME_PATTERN.test(data.nickname) || !validPair(data.give, data.want) || !data.amount) {
    showFormError('Java 이름, 주괴와 수량을 확인해 주세요.')
    return
  }

  saving = submitButton.disabled = true
  try {
    const payload = session.signedIn ? { give: data.give, want: data.want, amount: data.amount } : data
    await request(editingId ? '/trades/' + editingId : '/trades', editingId ? 'PUT' : 'POST', payload)
  } catch (error) {
    showFormError(error.message)
    return
  } finally {
    saving = submitButton.disabled = false
  }
  dialog.close()
  selectView('mine')
  try {
    await refresh()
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
  if (!window.confirm('이 교환글을 취소할까요?')) return
  button.disabled = true
  try {
    await request('/trades/' + trade.id, 'DELETE')
    trades = trades.filter(post => post.id !== trade.id)
    render()
    showNotice('교환글을 취소했어요.')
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
