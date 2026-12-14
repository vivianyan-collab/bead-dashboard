import { readDevice, updateDevice } from './storage.mjs';
import { appendIntent, describe, filterColors, isLow, number, overlay, purchaseText, selectedItems, swatch, yen } from './model.mjs';

const $ = id => document.getElementById(id);
const dialog = $('sheet-dialog');
const contents = $('dashboard');
const view = { filter: 'all', query: '', done: false, readyOnly: false, safety: new Set() };
let device = { connection: null, snapshot: null, queue: [] };
let busy = false;
let clearing = false;
let submitting = false;
let connectionError = '';
let toastTimer;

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

function notice(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2900);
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
      const first = device.queue[0];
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
  const clock = device.snapshot ? '上次同步 ' + stamp(device.snapshot.updatedAt) : '尚未同步';
  status.textContent = busy ? '正在同步…' : connectionError ? clock + ' · ' + connectionError : clock;
  $('queue-count').textContent = String(n);
  $('open-queue').setAttribute('aria-label', '查看同步记录，' + n + ' 条待同步');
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
  const panels = [purchaseCard(data), metricsCard(data)];
  if (data.transit.length) panels.push(receivingCard(data));
  panels.push(inventoryCard(data), patternCard(data));
  contents.replaceChildren(...panels);
  const search = $('color-search');
  if (hadFocus && search) {
    search.focus({ preventScroll: true });
    search.setSelectionRange(caret, caret);
  }
}

function purchaseCard(data) {
  const { element, head } = box('本轮采购结论', 'purchase', 'hero');
  head.append(badge(view.safety.size ? '含所选安全余量' : '必买清单'));
  const items = selectedItems(data.proposal, view.safety);
  const packs = items.reduce((sum, it) => sum + it.packs, 0);
  const cents = Math.round(data.config.packPrice * packs * 100);
  const gap = Math.max(0, Math.round(data.config.freeShip * 100) - cents);
  const metrics = node('div', 'metrics');
  const total = node('div');
  total.append(node('strong', 'big-num mono', number(packs)), node('span', 'unit', '包'));
  metrics.append(total, node('strong', 'amount mono', yen(cents / 100)));
  const progress = node('progress', 'progress');
  progress.max = Math.max(1, data.config.freeShip);
  progress.value = Math.min(cents / 100, progress.max);
  progress.setAttribute('aria-label', '包邮进度');
  const waiting = data.colors.filter(color => color.need > color.stock && color.transit > 0 && color.packs === 0).length;
  const shipping = packs === 0 ? '本轮无需采购' + (waiting ? '，还有 ' + waiting + ' 色待到货' : '') : gap > 0
    ? '距 ' + yen(data.config.freeShip) + ' 包邮还差 ' + yen(gap / 100)
    : '已达 ' + yen(data.config.freeShip) + ' 包邮门槛';
  element.append(metrics, progress,
    node('p', 'detail', shipping + ' · ' + data.proposal.patterns + ' 张图纸纳入备料'));
  if (cents / 100 > data.config.budgetCap) element.append(node('p', 'notice timeout-note', '预计超出单次预算 ' + yen(data.config.budgetCap)));
  if (device.queue.length || connectionError) {
    element.append(node('p', 'notice timeout-note', '此清单来自上次同步。待同步的变更入账后，Sheet 会重新计算。'));
  }
  if (data.proposal.safety.length) {
    const options = node('details', 'inline-details');
    const summary = node('summary', '', '仅差安全余量 · ' + data.proposal.safety.length + ' 色可选');
    options.append(summary);
    if (view.safety.size) options.open = true;
    for (const it of data.proposal.safety) {
      const el = node('label', 'row-action');
      const check = input('checkbox');
      check.checked = view.safety.has(it.code);
      check.addEventListener('change', () => {
        if (check.checked) view.safety.add(it.code); else view.safety.delete(it.code);
        const next = purchaseCard(data);
        next.querySelector('details').open = true;
        element.replaceWith(next);
      });
      el.append(check, node('span', '', it.code + ' · 预留少 ' + number(it.gap) + ' 颗 · 加 1 包'));
      options.append(el);
    }
    element.append(options);
  }
  const pendingDraft = device.queue.some(op => ['saveDraft', 'payDraft'].includes(op.action));
  element.append(actions(
    button('复制本轮清单', 'button primary', () => void copyItems(items, data.config.packSize), !items.length),
    button(data.draft ? '更新采购草稿' : '保存采购草稿', 'button secondary',
      () => openSaveDraft(data, items), !items.length || pendingDraft)
  ));
  if (data.draft) {
    const draft = data.draft;
    const summary = node('div', 'draft-row');
    const header = node('div', 'spread');
    const packs = draft.items.reduce((sum, it) => sum + it.packs, 0);
    header.append(node('h3', '', '采购草稿 · ' + packs + ' 包'),
      badge(draft.pendingPayment ? '付款待同步' : draft.pending ? '保存待同步' : '已保存', draft.pending ? 'warn' : ''));
    summary.append(header, node('p', 'detail', draft.id || '这份清单已保存在本机'),
      actions(button('复制草稿清单', 'button secondary', () => void copyItems(draft.items, draft.packSize || data.config.packSize)),
        button('确认已付款', 'button subtle', () => openPayment(data, draft), draft.pendingPayment || draft.blocked)));
    element.append(summary);
  }
  return element;
}

function openSaveDraft(data, items) {
  const total = items.reduce((sum, it) => sum + it.packs, 0);
  const content = node('div');
  content.append(node('p', 'detail', total + ' 包 · ' + yen(total * data.config.packPrice) +
    (data.draft ? '。保存后替换当前未付款草稿。' : '。保存这份清单后可以复制并确认付款。')));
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
    const items = inputs.map(it => ({ code: it.codeInput.value.trim().toUpperCase(), packs: Number(it.amount.value) }))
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

function metricsCard(data) {
  const section = node('section', 'kpis');
  section.setAttribute('aria-label', '豆仓状态');
  const values = [
    ['缺口待买', data.proposal.mustBuy.length, '色', 'urgent', () => chooseColors('shortage')],
    ['在途待收', data.transit.length, '单', '', () => data.transit.length ? jump('receiving') : notice('当前没有在途订单')],
    ['偏少／已空', data.colors.filter(isLow).length, '色', 'urgent', () => chooseColors('low')],
    ['单独可拼', data.patterns.filter(p => p.state === '待制作' && p.readiness.startsWith('单独可拼')).length,
      '张', 'ready', () => { view.done = false; view.readyOnly = true; render(); jump('patterns'); }]
  ];
  for (const [title, value, unit, style, handler] of values) {
    const el = button('', 'kpi' + (style ? ' kpi-' + style : ''), handler);
    el.append(node('strong', '', number(value) + ' ' + unit), node('span', 'muted', title));
    section.append(el);
  }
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
    const colors = filterColors(data.colors, view.filter, view.query);
    list.replaceChildren();
    if (!colors.length) list.append(node('p', 'detail empty', '当前筛选下没有匹配色号'));
    for (const c of colors) {
      const row = button('', 'color-row', () => openCalibration(data, c));
      const label = node('span');
      label.append(node('strong', '', c.code), node('span', 'detail', '  ' + (c.name || c.family)));
      const right = node('span', 'right');
      right.append(badge(c.pending ? '校准待同步' : c.packs > 0 ? '待买 ' + c.packs + ' 包' : c.tier || '待盘点',
        !c.pending && (isLow(c) || c.packs > 0) ? 'warn' : 'neutral'),
        node('span', 'detail', (c.counted ? '约 ' + number(c.stock) + ' 颗' : '暂未盘点') +
          (c.transit ? ' · 在途 ' + number(c.transit) : '')));
      right.lastChild.style.display = 'block';
      row.append(colorDot(c), label, right);
      list.append(row);
    }
  };
  search.addEventListener('input', () => { view.query = search.value; drawRows(); });
  const filters = node('div', 'filters');
  const tabs = [['shortage', '缺口待买'], ['low', '偏少或已空'], ['uncounted', '未盘点'], ['all', '全部']];
  for (const [key, text] of tabs) {
    const el = button(text, 'chip', () => {
      view.filter = key;
      for (const sibling of filters.children) sibling.setAttribute('aria-pressed', String(sibling === el));
      list.scrollTop = 0;
      drawRows();
    });
    el.setAttribute('aria-pressed', String(view.filter === key));
    filters.append(el);
  }
  drawRows();
  element.append(search, filters, list);
  return element;
}

function openCalibration(data, color) {
  const content = node('div');
  const top = node('div', 'stat-line');
  top.append(colorDot(color, true), node('p', 'detail', (color.name || color.family) + ' · ' +
    (color.counted ? '当前约 ' + number(color.stock) + ' 颗' : '未盘点')));
  content.append(top, node('p', 'detail drawer-choice', '选择该色盒内和余袋的合计估量。'));
  if (/^[⚠💡]/u.test(color.warning)) content.append(node('p', 'notice', color.warning));
  const levels = node('div', 'levels');
  const save = (qty, level = '') => void enqueue('calibrate', { code: color.code, expected: color.version, qty, level });
  for (const level of ['双', '满', '半', '少', '空']) {
    const qty = data.config.levels[level];
    const el = button('', 'level', () => save(qty, level));
    el.append(node('strong', '', level), node('small', '', number(qty) + ' 颗'));
    levels.append(el);
  }
  content.append(levels);
  const details = node('details', 'inline-details');
  const exact = input('number', color.stock);
  details.append(node('summary', '', '输入具体颗数'), label('盒内与余袋合计', exact),
    actions(button('应用估量', 'button primary', () => {
      if (exact.value === '' || !exact.validity.valid) return notice('请填非负整数颗数');
      save(Number(exact.value));
    })));
  content.append(details);
  showDialog(color.code + ' 档位校准', content);
}

function patternCard(data) {
  const { element, head } = box('图纸备料与完工', 'patterns');
  head.append(button(view.done ? '看待制作' : '看已完工', 'compact', () => {
    view.done = !view.done;
    view.readyOnly = false;
    render();
  }));
  if (view.readyOnly) element.append(button('当前显示单独可拼 · 查看全部', 'chip', () => {
    view.readyOnly = false;
    render();
  }));
  const patterns = data.patterns.filter(p => view.done ? p.state === '已完工' : p.state !== '已完工' &&
    (!view.readyOnly || p.readiness.startsWith('单独可拼')));
  if (!patterns.length) element.append(node('p', 'detail empty', view.done ? '暂无已完工图纸' : '暂无符合条件的待制作图纸'));
  for (const pattern of patterns) {
    const item = node('article', 'line pattern-row');
    const header = node('div', 'spread');
    const title = node('div', 'two-line');
    title.append(node('h3', '', pattern.name || pattern.id), node('p', 'detail',
      [pattern.size, number(pattern.total) + ' 颗'].filter(Boolean).join(' · ')));
    const status = pattern.finishing ? '完工待同步' :
      pattern.state === '已完工' ? '已完工' : pattern.readiness || '待制作';
    header.append(title, badge(status, status.startsWith('单独可拼') ? '' : 'neutral'));
    item.append(header);
    const missing = pattern.items.filter(it => ['还需采购', '待盘点', '到货可拼'].includes(it.status));
    if (missing.length) {
      const details = node('details', 'inline-details');
      details.append(node('summary', '', '待处理 ' + missing.length + ' 色'),
        node('p', 'detail', missing.map(it => it.code + ' ' + it.status).join('、')));
      item.append(details);
    }
    if (pattern.state !== '已完工') {
      const row = node('div', 'spread');
      const check = input('checkbox');
      check.checked = pattern.checked;
      check.disabled = pattern.finishing;
      check.addEventListener('change', () => void enqueue('setPlan', {
        patternId: pattern.id, expected: pattern.version, checked: check.checked, name: pattern.name
      }));
      const checkLabel = node('label', 'row-action detail');
      checkLabel.append(check, node('span', '', pattern.pending && !pattern.finishing ? '备料待同步' : '纳入本轮采购'));
      row.append(checkLabel, button('标记完工', 'compact', () => openFinish(data, pattern), pattern.finishing));
      item.append(row);
    }
    element.append(item);
  }
  return element;
}

function openFinish(data, pattern) {
  const content = node('div');
  const expectedDeduct = pattern.items.reduce((sum, it) => sum + Math.ceil(it.qty * (1 + data.config.lossRate)), 0);
  content.append(node('p', 'detail', pattern.name + ' · 默认损耗 ' + Math.round(data.config.lossRate * 100) +
    '% · 预计扣 ' + number(expectedDeduct) + ' 颗'));
  const controls = [];
  const seen = new Set();
  for (const item of pattern.items.filter(it => it.recent)) {
    if (seen.has(item.code)) continue;
    seen.add(item.code);
    const part = node('div', 'line');
    const select = node('select', 'input');
    select.setAttribute('aria-label', item.code + ' 结账方式');
    for (const [value, text] of [['', '请选择结账方式'], ['usage', '按本图用量扣减'], ['stock', '按完工后实物估量结账']]) {
      const opt = node('option', '', text);
      opt.value = value;
      select.append(opt);
    }
    const amount = input('number');
    amount.placeholder = '盒内与余袋合计';
    amount.hidden = true;
    select.addEventListener('change', () => { amount.hidden = select.value !== 'stock'; });
    part.append(node('p', 'detail', item.code + ' · ' + stamp(item.recent.at) + ' 校准' +
      (item.recent.qty == null ? '' : '为 ' + number(item.recent.qty) + ' 颗')), select, amount);
    content.append(part);
    controls.push({ code: item.code, select, amount });
  }
  content.append(actions(button('确认完工', 'button primary', () => {
    if (controls.some(c => !c.select.value || (c.select.value === 'stock' && (c.amount.value === '' || !c.amount.validity.valid)))) {
      return notice('请先核对近期校准的颜色');
    }
    const overrides = Object.fromEntries(controls.filter(c => c.select.value === 'stock')
      .map(c => [c.code, Number(c.amount.value)]));
    void enqueue('finish', {
      patternId: pattern.id, name: pattern.name, expected: pattern.finishVersion, reviewed: controls.map(c => c.code), overrides
    });
  }, !pattern.items.length)));
  showDialog('完工核销', content);
}

async function copyItems(items, packSize) {
  const text = purchaseText(items, packSize);
  try {
    await navigator.clipboard.writeText(text);
    notice('清单已复制');
  } catch (_) {
    const manual = node('textarea', 'input');
    manual.value = text;
    manual.readOnly = true;
    manual.rows = 5;
    manual.setAttribute('aria-label', '可复制的采购清单');
    showDialog('下单清单', manual);
    manual.select();
  }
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

function openQueue() {
  const body = node('div');
  body.append(node('p', 'detail', device.snapshot ? '上次同步 ' + stamp(device.snapshot.updatedAt) : '尚未同步'));
  for (const op of device.queue) {
    const row = node('div', 'line');
    row.append(node('h3', '', describe(op)), node('p', op.blocked ? 'notice' : 'detail',
      op.message || '已存到这部手机 · ' + stamp(op.created)));
    const dependent = device.queue.some(x => x.args.sourceId === op.id || x.args.afterId === op.id);
    row.append(button('移除这笔', 'text-button', () => void discard(op.id), dependent));
    body.append(row);
  }
  if (!device.queue.length) body.append(node('p', 'detail empty', '当前没有待同步操作'));
  body.append(actions(button('立即同步', 'button primary', () => void sync(), busy),
    button('清空待同步', 'button secondary', async () => {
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
    }, !device.queue.length)));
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
    notice(err.message);
    return false;
  }
}

async function enqueue(action, args) {
  if (submitting) return;
  submitting = true;
  try {
    const queueId = crypto.randomUUID();
    device = await updateDevice(current => appendIntent(current, action, args, queueId));
    if (dialog.open) dialog.close();
    notice('已保存在手机 · 待同步');
    render();
    void sync();
  } catch (err) {
    notice(err.message || '暂时无法保存，请重试');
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
    if (err.code) throw err;
    throw new Error('暂时连不上豆仓');
  } finally { clearTimeout(timer); }
}

const permanent = new Set(['CONFLICT', 'INVALID', 'CANCELED']);
const settingsError = new Set(['AUTH', 'ORIGIN', 'RELAY_AUTH', 'SETUP']);

async function sync() {
  if (busy || clearing) return;
  busy = true;
  renderStatus();
  const cycle = async () => {
    try {
      device = await readDevice();
      if (!device.connection) return;
      const connection = device.connection;
      let lastMessage = '';
      while (device.queue.length && !clearing) {
        const op = device.queue[0];
        if (op.blocked) break;
        device = await updateDevice(current => current.queue[0]?.id === op.id
          ? { ...current, queue: [{ ...current.queue[0], attempted: true }, ...current.queue.slice(1)] } : current);
        if (device.queue[0]?.id !== op.id) continue;
        let result;
        try {
          result = await send(connection, { action: op.action, id: op.id, book: op.book, args: op.args });
        } catch (err) {
          device = await updateDevice(current => ({
            ...current,
            queue: current.queue.map(entry => entry.id === op.id ? {
              ...entry, blocked: permanent.has(err.code), needsSettings: settingsError.has(err.code), message: err.message
            } : entry)
          }));
          connectionError = err.message;
          if (!permanent.has(err.code)) return;
          break;
        }
        lastMessage = result.message;
        device = await updateDevice(current => ({ ...current, queue: current.queue.filter(entry => entry.id !== op.id) }));
      }

      const snapshot = await send(connection, { action: 'dashboard' });
      if (!snapshot?.book || !Array.isArray(snapshot.colors)) throw new Error('豆仓返回的数据格式有误');
      device = await updateDevice(current => {
        if (current.connection?.url !== connection.url || current.connection?.key !== connection.key) return current;
        if (current.queue.some(entry => entry.book !== snapshot.book)) throw new Error('连接的豆仓与待同步记录不一致');
        return { ...current, snapshot };
      });
      connectionError = device.queue[0]?.blocked ? '有操作待复核' : '';
      view.safety = new Set([...view.safety].filter(code => snapshot.proposal.safety.some(it => it.code === code)));
      if (lastMessage) notice(lastMessage);
    } catch (err) { connectionError = err.message; }
  };
  try {
    if (navigator.locks?.request) await navigator.locks.request('beanbox-sync', { ifAvailable: true }, lock => lock && cycle());
    else await cycle();
  } finally {
    busy = false;
    render();
    if (dialog.open && $('dialog-title').textContent === '同步记录') openQueue();
    if (!clearing && !connectionError && device.queue[0] && !device.queue[0].blocked && !device.queue[0].attempted) {
      setTimeout(() => { void sync(); }, 300);
    }
  }
}

start();
