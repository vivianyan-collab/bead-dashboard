import { readDevice, updateDevice } from './storage.mjs';
import { appendIntent, colorsToReview, describe, draftDifferences, filterColors, groupPatterns, isLow, normalizeCode,
  finishPreview, finishReview, isFinishConflict, nextToSync, replaceFinish, waitingFor, withSnapshot,
  number, overlay, planSummary, reviewSummary, selectedItems, sortCodes, swatch, warningReason, yen } from './model.mjs';
import { assessPattern, parseLegend, readLegend } from './trial-model.mjs';

const $ = id => document.getElementById(id);
const dialog = $('sheet-dialog');
const contents = $('dashboard');
const view = { filter: 'all', query: '', section: 'plan', safety: new Set(),
  draftId: null, showColors: false, showReview: false };
const trial = { text: '', total: '', colorCount: '', name: '', size: '', photo: null, url: '',
  top: '65', bottom: '100', hints: '', started: false, busy: false, refresh: null };
let device = { connection: null, snapshot: null, queue: [] };
let busy = false;
let runningSync;
let refreshedAt = 0;
let clearing = false;
let submitting = false;
let connectionError = '';
let toastTimer;
const maxStockEstimate = 10_000_000;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function button(label, className, fn, disabled = false) {
  const element = node('button', className, label);
  element.type = 'button';
  element.disabled = disabled;
  element.addEventListener('click', fn);
  return element;
}

function box(title, id, extra = '') {
  const element = node('section', 'card ' + extra);
  if (id) element.id = id;
  const head = node('div', 'card-head');
  head.append(node('h2', '', title));
  element.append(head);
  return { element, head };
}

function actions(...buttons) {
  const result = node('div', 'actions');
  result.append(...buttons);
  return result;
}

function label(text, input) {
  const result = node('label', 'field');
  result.append(node('span', '', text), input);
  return result;
}

function input(type, value = '', name) {
  const el = node('input', type === 'number' ? 'input number-field' : 'input');
  el.type = type;
  el.value = value;
  if (name) el.name = name;
  if (type === 'number') {
    el.min = '0';
    el.inputMode = 'numeric';
    el.step = '1';
  }
  return el;
}

function badge(text, shade = '') { return node('span', 'tag ' + shade, text); }

function colorDot(color, large = false) {
  const sw = node('span', 'swatch' + (large ? ' large' : ''));
  sw.style.backgroundColor = swatch(color);
  sw.setAttribute('aria-hidden', 'true');
  return sw;
}

function stamp(value) {
  const d = new Date(value);
  if (isNaN(d)) return String(value || '—');
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(d);
}

function notice(message, undo) {
  const el = $('toast');
  el.replaceChildren(node('span', '', message));
  if (undo) el.append(button('撤销', 'toast-undo', undo));
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 8000 : 2900);
}

function offerPlanUndo(args, sourceId) {
  const name = args.patternDraft?.name || args.name;
  const destination = args.archived ? '已归档' :
    args.checked || args.mode === 'repeat' ? '已加入备拼计划' : '已移入心愿清单';
  const previous = args.previous || { checked: false, archived: true };
  notice(name + ' ' + destination, () => {
    void enqueue('setPlan', { mode: 'undoMove', name, sourceId, previous }, () => {
      if (args.mode === 'repeat') view.section = 'done';
      else if (args.previous) view.section = previous.archived ? 'archive' : previous.checked ? 'plan' : 'wish';
    });
  });
}

function showDialog(title, body) {
  $('dialog-title').textContent = title;
  $('dialog-body').replaceChildren(body);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

function start() {
  try {
    $('close-dialog').addEventListener('click', () => dialog.close());
    $('open-settings').addEventListener('click', openSettings);
    $('open-queue').addEventListener('click', openQueue);
    $('jump-search').addEventListener('click', () => jump('inventory', true));
    window.addEventListener('online', () => { void sync(); });
    window.addEventListener('offline', () => { connectionError = '网络暂不可用'; renderStatus(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void sync(); });
    setInterval(() => {
      const first = nextToSync(device);
      if (!document.hidden && first && !first.blocked && !first.needsSettings) void sync();
    }, 45000);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
    readDevice().then(saved => {
      device = saved;
      render();
      if (device.connection) void sync();
    }).catch(showStorageError);
  } catch (err) { showStorageError(err); }
}

function showStorageError() {
  contents.replaceChildren(node('p', 'card notice', '手机浏览器暂时无法保存数据。请在常用浏览器中打开并允许本地储存。'));
  $('sync-status').textContent = '本地存储不可用';
}

function renderStatus() {
  const n = device.queue.length;
  const status = $('sync-status');
  const blocked = device.queue.filter(op => op.blocked).length;
  const clock = device.snapshot ? (n ? '读取于 ' : '上次同步 ') + stamp(device.snapshot.updatedAt) : '尚未同步';
  const info = connectionError || (blocked && blocked < n ? blocked + ' 笔待复核' : '');
  status.textContent = busy ? '同步中…' : info ? clock + ' · ' + info : clock;
  $('queue-label').textContent = n ? (blocked === n ? '待复核' : '待同步') : '同步';
  $('queue-count').textContent = String(n);
  $('queue-count').hidden = !n;
  $('open-queue').setAttribute('aria-label', '查看同步记录，' + blocked + ' 笔待复核，' + (n - blocked) + ' 笔待同步');
}

function render() {
  renderStatus();
  const data = overlay(device.snapshot, device.queue);
  $('jump-search').hidden = !data;
  if (!data) {
    const { element } = box('连接豆仓', 'start');
    element.append(node('p', 'detail', '第一次连接成功后，这部手机可以离线查看上次同步的数据并保存操作。'),
      actions(button('连接设置', 'button primary', openSettings),
        button('立即同步', 'button secondary', () => void sync(), !device.connection || busy)));
    contents.replaceChildren(element);
    return;
  }
  const hadFocus = document.activeElement?.id === 'color-search';
  const caret = hadFocus ? document.activeElement.selectionStart : null;
  const review = colorsToReview(data.colors);
  const groups = groupPatterns(data.patterns);
  const panels = [];
  if (!data.features?.patternPlans) {
    panels.push(node('p', 'card notice', '同步新版豆仓后可使用再拼和撤销。若一直显示此提示，请更新 WebAppApi.gs 的部署版本。'));
  }
  if (review.length <= 4) view.showReview = false;
  if (review.length) panels.push(reviewCard(data, review));
  // 只有实际缺口才需要在核对卡之外另列采购清单。
  if (!review.length || data.proposal.mustBuy.length) panels.push(purchaseCard(data, review.length));
  panels.push(trialEntry(!review.length && !data.proposal.mustBuy.length),
    metricsCard(data, groups.ready.length));
  if (data.transit.length) panels.push(receivingCard(data));
  panels.push(inventoryCard(data), patternCard(data, groups));
  contents.replaceChildren(...panels);
  const search = $('color-search');
  if (hadFocus && search) {
    search.focus({ preventScroll: true });
    search.setSelectionRange(caret, caret);
  }
}

function reviewCard(data, review) {
  const { patterns, mustBuy } = data.proposal;
  const combined = !mustBuy.length;
  const title = combined ? reviewSummary(patterns, review) : '回家先核对';
  const { element, head } = box(title, 'review', 'review-card');
  if (!combined) head.append(badge(review.length + ' 色', 'warn'));
  if (review.length === 1) element.classList.add('single-review');
  for (const color of view.showReview ? review : review.slice(0, 4)) {
    const row = button('', 'review-row', color.pending ? openQueue : () => openCalibration(data, color, { review: true }));
    const quantity = color.counted ? '约 ' + number(color.stock) + ' 颗' : '未盘点';
    const reason = color.pending
      ? (color.reviewBlocked ? '同步有变化，请查看记录' : '已保存在手机，待同步后重算')
      : warningReason(color);
    const label = color.pending ? (color.reviewBlocked ? '看记录' : '待同步') : '去核对';
    row.setAttribute('aria-label', (color.pending ? '查看同步记录 ' : '核对 ') + color.code);
    const info = node('span', 'review-info');
    const amount = node('span', 'quantity mono', quantity);
    const hint = node('span', 'review-reason', reason);
    amount.id = 'review-qty-' + color.code;
    hint.id = 'review-hint-' + color.code;
    row.setAttribute('aria-describedby', amount.id + ' ' + hint.id);
    info.append(node('strong', 'code', color.code), amount, hint);
    const action = node('span', 'review-action', label);
    action.append(node('span', 'chevron', '›'));
    row.append(colorDot(color), info, action);
    element.append(row);
  }
  if (review.length > 4) element.append(button(view.showReview ? '收起' : '查看剩下 ' + (review.length - 4) + ' 色',
    'text-button', () => { view.showReview = !view.showReview; render(); }));
  if (combined) appendPurchaseOptions(element, data);
  return element;
}

function appendPurchaseOptions(card, data) {
  const details = [];
  if (data.proposal.safety.length) details.push(data.proposal.safety.length + ' 色可选备用');
  if (data.draft) details.push(data.draft.pendingPayment ? '付款待同步' : '查看已保存草稿');
  if (details.length) card.append(button(details.join(' · ') + ' ›', 'text-button purchase-options', () => openPurchase(data)));
}

const packsOf = items => items.reduce((sum, item) => sum + item.packs, 0);

function shippingLabel(data, packs) {
  const cents = Math.round(data.config.packPrice * packs * 100);
  const gap = Math.max(0, Math.round(data.config.freeShip * 100) - cents);
  if (packs === 0) return data.proposal.patterns + ' 张图纸纳入备料';
  return gap > 0 ? '距包邮差 ' + yen(gap / 100) + ' · 可再加入 1–2 张图' : '已达包邮门槛';
}

function purchaseCard(data, reviewCount) {
  const { mustBuy, safety, patterns } = data.proposal;
  const stale = device.queue.length || connectionError || !navigator.onLine;
  if (!mustBuy.length) {
    // 暂存期间只显示上次同步的备料结论。
    const conclusion = planSummary(device.queue.length ? device.snapshot : data, 0);
    const card = node('section', 'card plan-summary summary-' + (stale ? 'check' : conclusion.kind));
    card.id = 'purchase';
    const waiting = conclusion.kind === 'waiting' && data.transit.length;
    const empty = conclusion.kind === 'empty';
    const open = button('', 'entry-button', () => {
      if (waiting) jump('receiving');
      else showPatterns(empty ? 'wish' : 'plan');
    });
    const count = stale ? '上次同步 · ' + patterns + ' 张备拼' : patterns + ' 张备拼';
    open.append(node('span', 'summary-count', count), node('strong', '', conclusion.title), node('span', 'chevron', '›'));
    card.append(open);
    appendPurchaseOptions(card, data);
    return card;
  }
  const { element, head } = box(patterns + ' 张备拼 · 还需补买', 'purchase', 'purchase-card');
  const base = packsOf(mustBuy);
  if (reviewCount || stale) head.append(badge(stale ? '上次同步' : '暂估', 'warn'));
  element.append(node('p', 'purchase-total mono', base ? '必买 ' + base + ' 包 · ' + yen(base * data.config.packPrice) : '暂无必买'));
  if (safety.length) {
    const what = safety.length === 1 ? safety[0].code + ' 可加 1 包' : safety.length + ' 色各可加 1 包';
    const withReserve = base + safety.length;
    element.append(node('p', 'detail reserve-note', what + '当备用 · 共 ' + withReserve + ' 包 ' +
      yen(withReserve * data.config.packPrice)));
  }
  const foot = node('div', 'spread purchase-foot');
  foot.append(node('span', 'detail', shippingLabel(data, base)),
    button(mustBuy.length ? '看 ' + mustBuy.length + ' 色清单 ›' : '看采购明细 ›',
      'text-button', () => openPurchase(data)));
  element.append(foot);
  return element;
}

function purchaseRow(color, code, packs) {
  const row = node('div', 'purchase-line');
  row.append(colorDot(color), node('strong', 'code', code), node('span', 'mono', '× ' + packs + ' 包'));
  return row;
}

function openPurchase(data) {
  const content = node('div');
  const total = node('p', 'purchase-total mono');
  const shipping = node('p', 'detail');
  const colors = new Map(data.colors.map(color => [color.code, color]));
  const pendingDraft = device.queue.some(op => ['saveDraft', 'payDraft'].includes(op.action));
  const save = button(data.draft ? '用这份数量更新草稿' : '按这份清单保存草稿', 'button primary',
    () => openSaveDraft(data, selectedItems(data.proposal, view.safety)));
  const drawTotal = () => {
    const items = selectedItems(data.proposal, view.safety);
    const packs = packsOf(items);
    const amount = packs * data.config.packPrice;
    total.textContent = packs + ' 包 · ' + yen(amount);
    shipping.textContent = shippingLabel(data, packs) + (amount > data.config.budgetCap ? ' · 超出预算 ' + yen(data.config.budgetCap) : '');
    save.disabled = !items.length || pendingDraft;
  };
  drawTotal();
  content.append(total, shipping);
  if (device.queue.length || connectionError) content.append(node('p', 'notice timeout-note', '显示上次同步的采购数量'));
  content.append(node('h3', 'subheading', '必买色号'));
  for (const it of data.proposal.mustBuy.slice().sort(sortCodes)) content.append(purchaseRow(colors.get(it.code), it.code, it.packs));
  if (!data.proposal.mustBuy.length) content.append(node('p', 'detail', '当前没有硬缺口'));
  if (data.proposal.safety.length) content.append(node('h3', 'subheading', '可选加购'));
  for (const it of data.proposal.safety) {
    const row = node('label', 'option-line row-action');
    const check = input('checkbox');
    check.checked = view.safety.has(it.code);
    check.addEventListener('change', () => {
      if (check.checked) view.safety.add(it.code); else view.safety.delete(it.code);
      drawTotal();
    });
    const color = colors.get(it.code);
    const info = node('span');
    info.append(node('strong', '', it.code + ' · 加 1 包'),
      node('span', 'detail block', '图纸用量够，留掉豆备用还差 ' + number(it.gap) + ' 颗'));
    if (color && !color.transit) {
      info.append(node('span', 'detail block', '实物少于 ' + number(color.need) + ' 颗就得补。达到 ' +
        number(color.bufferedNeed) + ' 颗就够备用。'));
    }
    row.append(check, colorDot(color), info);
    content.append(row);
  }
  content.append(actions(save));
  if (data.draft) {
    const draft = data.draft;
    const summary = node('div', 'draft-row');
    const diffs = draftDifferences(data.proposal, draft);
    const heading = node('div', 'spread');
    heading.append(node('h3', '', '已保存草稿 · ' + packsOf(draft.items) + ' 包'),
      badge(draft.pendingPayment ? '付款待同步' : draft.pending ? '保存待同步' : '待付款'));
    summary.append(heading);
    if (diffs.length) {
      for (const item of diffs) {
        summary.append(node('p', 'detail', item.forReserve ?
          item.code + '：草稿含 1 包备用' : item.code + '：当前必买 ' + item.current + ' 包，草稿 ' + item.saved + ' 包'));
      }
    } else summary.append(node('p', 'detail', '与本轮必买数量一致'));
    summary.append(actions(button('确认已付款', 'button secondary', () => openPayment(data, draft),
      draft.pendingPayment || draft.blocked)));
    content.append(summary);
  }
  showDialog('逐色下单清单', content);
}

function openSaveDraft(data, items) {
  const total = items.reduce((sum, it) => sum + it.packs, 0);
  const content = node('div');
  content.append(node('p', 'detail', total + ' 包 · ' + yen(total * data.config.packPrice) +
    (data.draft ? '。保存后替换当前未付款草稿。' : '。付款后可以在这里登记实际购买。')));
  content.append(actions(button('保存这份草稿', 'button primary', () => void enqueue('saveDraft', {
    plan: data.proposal.version, drafts: data.draftVersion, packSize: data.config.packSize,
    safety: [...view.safety], items
  }))));
  showDialog('保存采购草稿', content);
}

function openPayment(data, draft) {
  const content = node('div');
  const inputs = [];
  content.append(node('p', 'detail', '核对这份草稿的实际购买包数。没有购买的颜色填 0。'));
  const rows = node('div');
  const addLine = (code, packs) => {
    const row = node('div', 'line order-line');
    const codeInput = input('text', code);
    codeInput.placeholder = '色号，例如 A9';
    codeInput.setAttribute('aria-label', '色号');
    codeInput.readOnly = Boolean(code);
    const amount = input('number', packs);
    amount.setAttribute('aria-label', code ? code + ' 实买包数' : '新增颜色实买包数');
    row.append(codeInput, amount);
    rows.append(row);
    inputs.push({ codeInput, amount });
  };
  draft.items.forEach(it => addLine(it.code, it.packs));
  content.append(rows, button('添加实买色号', 'text-button', () => addLine('', '')));
  content.append(actions(button('确认已付款并转在途', 'button primary', () => {
    const matched = new Set(data.colors.map(c => c.code));
    const items = inputs.map(it => ({ code: normalizeCode(it.codeInput.value), packs: Number(it.amount.value) }))
      .filter(it => it.code || it.packs);
    if (items.some(it => !matched.has(it.code) || !Number.isInteger(it.packs) || it.packs < 0) ||
        new Set(items.map(it => it.code)).size !== items.length || !items.some(it => it.packs > 0)) {
      return notice('请核对色号和包数，清单至少要有一包');
    }
    void enqueue('payDraft', {
      orderId: draft.id || '', sourceId: draft.localId || '', expected: draft.version || '', items
    });
  })));
  showDialog('核对已付款清单', content);
}

function metricsCard(data, readyCount) {
  const section = node('section', 'status-links');
  section.setAttribute('aria-label', '豆仓状态');
  const values = [
    ['在途待收', data.transit.length, '单', () => jump('receiving')],
    ['偏少／已空', data.colors.filter(isLow).length, '色', () => chooseColors('low')],
    ['单独可拼', readyCount, '张', () => showPatterns('ready')]
  ];
  for (const [title, value, unit, handler] of values) {
    if (value) section.append(button(title + ' ' + number(value) + ' ' + unit, 'chip', handler));
  }
  section.hidden = !section.children.length;
  return section;
}

function receivingCard(data) {
  const { element } = box('在途收货', 'receiving');
  for (const order of data.transit) {
    const row = node('div', 'line spread');
    const left = node('div');
    const pending = order.items.filter(it => it.status === '在途');
    left.append(node('h3', '', order.id),
      node('p', 'detail', pending.length + ' 色待收 · ' + (order.pendingReceipt ? '入库待同步' : order.created)));
    row.append(left, button(order.pendingReceipt && pending.length ? '登记下一批' : '核对收货', 'compact',
      () => openReceive(data, order), !pending.length || order.receiptBlocked));
    element.append(row);
  }
  return element;
}

function openReceive(data, order) {
  const content = node('div');
  content.append(node('p', 'detail', order.id + ' · 逐色填写这次实收的包数。未填的色号继续在途。'));
  const controls = [];
  for (const it of order.items.filter(x => x.status === '在途')) {
    const row = node('div', 'line order-line');
    const text = node('div');
    const remaining = Math.max(0, it.ordered - it.received);
    text.append(node('strong', '', it.code), node('p', 'detail', '待收 ' + number(remaining) + ' 颗'));
    const amount = input('number');
    amount.step = 'any';
    amount.inputMode = 'decimal';
    amount.placeholder = '包数';
    amount.setAttribute('aria-label', it.code + ' 本次实收包数');
    const close = input('checkbox');
    close.setAttribute('aria-label', it.code + ' 少发结清');
    const check = node('label', 'row-action detail');
    check.append(close, node('span', '', '少发结清'));
    text.append(check);
    row.append(text, amount);
    content.append(row);
    controls.push({ code: it.code, amount, close });
  }
  content.append(actions(button('全部收齐', 'button secondary', () => void enqueue('receive', {
    orderId: order.id, sourceId: order.receiptSource || '', expected: order.version,
    packSize: data.config.packSize, all: true, items: []
  })), button('提交本次实收', 'button primary', () => {
    if (controls.some(it => !it.amount.validity.valid)) return notice('请填写有效的实收包数');
    const rows = controls.map(x => ({ code: x.code, packs: Number(x.amount.value), short: x.close.checked }))
      .filter(it => it.packs > 0 || it.short);
    if (!rows.length) return notice('请填写实收包数或勾选少发结清');
    void enqueue('receive', {
      orderId: order.id, sourceId: order.receiptSource || '', expected: order.version,
      packSize: data.config.packSize, all: false, items: rows
    });
  })));
  showDialog('核对收货', content);
}

function jump(id, focus = false) {
  $(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (focus) $('color-search')?.focus({ preventScroll: true });
}

function chooseColors(filter) {
  view.filter = filter;
  view.query = '';
  render();
  jump('inventory');
}

function inventoryCard(data) {
  const { element } = box('随手查色与校准', 'inventory');
  const search = input('search', view.query);
  search.id = 'color-search';
  search.placeholder = data.colors.some(c => c.name) ? '搜色号、颜色名或色系' : '搜色号或色系，如 A9、黄橙系';
  search.setAttribute('aria-label', '查找色号');
  search.autocomplete = 'off';
  const list = node('div', 'color-list');
  const drawRows = () => {
    list.replaceChildren();
    if (!view.query.trim() && view.filter === 'all' && !view.showColors) return;
    const colors = filterColors(data.colors, view.filter, view.query);
    if (!colors.length) list.append(node('p', 'detail empty', '当前筛选下没有匹配色号'));
    for (const c of colors) {
      const row = button('', 'color-row', () => openCalibration(data, c));
      const label = node('span');
      label.append(node('strong', '', c.code));
      if (c.name || view.query) label.append(node('span', 'detail', '  ' + (c.name || c.family)));
      const right = node('span', 'right');
      if (c.pending || c.packs > 0 || isLow(c) || !c.counted) right.append(
        badge(c.pending ? '待同步' : c.packs > 0 ? '待买 ' + c.packs + ' 包' : c.tier || '待盘点', 'warn'));
      right.append(node('span', 'detail block mono', (c.counted ? '约 ' + number(c.stock) + ' 颗' : '未盘点') +
        (c.transit ? ' · 在途 ' + number(c.transit) : '')));
      row.append(colorDot(c), label, right);
      list.append(row);
    }
  };
  search.addEventListener('input', () => { view.query = search.value; drawRows(); });
  const filters = node('div', 'filters');
  const tabs = [['shortage', '待买 ' + data.proposal.mustBuy.length + ' 色'], ['low', '偏少或已空'],
    ['uncounted', '未盘点'], ['all', '全部 ' + data.colors.length + ' 色']];
  for (const [key, text] of tabs) {
    const el = button(text, 'chip', () => {
      view.filter = key;
      view.showColors = key === 'all' ? !view.showColors : false;
      for (const sibling of filters.children) sibling.setAttribute('aria-pressed', String(sibling === el && (key !== 'all' || view.showColors)));
      list.scrollTop = 0;
      drawRows();
    });
    el.setAttribute('aria-pressed', String(view.filter === key && (key !== 'all' || view.showColors)));
    filters.append(el);
  }
  drawRows();
  element.append(search, filters, list);
  return element;
}

function openCalibration(data, color, { review = false, returnToTrial = false } = {}) {
  if (color.pending) return notice('这色有操作待同步，可在同步记录里查看');
  const content = node('div');
  const reviewing = review && data.features?.review;
  const top = node('div', 'stat-line');
  top.append(colorDot(color, true), node('p', 'detail', (color.name || color.family) + ' · ' +
    (color.counted ? '当前约 ' + number(color.stock) + ' 颗' : '未盘点')));
  content.append(top);
  if (/^[⚠💡]/u.test(color.warning)) content.append(node('p', 'notice', color.warning.startsWith('⚠') ? warningReason(color) : color.warning));
  if (review && !reviewing) content.append(node('p', 'notice', '豆仓接口升级后，这里可以连同实物核对一起保存。'));
  const levels = node('div', 'levels');
  const save = (qty, level = '') => {
    const args = { code: color.code, expected: color.version, level };
    if (qty !== undefined) args.qty = qty;
    if (reviewing) Object.assign(args, { review: true, reviewVersion: color.reviewVersion });
    void enqueue('calibrate', args, returnToTrial ? openTrial : null);
  };
  if (reviewing && color.counted) content.append(actions(
    button('已核对，数量没变', 'button primary', () => save(undefined))));
  for (const level of ['双', '满', '半', '少', '空']) {
    const qty = data.config.levels[level];
    const el = button('', 'level', () => save(qty, level));
    el.append(node('strong', '', level), node('small', '', number(qty) + ' 颗'));
    levels.append(el);
  }
  content.append(levels);
  const exact = input('number', color.stock);
  exact.id = 'calibration-quantity';
  exact.max = String(maxStockEstimate);
  exact.required = true;
  const caption = node('label', 'detail', '盒内和余袋合计（颗）');
  caption.htmlFor = exact.id;
  const workingQty = () => exact.validity.valid ? exact.valueAsNumber : color.stock;
  const adjust = delta => {
    exact.value = String(Math.max(0, Math.min(maxStockEstimate, workingQty() + delta)));
    updateStepButtons();
  };
  const minus = button('−50', 'button secondary', () => adjust(-50));
  minus.setAttribute('aria-label', '减少 50 颗');
  const plus = button('+50', 'button secondary', () => adjust(50));
  plus.setAttribute('aria-label', '增加 50 颗');
  const updateStepButtons = () => {
    minus.disabled = workingQty() <= 0;
    plus.disabled = workingQty() >= maxStockEstimate;
  };
  exact.addEventListener('input', updateStepButtons);
  updateStepButtons();
  const stepper = node('div', 'quantity-stepper');
  stepper.append(minus, exact, plus);
  content.append(caption, stepper,
    actions(button(reviewing ? '更新估量并确认' : '应用估量', 'button primary', () => {
      if (!exact.reportValidity()) return notice('请填有效的整数颗数');
      save(exact.valueAsNumber);
    })));
  if (returnToTrial) content.append(button('返回试拼', 'text-button', openTrial));
  showDialog(color.code + (reviewing ? ' 实物核对' : ' 档位校准'), content);
}

function trialEntry(primary) {
  const element = node('section', 'card trial-entry' + (primary ? ' trial-first' : ''));
  element.id = 'try';
  const open = button('', 'entry-button', openTrial);
  open.append(node('span', 'try-icon', '＋'), node('strong', '', '传图看能不能拼'), node('span', 'chevron', '›'));
  element.append(open);
  return element;
}

function resetTrialPhoto(photo = null) {
  if (trial.url) URL.revokeObjectURL(trial.url);
  trial.photo = photo;
  trial.url = photo ? URL.createObjectURL(photo) : '';
}

function openTrial() {
  if (!device.snapshot) return notice('先同步豆仓，再测算这张图');
  const content = node('div', 'trial-form');
  const picker = input('file');
  picker.accept = 'image/*';
  picker.className = 'file-input';
  const fileLabel = label(trial.photo ? '换一张截图' : '选择图纸截图', picker);
  fileLabel.className = 'button secondary file-trigger';
  const photo = node('details', 'inline-details photo-details');
  const img = node('img', 'photo-preview');
  img.alt = '图纸截图';
  const area = node('div', 'crop-area');
  const frame = node('div', 'preview-frame');
  frame.append(img, area);
  const top = input('range', trial.top);
  const bottom = input('range', trial.bottom);
  top.min = '0'; top.max = '90';
  bottom.min = '10'; bottom.max = '100';
  const bounds = node('div', 'crop-controls');
  bounds.append(label('识别区上边', top), label('识别区下边', bottom));
  const hint = node('p', 'detail', trial.hints);
  hint.setAttribute('role', 'status');
  const paste = node('textarea', 'input legend-input');
  paste.value = trial.text;
  paste.rows = 3;
  paste.placeholder = 'H12 670\nE1 311';
  paste.autocapitalize = 'characters';
  paste.spellcheck = false;
  const total = input('number', trial.total);
  const counts = input('number', trial.colorCount);
  total.min = counts.min = '1';
  total.placeholder = counts.placeholder = '有标注时填';
  const metadata = node('div', 'trial-fields');
  metadata.append(label('图上总颗数', total), label('图上总色数', counts));
  const result = node('div', 'trial-result');
  result.setAttribute('aria-live', 'polite');
  const check = button('核对用量并测算', 'button primary', () => {
    trial.started = true;
    trial.refresh();
  });
  const recognize = button('识别选中的区域', 'button secondary', async () => {
    if (trial.busy || !trial.photo) return;
    trial.busy = true;
    const update = message => {
      trial.hints = message;
      if (dialog.open && $('dialog-title').textContent === '传图看能不能拼') {
        const status = dialog.querySelector('[data-ocr-status]');
        if (status) status.textContent = message;
      }
    };
    trial.reflect?.();
    update('正在准备图片识别…');
    try {
      const { recognizeLegend } = await import('./ocr.mjs');
      const extracted = await recognizeLegend(trial.photo, Number(trial.top), Number(trial.bottom), update);
      const available = new Set(device.snapshot.colors.map(color => color.code));
      const draft = readLegend(extracted, available);
      if (draft.lines) trial.text = draft.lines;
      trial.started = false;
      update(draft.lines ? (draft.toCheck.length ?
        '请核对 ' + draft.toCheck.slice(0, 4).join('、') + (draft.toCheck.length > 4 ? ' 等色' : '') + '，再对照图上总色数。' :
        draft.incomplete ? '有数字没能配对，请对照原图看明细是否完整。' : '已读出明细。确认色号和颗数后测算。') :
        '请框住图上的用量明细后重试，或手动填入色号和颗数。');
    } catch (_) {
      update('暂时没读到用量。可以重新选用量区域，或在下面直接填色号和颗数。');
    } finally {
      trial.busy = false;
      trial.reflect?.();
      trial.refresh?.();
    }
  }, trial.busy);
  hint.dataset.ocrStatus = '';
  const drawCrop = () => {
    trial.top = top.value;
    trial.bottom = bottom.value;
    area.style.top = trial.top + '%';
    area.style.height = (Number(trial.bottom) - Number(trial.top)) + '%';
    frame.style.setProperty('--crop-top', trial.top + '%');
    frame.style.setProperty('--crop-bottom', trial.bottom + '%');
  };
  top.addEventListener('input', () => {
    if (Number(top.value) + 5 > Number(bottom.value)) bottom.value = String(Number(top.value) + 5);
    drawCrop();
  });
  bottom.addEventListener('input', () => {
    if (Number(top.value) + 5 > Number(bottom.value)) top.value = String(Number(bottom.value) - 5);
    drawCrop();
  });
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) return notice('请选 20 MB 以下的图纸截图');
    resetTrialPhoto(file);
    if (fileLabel.firstElementChild) fileLabel.firstElementChild.textContent = '换一张截图';
    trial.text = trial.total = trial.colorCount = trial.name = trial.size = '';
    trial.started = false;
    total.value = counts.value = '';
    trial.hints = '把框对准图上标有色号和颗数的区域。';
    top.value = '65'; bottom.value = '100';
    drawCrop();
    photo.open = true;
    trial.reflect();
    trial.refresh();
  });
  const change = (key, field) => field.addEventListener('input', () => {
    trial[key] = field.value;
    trial.started = false;
    trial.refresh();
  });
  change('text', paste);
  change('total', total);
  change('colorCount', counts);
  trial.reflect = () => {
    photo.hidden = !trial.photo;
    if (trial.url && img.src !== trial.url) img.src = trial.url;
    paste.value = trial.text;
    picker.disabled = paste.disabled = check.disabled = recognize.disabled = trial.busy;
    hint.textContent = trial.hints;
  };
  trial.refresh = () => {
    result.replaceChildren();
    const data = overlay(device.snapshot, device.queue);
    if (!data) return;
    if (!trial.text.trim()) {
      if (trial.started) result.append(node('p', 'notice', '请先识别截图，或填入色号和颗数'));
      return;
    }
    const dataCodes = new Set(data.colors.map(color => color.code));
    const parsed = parseLegend(trial.text, dataCodes);
    const stats = parsed.items.length + ' 色 · ' + number(parsed.total) + ' 颗';
    result.append(node('p', 'detail', '明细合计 ' + stats));
    if (!trial.started) return;
    const problems = parsed.errors.slice();
    if (!parsed.items.length) problems.push('请先填入至少一个色号和颗数');
    if (trial.total && Number(trial.total) !== parsed.total) problems.push('合计颗数与图上的总颗数不一致');
    if (trial.colorCount && Number(trial.colorCount) !== parsed.items.length) problems.push('识别出的色数与图上标注的不一致');
    if (problems.length) {
      for (const problem of problems.slice(0, 4)) result.append(node('p', 'notice timeout-note', problem));
      if (problems.length > 4) result.append(node('p', 'detail', '还有 ' + (problems.length - 4) + ' 处需要核对'));
      return;
    }
    result.append(trialJudgement(data, parsed));
  };
  photo.append(node('summary', '', '查看截图和识别范围'), frame, bounds, recognize);
  if (trial.photo && !trial.text) photo.open = true;
  content.append(fileLabel, photo, hint, label('色号和颗数', paste), metadata, actions(check), result);
  drawCrop();
  trial.reflect();
  trial.refresh();
  showDialog('传图看能不能拼', content);
}

function trialJudgement(data, parsed) {
  const result = assessPattern(parsed.items, data.colors, data.config.tolerance ?? 100);
  const panel = node('div', 'judgement ' + (result.status === 'ready' ? 'judgement-ready' : ''));
  const headings = {
    ready: '现在能拼',
    transit: '到货后能拼',
    missing: (result.verify.length ? '至少还缺 ' : '还缺 ') + result.missing.length + ' 色',
    verify: '先核对 ' + result.verify.length + ' 色，就能判断'
  };
  const storedOnly = !navigator.onLine || connectionError || device.queue.length;
  panel.append(node('h3', '', (storedOnly ? '暂估 · ' : '') + headings[result.status]),
    node('p', 'detail', '按单张图纸用量 · 库存同步于 ' + stamp(data.updatedAt)));
  for (const it of [...result.missing, ...result.transit, ...result.verify]) {
    const detail = it.status === 'missing' ? '还差约 ' + number(it.gap) + ' 颗' :
      it.status === 'transit' ? '在途 ' + number(it.transit) + ' 颗' : it.color?.pending ? '待同步' : '需实物核对';
    const info = node('span', 'trial-color-info');
    info.append(node('strong', '', it.code + ' · ' + detail),
      node('span', 'detail block', '用 ' + number(it.qty) + ' 颗 · ' +
        (it.color?.counted ? '现货约 ' + number(it.stock) + ' 颗' : '库存未盘点')));
    const needsReview = it.status === 'verify' && it.color && !it.color.pending;
    const row = needsReview ? button('', 'trial-color trial-check',
      () => openCalibration(data, it.color, { review: true, returnToTrial: true })) : node('div', 'trial-color');
    row.append(colorDot(it.color), info);
    if (needsReview) row.append(node('span', 'chevron', '›'));
    panel.append(row);
  }
  if (data.features?.importPattern) {
    const save = node('details', 'inline-details');
    const name = input('text', trial.name);
    name.maxLength = 120;
    name.placeholder = '图纸名称';
    const size = input('text', trial.size);
    size.placeholder = '如 78×78';
    size.maxLength = 32;
    name.addEventListener('input', () => { trial.name = name.value; });
    size.addEventListener('input', () => { trial.size = size.value; });
    const submit = checked => {
      if (!trial.name.trim()) { name.focus(); return notice('给这张图纸起个名字'); }
      const patternDraft = {
        name: trial.name.trim(), size: trial.size.trim(), items: parsed.items,
        total: parsed.total, colorCount: parsed.items.length
      };
      void enqueue('setPlan', { checked, patternDraft }, () => {
        view.section = checked ? 'plan' : 'wish';
        resetTrialPhoto();
        trial.text = trial.total = trial.colorCount = trial.name = trial.size = trial.hints = '';
        trial.started = false;
      });
    };
    const choices = actions(button('加入备拼计划', 'button primary', () => submit(true)));
    if (data.features.patternPlans) choices.append(button('存入心愿清单', 'button secondary', () => submit(false)));
    save.append(node('summary', '', '保存图纸'), label('图纸名称', name), label('尺寸（选填）', size), choices);
    panel.append(save);
  }
  return panel;
}

function showPatterns(section) {
  view.section = section;
  render();
  jump('patterns');
}

function patternCard(data, groups) {
  const { element, head } = box('我的图纸', 'patterns');
  const section = view.section;
  if (section === 'archive' || section === 'ready') {
    head.append(button('返回图纸', 'text-button', () => showPatterns(section === 'archive' ? 'wish' : 'plan')));
    element.append(node('p', 'detail', section === 'archive' ? '已归档 · ' + groups.archive.length + ' 张' :
      '可单独拼 · 包含备拼计划和心愿清单'));
  } else {
    if (groups.archive.length) head.append(button('已归档 ' + groups.archive.length + ' ›', 'text-button',
      () => showPatterns('archive')));
    const tabs = node('div', 'pattern-tabs');
    for (const [key, name] of [['plan', '备拼计划'], ['wish', '心愿清单'], ['done', '已完工']]) {
      const tab = button('', 'pattern-tab', () => {
        view.section = key;
        render();
      });
      tab.append(node('span', '', name), node('span', 'tab-count', groups[key].length));
      tab.setAttribute('aria-pressed', String(key === section));
      tabs.append(tab);
    }
    element.append(tabs);
  }
  const patterns = groups[section];
  if (!patterns.length) {
    const empty = {
      plan: '暂时没有备拼图纸', wish: '还没有收藏图纸', done: '完成的图纸会留在这里',
      ready: '当前没有可单独拼的图纸', archive: '归档为空'
    };
    element.append(node('p', 'detail empty', empty[section]));
    if (section === 'plan' && groups.wish.length) {
      element.append(button('去心愿清单选图 ›', 'text-button', () => showPatterns('wish')));
    } else if (section === 'wish' || section === 'plan') {
      element.append(button('试拼一张图 ›', 'text-button', openTrial));
    }
  }
  const times = new Map();
  for (const item of groups.done) {
    if (item.recipe) times.set(item.recipe, (times.get(item.recipe) || 0) + 1);
  }
  for (const pattern of patterns) {
    const item = node('article', 'pattern-row');
    const info = node('div', 'pattern-info');
    const title = pattern.name || pattern.id;
    const meta = node('div', 'pattern-meta');
    if (pattern.state === '已完工') {
      meta.append(node('span', '', pattern.finishedAt ? pattern.finishedAt.slice(0, 10).replace(/-/g, '/') : '已完工'));
      if (times.get(pattern.recipe) > 1) meta.append(node('span', '', '共拼 ' + times.get(pattern.recipe) + ' 次'));
    } else {
      meta.append(patternStatus(pattern));
      if (pattern.size) meta.append(node('span', '', pattern.size));
    }
    meta.append(node('span', 'mono', number(pattern.total) + ' 颗'));
    info.append(node('h3', '', title), meta);
    const more = button('···', 'pattern-more', () => openPatternDetails(data, pattern));
    more.setAttribute('aria-label', title + ' 更多操作');
    item.append(info, patternAction(data, pattern), more);
    element.append(item);
  }
  return element;
}

function patternStatus(pattern) {
  const status = pattern.readiness || '';
  if (status.startsWith('单独可拼')) return badge('单独可拼', 'available');
  if (status.startsWith('到货后可拼')) return badge('等到货', 'waiting');
  if (status.startsWith('待盘点')) return badge('待核对', 'verify');
  if (status.startsWith('还需采购')) {
    const count = pattern.items.filter(it => it.status === '还需采购').length;
    return badge(count ? '缺 ' + count + ' 色' : '缺材料', 'warn');
  }
  return badge(pattern.pending ? '同步中' : '待核对', 'neutral');
}

function patternAction(data, pattern) {
  const done = pattern.state === '已完工';
  const pending = device.queue.find(op => op.args.patternId === pattern.id && isFinishConflict(op));
  if (pending && !done && pattern.checked) {
    return button('复核完工', 'pattern-action warning', () => void openRecovery(pending.id));
  }
  if (pattern.pending) return button(pattern.pendingLabel || '待同步', 'text-button', openQueue);
  if (done) return button('再拼一次', 'pattern-action', () => repeatPattern(pattern), !data.features?.patternPlans || !pattern.items.length);
  if (pattern.archived) return button('恢复', 'pattern-action', () => movePattern(pattern, false));
  if (pattern.checked) return button('完工', 'pattern-action finish-action', () => openFinish(data, pattern));
  return button('加入计划', 'pattern-action', () => movePattern(pattern, true));
}

function movePattern(pattern, checked, archived = false) {
  void enqueue('setPlan', {
    mode: 'move', patternId: pattern.id, expected: pattern.version, name: pattern.name, checked, archived,
    previous: { checked: pattern.checked, archived: Boolean(pattern.archived) }
  });
}

function repeatPattern(pattern) {
  const repeat = () => void enqueue('setPlan', {
    mode: 'repeat', patternId: pattern.id, expected: pattern.repeatVersion, name: pattern.name,
    confirmExtra: pattern.activeCopies > 0
  }, () => { view.section = 'plan'; });
  if (!pattern.activeCopies) return repeat();
  const content = node('div');
  content.append(node('p', 'notice', '《' + pattern.name + '》已有 ' + pattern.activeCopies +
    ' 份在备拼计划里。再加一份后，将按 ' + (pattern.activeCopies + 1) + ' 份计算用量。'),
    actions(button('查看计划', 'button secondary', () => { dialog.close(); showPatterns('plan'); }),
      button('再加一份', 'button primary', repeat)));
  showDialog('这张图已在计划中', content);
}

function openPatternDetails(data, pattern) {
  const content = node('div');
  const done = pattern.state === '已完工';
  const info = [pattern.id, pattern.size, number(pattern.total) + ' 颗'].filter(Boolean);
  content.append(node('p', 'detail', info.join(' · ')));
  if (done) {
    if (pattern.finishedAt) content.append(node('p', 'detail', pattern.finishedAt + ' 完工'));
  } else {
    content.append(node('p', 'detail', pattern.readiness));
    for (const item of pattern.items.filter(it => ['还需采购', '待盘点', '到货可拼'].includes(it.status))) {
      const row = node('div', 'line spread');
      row.append(node('strong', '', item.code), node('span', 'detail', item.status + ' · 用 ' + number(item.qty) + ' 颗'));
      content.append(row);
    }
  }
  if (pattern.pending) content.append(actions(button('查看同步记录', 'button secondary', openQueue)));
  else if (done) {
    if (pattern.undo) content.append(actions(button('撤销本次完工', 'button secondary', () => openUndoFinish(data, pattern))));
    else content.append(node('p', 'notice timeout-note', '这次完工缺少可核对的扣减记录，暂时无法自动撤销。'));
  } else if (pattern.checked) {
    content.append(actions(button('移回心愿清单', 'button secondary', () => movePattern(pattern, false)),
      button('标记完工', 'button primary', () => openFinish(data, pattern))));
  } else if (pattern.archived) {
    content.append(actions(button('恢复到心愿清单', 'button secondary', () => movePattern(pattern, false))));
  } else if (data.features?.patternPlans) {
    content.append(actions(button('归档图纸', 'button secondary', () => movePattern(pattern, false, true)),
      button('加入备拼计划', 'button primary', () => movePattern(pattern, true))));
  }
  if (pattern.items.length) {
    const details = node('details', 'inline-details');
    details.append(node('summary', '', '用量明细 · ' + pattern.items.length + ' 色'));
    const colors = new Map(data.colors.map(c => [c.code, c]));
    for (const item of pattern.items) {
      const line = node('div', 'purchase-line');
      if (colors.has(item.code)) line.append(colorDot(colors.get(item.code)));
      line.append(node('strong', '', item.code), node('span', 'mono', number(item.qty) + ' 颗'));
      details.append(line);
    }
    content.append(details);
  }
  showDialog(pattern.name || pattern.id, content);
}

function openUndoFinish(data, pattern) {
  const { undo } = pattern;
  const content = node('div');
  const inputs = new Map();
  const destination = undo.checked ? '备拼计划' : '心愿清单';
  content.append(node('h3', '', pattern.name), node('p', 'detail', pattern.finishedAt + ' 完工'),
    node('p', 'finish-summary', '移回' + destination + '，重新计算备料需求。'));
  if (pattern.activeCopies && undo.checked) {
    content.append(node('p', 'notice timeout-note', '计划里已有同款。撤销后将有 ' +
      (pattern.activeCopies + 1) + ' 份一起备料。'));
  }
  if (undo.automatic) content.append(node('p', 'detail', undo.automatic + ' 色将恢复到本次完工前的库存。'));
  if (undo.changed.length) {
    content.append(node('p', 'notice timeout-note', '以下 ' + undo.changed.length +
      ' 色后来有变动，或需复核原记录。请核对盒子和余袋，填写现在的合计颗数。'));
    const colors = new Map(data.colors.map(c => [c.code, c]));
    for (const code of undo.changed) {
      const color = colors.get(code);
      const field = input('number');
      field.required = true;
      field.max = String(maxStockEstimate);
      field.setAttribute('aria-label', code + ' 当前实物余量');
      const row = node('div', 'order-line restore-line line');
      const info = node('div');
      field.placeholder = '颗数';
      info.append(node('strong', '', code), node('p', 'detail', '账面约 ' + number(color.stock) + ' 颗'));
      row.append(info, button('用现值', 'compact', () => { field.value = color.stock; }), field);
      inputs.set(code, field);
      content.append(row);
    }
  }
  const submit = button('确认撤销完工', 'button primary', () => {
    const actual = {};
    for (const [code, field] of inputs) {
      if (!field.reportValidity()) return;
      actual[code] = field.valueAsNumber;
    }
    void enqueue('finish', {
      undo: true, patternId: pattern.id, name: pattern.name, expected: undo.version, actual
    }, () => { view.section = undo.checked ? 'plan' : 'wish'; });
  });
  content.append(actions(button('取消', 'button secondary', () => dialog.close()), submit));
  showDialog('撤销这次完工？', content);
}

async function openRecovery(id) {
  const loading = node('p', 'detail empty', '正在读取最新库存…');
  showDialog('重新确认完工', loading);
  // 刚更新完看板时直接复用读数。提交时仍由表格逐色校验版本。
  if (busy || connectionError || !navigator.onLine || Date.now() - refreshedAt > 20000) await sync();
  if (!dialog.open || !loading.isConnected) return;
  if (connectionError || !refreshedAt || !navigator.onLine) {
    openQueue('暂时读不到最新库存，原记录已保留。联网后再点「重新确认完工」。');
    return;
  }
  const index = device.queue.findIndex(op => op.id === id);
  const op = device.queue[index];
  if (!op || !isFinishConflict(op)) return openQueue();
  if (waitingFor(device, index)) return openQueue('请先处理前面有关联的记录。');
  const review = finishReview(device.snapshot, op);
  if (!review.pattern) return openQueue();
  openFinish(device.snapshot, review.pattern, op, review);
}

function changeNotes(changes) {
  const note = node('div', 'notice finish-changes');
  const lines = changes.map(change => node('p', '', change));
  note.append(...lines.slice(0, 3));
  if (lines.length > 3) {
    const more = node('details');
    more.append(node('summary', '', '另有 ' + (lines.length - 3) + ' 处变化'), ...lines.slice(3));
    note.append(more);
  }
  return note;
}

function openFinish(data, pattern, original, review) {
  const content = node('div');
  const preview = review?.preview || finishPreview(data, pattern);
  const overrides = original?.args.overrides || {};
  const loss = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 }).format(data.config.lossRate);
  const summary = node('p', 'finish-summary');
  summary.setAttribute('aria-live', 'polite');
  content.append(node('p', 'detail', pattern.name + ' · 默认损耗 ' + loss), summary);
  if (review) content.append(changeNotes(review.changes));

  const deductions = new Map();
  const recent = new Map();
  const colors = new Map(data.colors.map(color => [color.code, color]));
  const warning = node('p', 'notice');
  content.append(warning);
  for (const item of pattern.items) {
    deductions.set(item.code, (deductions.get(item.code) || 0) + Math.ceil(item.qty * (1 + data.config.lossRate)));
    if (item.recent && !recent.has(item.code)) recent.set(item.code, item.recent);
  }

  const controls = [];
  const breakdown = new Map();
  let acknowledge;
  if (review?.lost.length) {
    const without = review.lost.filter(code => deductions.has(code));
    const old = review.lost.map(code => code + ' ' + number(overrides[code]) + ' 颗').join('、');
    const removed = review.lost.length > without.length ? '已移出图纸的色号不扣减。' : '';
    content.append(node('p', 'notice timeout-note', '上次手填的余量无法沿用（' + old + '）。' + removed));
    if (without.length) {
      const explanation = node('label', 'row-action detail');
      acknowledge = input('checkbox');
      explanation.append(acknowledge, node('span', '', without.join('、') + ' 已超出近期校准范围。我确认这些颜色还需要按图扣减。'));
      content.append(explanation);
      content.append(node('p', 'detail', '如果已经按完工后的余量校准过，请先关闭，不要再次扣减。'));
    }
  }
  const exceptions = node('details', 'inline-details finish-exceptions');
  const exceptionTitle = node('summary', '', '按实物余量结账');
  const confirm = button('按图纸用量确认完工', 'button primary finish-confirm', () => {
    const selected = controls.filter(c => c.check.checked);
    const invalid = selected.find(c => c.amount.value === '' || !c.amount.validity.valid);
    if (invalid) {
      exceptions.open = true;
      invalid.amount.focus();
      return notice('请填写 ' + invalid.code + ' 完工后实物余量');
    }
    void enqueue('finish', {
      patternId: pattern.id, name: pattern.name, expected: pattern.finishVersion, planVersion: pattern.version,
      reviewed: [...recent.keys()],
      overrides: Object.fromEntries(selected.map(c => [c.code, c.amount.valueAsNumber]))
    }, null, preview, original);
  }, !pattern.items.length);
  const updateSummary = () => {
    const physical = new Set(controls.filter(c => c.check.checked).map(c => c.code));
    confirm.disabled = !pattern.items.length || Boolean(acknowledge && !acknowledge.checked);
    let qty = 0;
    const shortages = [];
    for (const [code, dose] of deductions) {
      if (physical.has(code)) continue;
      qty += dose;
      if (!colors.get(code)?.counted || colors.get(code).stock < dose) shortages.push(code);
    }
    warning.hidden = !shortages.length;
    warning.textContent = shortages.slice(0, 4).join('、') + (shortages.length > 4 ? ' 等 ' + shortages.length + ' 色' : '') +
      ' 账面余量不足或未盘点。请核实已拼完，库存最低扣到 0。';
    summary.textContent = '按图纸用量需扣 ' + number(qty) + ' 颗' +
      (physical.size ? ' · ' + physical.size + ' 色按实物余量结账' : '');
    exceptionTitle.textContent = '按实物余量结账' + (physical.size ? ' · 已选 ' + physical.size + ' 色' : '');
    confirm.textContent = shortages.length ? '已核实，确认完工' : physical.size ? '确认完工' : '按图纸用量确认完工';
    for (const part of controls) {
      if (part.result) part.result.textContent = physical.has(part.code) ? '按实物余量结账' :
        '扣 ' + number(deductions.get(part.code)) + ' 颗';
    }
  };

  acknowledge?.addEventListener('change', updateSummary);
  if (review) {
    const list = node('details', 'inline-details finish-breakdown');
    list.append(node('summary', '', '查看最新用量 · ' + deductions.size + ' 色'));
    for (const [code, dose] of deductions) {
      const color = colors.get(code);
      const row = node('div', 'finish-color detail');
      const before = color.counted ? '库存 ' + number(color.stock) + ' 颗' : '未盘点';
      const result = node('span', '', '扣 ' + number(dose) + ' 颗');
      breakdown.set(code, result);
      row.append(colorDot(color), node('strong', '', code), node('span', '', before), result);
      list.append(row);
    }
    content.append(list);
  }

  if (recent.size) {
    content.append(node('p', 'detail', recent.size + ' 色近期校准过。已经按拼完后的余量更新过的颜色，可以在下方单独处理。'));
    exceptions.append(exceptionTitle);
    const hasSaved = code => Object.hasOwn(overrides, code);
    if ([...recent.keys()].some(hasSaved)) {
      content.append(node('p', 'notice timeout-note', '已带入上次手填的余量，请核对后再确认。勾选的色号会直接记为所填数量。'));
      exceptions.open = true;
    }
    for (const [code, history] of [...recent].sort(([a], [b]) => Number(hasSaved(b)) - Number(hasSaved(a)))) {
      const current = colors.get(code);
      const part = node('div', 'line');
      const check = input('checkbox');
      const choice = node('label', 'row-action');
      choice.append(check, node('strong', '', code), node('span', 'detail', '用实物余量'));
      check.checked = hasSaved(code);
      const amount = input('number', check.checked ? overrides[code] : current?.counted ? current.stock : '');
      amount.max = String(maxStockEstimate);
      amount.required = true;
      const field = label('完工后实物余量（颗）', amount);
      amount.setAttribute('aria-label', code + ' 完工后实物余量');
      field.hidden = !check.checked;
      check.addEventListener('change', () => {
        field.hidden = !check.checked;
        updateSummary();
      });
      part.append(choice, node('p', 'detail', stamp(history.at) + ' 校准' +
        (history.qty == null ? '' : '为 ' + number(history.qty) + ' 颗')), field);
      if (original) part.append(node('p', 'detail', '当前库存 ' + number(current?.stock) + ' 颗 · 按图需扣 ' + number(deductions.get(code)) + ' 颗'));
      controls.push({ code, check, amount, result: breakdown.get(code) });
      exceptions.append(part);
    }
    content.append(exceptions);
  }
  if (!pattern.items.length) content.append(node('p', 'detail', '这张图纸暂无色号用量明细。'));
  updateSummary();
  content.append(actions(confirm));
  showDialog(original ? '重新确认完工' : '完工核销', content);
}

function normalizeUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('请输入 HTTPS 中转地址');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('请输入中转接口的完整地址');
  if (url.pathname === '/') url.pathname = '/api';
  return url.href;
}

function openSettings() {
  const form = node('form');
  const url = input('url', device.connection?.url || '', 'url');
  url.placeholder = 'https://你的中转地址/api';
  url.required = true;
  url.autocomplete = 'url';
  const key = input('password', '', 'key');
  key.autocomplete = 'off';
  key.placeholder = device.connection ? '留空沿用已保存口令' : '首次连接时输入';
  key.required = !device.connection;
  form.append(label('中转接口地址', url), label('访问口令', key));
  const submit = node('button', 'button primary', '保存并同步');
  submit.type = 'submit';
  form.append(actions(submit));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const connection = { url: normalizeUrl(url.value.trim()), key: key.value.trim() || device.connection?.key };
      if (!connection.key || connection.key.length < 32) throw new Error('请填入完整的访问口令');
      device = await updateDevice(current => {
        if (current.queue.length && current.connection?.url !== connection.url) throw new Error('地址变更前，请先结清当前队列');
        const same = current.connection?.url === connection.url;
        return {
          ...current, connection, snapshot: same ? current.snapshot : null,
          queue: current.queue.map(op => ({ ...op, needsSettings: false }))
        };
      });
      connectionError = '';
      dialog.close();
      render();
      void sync();
    } catch (err) { notice(err.message); }
    finally { submit.disabled = false; }
  });
  showDialog('连接设置', form);
}

function openQueue(message) {
  const body = node('div');
  const meta = node('div', 'spread queue-meta detail');
  meta.append(node('span', '', device.snapshot ? '上次读取豆仓 ' + stamp(device.snapshot.updatedAt) : '尚未同步'),
    node('span', '', 'V3.2'));
  body.append(meta);
  if (typeof message === 'string' || connectionError) body.append(node('p', 'notice', typeof message === 'string' ? message : connectionError));
  for (const [index, op] of device.queue.entries()) {
    const row = node('div', 'line sync-item');
    const prior = waitingFor(device, index);
    const review = isFinishConflict(op) ? finishReview(device.snapshot, op) : null;
    const label = op.blocked ? '待复核' : prior ? '等待前一笔' : '待同步';
    const head = node('div', 'spread');
    head.append(node('h3', '', describe(op)), badge(label, op.blocked ? 'warn' : ''));
    row.append(head);
    const changes = review?.changes;
    const reason = prior ? '等「' + describe(prior) + '」处理后再同步。' : review ?
      (review.reason || (op.preview && changes ? changes[0] + (changes.length > 1 ? '，另有 ' + (changes.length - 1) + ' 处变化' : '') :
        '完工时的记录与豆仓有差异，请核对最新用量。')) :
      (op.message || '已存到这部手机 · ' + stamp(op.created));
    row.append(node('p', op.blocked ? 'notice' : 'detail', reason));
    const dependent = device.queue.some(x => x.args.sourceId === op.id || x.args.afterId === op.id);
    const commands = node('div', 'queue-buttons');
    if (review?.pattern && !prior) {
      commands.append(button('重新确认完工', 'button primary', () => void openRecovery(op.id)));
    }
    commands.append(button('移除这笔', 'text-button', () => {
      if (window.confirm('从这部手机移除「' + describe(op) + '」？未提交的修改将丢失，已入账的内容会保留。')) void discard(op.id);
    }, dependent || clearing || busy));
    row.append(commands);
    body.append(row);
  }
  if (!device.queue.length) body.append(node('p', 'detail empty', '当前没有待同步操作'));
  const blocked = device.queue.some(op => op.blocked);
  const refreshOnly = blocked && !nextToSync(device);
  const syncButton = button(busy ? '正在同步…' : refreshOnly ? '刷新豆仓数据' : '立即同步',
    blocked ? 'button secondary' : 'button primary', () => {
      void sync();
      openQueue();
    }, busy);
  const footer = actions(syncButton);
  if (device.queue.length > 1) {
    footer.append(button('清空待同步', 'text-button queue-clear', async () => {
      if (clearing || !window.confirm('清空本机待同步操作？已入账的记录会保留。')) return;
      clearing = true;
      try {
        for (const op of device.queue.slice().reverse()) {
          if (!await discard(op.id, false)) return;
        }
      } finally {
        clearing = false;
        if (dialog.open) openQueue();
      }
      void sync();
    }, busy));
  }
  body.append(footer);
  showDialog('同步记录', body);
}

async function discard(id, refresh = true) {
  const entry = device.queue.find(op => op.id === id);
  if (!entry) return true;
  try {
    // 接口曾收到过的请求使用服务端取消凭据，防止超时的写入晚到。
    const current = await readDevice();
    const actual = current.queue.find(op => op.id === id);
    if (!actual) return true;
    if (current.queue.some(op => op.args.sourceId === id || op.args.afterId === id)) {
      throw new Error('先处理依赖这笔操作的后续记录');
    }
    if (actual.attempted) {
      const result = await send(current.connection, { action: 'cancel', id, book: actual.book });
      notice(result.message);
    }
    device = await updateDevice(saved => {
      const fresh = saved.queue.find(op => op.id === id);
      if (fresh?.attempted && !actual.attempted) throw new Error('这笔操作正在同步，刷新后再确认');
      if (saved.queue.some(op => op.args.sourceId === id || op.args.afterId === id)) throw new Error('先处理依赖这笔操作的后续记录');
      return { ...saved, queue: saved.queue.filter(op => op.id !== id) };
    });
    render();
    if (refresh) {
      if (dialog.open) openQueue();
      void sync();
    }
    return true;
  } catch (err) {
    if (dialog.open) openQueue(err.message);
    else notice(err.message);
    return false;
  }
}

async function enqueue(action, args, afterSave, preview, original) {
  if (submitting) return;
  submitting = true;
  try {
    const queueId = crypto.randomUUID();
    device = await updateDevice(current => original ? replaceFinish(current, original, args, preview) :
      appendIntent(current, action, args, queueId, undefined, preview));
    if (dialog.open) dialog.close();
    if (action === 'setPlan' && args.mode === 'undoMove') {
      notice(device.queue.some(op => op.id === queueId) ? '正在撤销计划操作' : '已撤销计划操作');
    } else if (action === 'setPlan' && device.snapshot.features?.patternPlans) {
      offerPlanUndo(args, queueId);
    } else notice('已保存在手机 · 待同步');
    if (afterSave) afterSave();
    render();
    void sync();
  } catch (err) {
    if (original && dialog.open) openQueue(err.message || '暂时无法保存，请重试');
    else notice(err.message || '暂时无法保存，请重试');
    render();
  } finally { submitting = false; }
}

async function send(connection, message) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 29000);
  try {
    const response = await fetch(connection.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + connection.key },
      body: JSON.stringify(message),
      credentials: 'omit', cache: 'no-store', signal: controller.signal
    });
    const result = await response.json();
    if (!response.ok || result?.ok !== true) {
      const err = new Error(result?.message || '豆仓尚未确认这次请求');
      err.code = result?.code;
      throw err;
    }
    return result.data;
  } catch (err) {
    if (typeof err.code === 'string') throw err;
    if (err.name === 'AbortError') throw new Error('未收到豆仓回复，已保留记录，请稍后同步');
    throw new Error('暂时连不上豆仓');
  } finally { clearTimeout(timer); }
}

const permanent = new Set(['CONFLICT', 'INVALID', 'CANCELED']);
const settingsError = new Set(['AUTH', 'ORIGIN', 'RELAY_AUTH', 'SETUP']);

function sync() {
  if (!runningSync) runningSync = syncCycle().finally(() => { runningSync = null; });
  return runningSync;
}

async function syncCycle() {
  if (busy || clearing) return;
  if (!navigator.onLine) {
    connectionError = '网络暂不可用';
    renderStatus();
    return;
  }
  busy = true;
  renderStatus();
  const cycle = async () => {
    try {
      device = await readDevice();
      if (!device.connection) return;
      const connection = device.connection;
      let lastMessage = '';
      while (nextToSync(device) && !clearing) {
        let op;
        // 在同一次存储操作里重新选取并标记，避免多个窗口覆盖新预览。
        device = await updateDevice(current => {
          if (current.connection?.url !== connection.url || current.connection?.key !== connection.key) {
            throw new Error('连接信息已更改，请重新同步');
          }
          op = nextToSync(current);
          if (!op) return current;
          if (op.book !== current.snapshot?.book) throw new Error('连接的豆仓与待同步记录不一致');
          return { ...current, queue: current.queue.map(x => x.id === op.id ? { ...x, attempted: true } : x) };
        });
        if (!op) break;
        const matches = entry => entry.id === op.id && entry.revision === op.revision;
        let result;
        try {
          refreshedAt = 0;
          result = await send(connection, { action: op.action, id: op.id, book: op.book, args: op.args });
        } catch (err) {
          device = await updateDevice(current => ({
            ...current,
            queue: current.queue.map(entry => matches(entry) ? {
              ...entry, blocked: permanent.has(err.code), needsSettings: settingsError.has(err.code), message: err.message,
              errorCode: err.code, checkExpiry: !!op.preview && err.code === 'CONFLICT' && !op.autoUpdated
            } : entry)
          }));
          connectionError = err.message;
          if (!permanent.has(err.code)) return;
          // 只有明确拒绝才允许其他独立请求通过。超时或网络异常仍按原编号、原顺序重试。
          continue;
        }
        lastMessage = result.message;
        device = await updateDevice(current => ({ ...current, queue: current.queue.filter(entry => !matches(entry)) }));
      }

      const snapshot = await send(connection, { action: 'dashboard' });
      if (!snapshot?.book || !Array.isArray(snapshot.colors)) throw new Error('豆仓返回的数据格式有误');
      device = await updateDevice(current => {
        if (current.connection?.url !== connection.url || current.connection?.key !== connection.key) return current;
        return withSnapshot(current, snapshot);
      });
      refreshedAt = Date.now();
      connectionError = '';
      const savedDraft = snapshot.drafts.at(-1);
      const draftId = savedDraft?.id || null;
      if (view.draftId !== draftId) {
        view.draftId = draftId;
        view.safety = new Set(savedDraft?.items.filter(it => it.packs === 1 &&
          snapshot.proposal.safety.some(safety => safety.code === it.code)).map(it => it.code));
      }
      view.safety = new Set([...view.safety].filter(code => snapshot.proposal.safety.some(it => it.code === code)));
      if (lastMessage && !connectionError && ($('toast').hidden || !$('toast').querySelector('.toast-undo'))) notice(lastMessage);
    } catch (err) { connectionError = err.message; }
  };
  try {
    if (navigator.locks?.request) await navigator.locks.request('beanbox-sync', cycle);
    else await cycle();
  } finally {
    busy = false;
    render();
    if (dialog.open && $('dialog-title').textContent === '同步记录') openQueue();
    if (dialog.open && $('dialog-title').textContent === '传图看能不能拼') trial.refresh?.();
    if (!clearing && !connectionError && nextToSync(device)) {
      setTimeout(() => { void sync(); }, 300);
    }
  }
}

start();
