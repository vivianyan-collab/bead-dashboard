const collator = new Intl.Collator('en', { numeric: true });
const families = {
  A: '#eac06c', B: '#83ad75', C: '#72aac8', D: '#9a89bc',
  E: '#dc93aa', F: '#d57b66', G: '#a2836d', H: '#b5b2ac', M: '#a99c96'
};

export const normalizeCode = value => String(value ?? '').trim().normalize('NFKC').toUpperCase().replace(/^([A-Z]+)0+(?=\d)/, '$1');
export const sortCodes = (a, b) => collator.compare(normalizeCode(a.code), normalizeCode(b.code));
export const yen = value => '¥' + Number(value || 0).toFixed(2);
export const number = value => Number(value || 0).toLocaleString('zh-CN');

export function swatch(color) {
  return /^#[0-9a-f]{6}$/i.test(color?.hex || '') ? color.hex : (families[color?.code?.[0]] || '#bdab90');
}

export function isLow(color) {
  return color.counted && (color.stock === 0 || color.tier === '缺货' || color.tier === '快没了');
}

export function filterColors(colors, filter, query) {
  const key = normalizeCode(query);
  return colors.filter(c => {
    const eligible = filter === 'all' ||
      (filter === 'shortage' && c.packs > 0) ||
      (filter === 'low' && isLow(c)) ||
      (filter === 'uncounted' && !c.counted);
    return eligible && (!key || [c.code, c.family, c.name].some(s => String(s || '').toLocaleUpperCase().includes(key)));
  }).sort(sortCodes);
}

export function selectedItems(proposal, safety) {
  return proposal.mustBuy.concat(proposal.safety.filter(item => safety.has(item.code))
    .map(item => ({ code: item.code, packs: 1 }))).sort(sortCodes);
}

export function draftDifferences(proposal, draft) {
  if (!draft) return [];
  const required = new Map(proposal.mustBuy.map(it => [it.code, it.packs]));
  const saved = new Map(draft.items.map(it => [it.code, it.packs]));
  const optional = new Set(proposal.safety.map(it => it.code));
  return [...new Set([...required.keys(), ...saved.keys()])].flatMap(code => {
    const current = required.get(code) || 0;
    const actual = saved.get(code) || 0;
    return current === actual ? [] : [
      { code, current, saved: actual, forReserve: current === 0 && actual === 1 && optional.has(code) }
    ];
  }).sort(sortCodes);
}

export function warningReason(color) {
  const warning = color.warning || '';
  if (!color.counted || warning.includes('未盘点')) return '请估一下盒内和余袋的总量';
  if (warning.includes('双向临界')) return '余量变化可能影响购买包数';
  if (warning.includes('略少')) return color.packs > 0 ? '实际偏少时，可能要多买 1 包' : '实际偏少时，可能要补买 1 包';
  if (warning.includes('略多')) return '实际偏多时，可能少买 1 包';
  return warning.replace(/^⚠️?\s*/u, '');
}

export function colorsToReview(colors) {
  return colors.filter(color => color.reviewPending || (color.warning || '').startsWith('⚠'))
    .sort((a, b) => Number(Boolean(a.pending)) - Number(Boolean(b.pending)) ||
      Number(a.warning?.includes('略多') || false) - Number(b.warning?.includes('略多') || false) || sortCodes(a, b));
}

export function reviewSummary(patterns, review) {
  const prefix = patterns ? patterns + ' 张备拼 · ' : '';
  const remaining = review.filter(c => !c.pending).length;
  if (!remaining) return prefix + (review.some(c => c.reviewBlocked) ? '同步需处理' : '核对待同步');
  return prefix + (remaining === 1 ? '仅需核对 1 色' : '待核对 ' + remaining + ' 色');
}

export function groupPatterns(patterns) {
  const groups = { plan: [], wish: [], done: [], archive: [], ready: [] };
  for (const pattern of patterns) {
    if (pattern.state === '已完工') groups.done.push(pattern);
    else if (pattern.archived) groups.archive.push(pattern);
    else {
      groups[pattern.checked ? 'plan' : 'wish'].push(pattern);
      if (!pattern.pending && pattern.readiness.startsWith('单独可拼')) groups.ready.push(pattern);
    }
  }
  groups.done.sort((a, b) => (b.finishedAt || '').localeCompare(a.finishedAt || '') || collator.compare(b.id, a.id));
  return groups;
}

// 采购包数来自表格。只有备拼用色实际依赖在途数量时，才显示「等到货」。
export function planSummary(data, reviewCount) {
  const { patterns, mustBuy, safety } = data.proposal;
  if (mustBuy.length) return { kind: 'buy', title: '还需补买' };
  if (!patterns) return { kind: 'empty', title: '选一张想拼的图' };
  if (reviewCount) return { kind: 'check', title: '先核对实物' };
  const needed = data.colors.filter(c => c.need > 0);
  if (!needed.length || needed.some(c => !c.counted || c.stock + c.transit < c.need)) {
    return { kind: 'check', title: '待核对用量' };
  }
  const waiting = needed.filter(c => c.stock < c.need);
  if (waiting.length) return { kind: 'waiting', title: waiting.length + ' 色等到货 · 无需补买' };
  return { kind: 'ready', title: safety.length ? '现货够拼 · 备用可选' : '材料已备齐 · 无需补买' };
}

export function overlay(snapshot, queue) {
  if (!snapshot) return null;
  const colors = new Map(snapshot.colors.map(c => [c.code, { ...c }]));
  const patterns = new Map(snapshot.patterns.map(p => [p.id, { ...p }]));
  let draft = snapshot.drafts.at(-1);
  const transit = snapshot.transit.map(order => ({ ...order }));
  const reversing = new Set(queue.filter(op => op.action === 'setPlan' && op.args.mode === 'undoMove' && !op.blocked)
    .map(op => op.args.sourceId));
  for (const op of queue) {
    const args = op.args;
    if (reversing.has(op.id)) continue;
    if (op.action === 'calibrate' && colors.has(normalizeCode(args.code))) {
      const color = colors.get(normalizeCode(args.code));
      color.pending = true;
      if (args.review) {
        color.reviewPending = true;
        color.reviewBlocked = op.blocked;
      }
      if (!op.blocked && Number.isFinite(args.qty)) {
        color.stock = args.qty;
        color.counted = true;
        color.stockVerified = false;
        color.tier = args.qty === 0 ? '缺货' : args.qty < 250 ? '快没了' : args.qty < 600 ? '半格' : '充足';
      }
    }
    const pattern = patterns.get(args.patternId);
    if (op.action === 'finish' && pattern) {
      pattern.pending = true;
      pattern.pendingLabel = op.blocked ? '待复核' : args.undo ? '撤销待同步' : '完工待同步';
    }
    if (op.action === 'setPlan') {
      if (args.mode === 'undoMove') {
        const target = [...patterns.values()].find(p => p.lastMove === args.sourceId);
        if (target && !op.blocked) Object.assign(target, args.previous, { pending: true });
      } else if (args.patternDraft || args.mode === 'repeat') {
        const source = args.patternDraft || pattern;
        if (!source) continue;
        if (pattern) pattern.pending = true;
        const waiting = pattern && [...patterns.values()].find(p => p.recipe === pattern.recipe &&
          p.state === '待制作' && !p.checked);
        if (waiting && !op.blocked) {
          Object.assign(waiting, { pending: true, checked: true, archived: false });
        } else if (!op.blocked) {
          patterns.set(op.id, {
            id: op.id, name: source.name, size: source.size, items: source.items,
            total: source.items.reduce((sum, it) => sum + it.qty, 0), checked: args.checked !== false,
            state: '待制作', readiness: '待同步', pending: true, recipe: source.recipe
          });
        }
      } else if (pattern) {
        pattern.pending = true;
        if (op.blocked) pattern.pendingLabel = '待复核';
        else Object.assign(pattern, { checked: args.checked, archived: Boolean(args.archived) });
      }
    }
    if (op.action === 'saveDraft') {
      draft = { localId: op.id, items: args.items, packSize: args.packSize, pending: true, blocked: op.blocked };
    }
    if (op.action === 'payDraft' && draft &&
        ((draft.localId && args.sourceId === draft.localId) || (draft.id && args.orderId === draft.id))) {
      draft = { ...draft, pendingPayment: true };
    }
    if (op.action === 'receive') {
      const order = transit.find(o => o.id === args.orderId);
      if (!order) continue;
      order.pendingReceipt = true;
      order.receiptSource = op.id;
      order.receiptBlocked = op.blocked;
      if (op.blocked) continue;
      const local = new Map(args.items.map(it => [it.code, it]));
      order.items = order.items.map(it => {
        if (it.status !== '在途') return it;
        const receivedNow = local.get(it.code);
        const added = args.all ? Math.max(0, it.ordered - it.received) : Math.round((receivedNow?.packs || 0) * args.packSize);
        if (!added && !receivedNow?.short) return it;
        const received = it.received + added;
        const status = received >= it.ordered ? '已收齐' : receivedNow?.short ? '少发结清' : '在途';
        return { ...it, received, status };
      });
    }
  }
  return { ...snapshot, colors: [...colors.values()], patterns: [...patterns.values()], draft, transit };
}

function target(action, args) {
  if (action === 'calibrate') return 'color:' + normalizeCode(args.code);
  if (action === 'setPlan' && !args.mode && args.patternId) return 'pattern:' + args.patternId;
  return '';
}

export function appendIntent(device, action, args, id, created = new Date().toISOString(), preview) {
  if (!device.snapshot?.book || !device.connection) throw new Error('请先连接并同步一次豆仓');
  const queue = device.queue.slice();
  if (action === 'setPlan' && args.mode === 'undoMove') {
    const source = queue.find(item => item.id === args.sourceId);
    if (source && !source.attempted) {
      return { ...device, queue: queue.filter(item => item.id !== source.id) };
    }
    if (source?.blocked) throw new Error('原操作待复核，请查看同步记录');
  }
  if (args.patternId && (action === 'finish' || args.mode) &&
      queue.some(op => op.args.patternId === args.patternId)) {
    throw new Error('这张图纸有操作待同步，请先查看同步记录');
  }
  const key = target(action, args);
  const previous = key && queue.findLast(item => target(item.action, item.args) === key);
  const entry = { id, book: device.snapshot.book, action, args: { ...args }, created };
  if (action === 'finish' && !args.undo) {
    const pattern = device.snapshot.patterns.find(p => p.id === args.patternId);
    const original = preview || (pattern && finishPreview(device.snapshot, pattern));
    // 完工时看到的明细只留在手机，既不占用接口限额，也不改变原来的提交内容。
    if (original?.version && original.version === args.expected && original.id === args.patternId) {
      entry.preview = original;
    }
  }
  if (previous && queue.at(-1) === previous && !previous.attempted && !previous.args.review && !args.review) {
    entry.args.expected = previous.args.expected;
    if (previous.args.afterId) entry.args.afterId = previous.args.afterId;
    queue.pop();
  } else if (previous) {
    entry.args.afterId = previous.id;
  }
  queue.push(entry);
  return { ...device, queue };
}

// 只有相互独立的操作才能先走。依赖关系按整条队列检查，包括正在等前一笔的操作。
function effects(snapshot, op) {
  const a = op.args;
  const p = snapshot?.patterns.find(item => item.id === a.patternId);
  switch (op.action) {
    case 'setPlan': {
      const undo = a.mode === 'undoMove';
      const id = undo ? snapshot?.patterns.find(item => item.lastMove === a.sourceId)?.id : a.patternId;
      return { plan: true, id, creates: !!a.patternDraft, complex: a.mode === 'repeat' || (undo && !id) };
    }
    case 'calibrate': return { stock: [normalizeCode(a.code)], review: !!a.review };
    case 'finish': {
      const known = p?.items.length && (op.preview || p.finishVersion === a.expected || a.undo);
      const codes = [...(p?.items || []), ...(op.preview?.items || [])].map(it => normalizeCode(it.code));
      return { id: a.patternId, stock: known ? codes : null };
    }
    case 'receive': {
      const items = a.all ? snapshot?.transit.find(o => o.id === a.orderId)?.items : a.items;
      return { order: a.orderId, stock: items?.length ? items.map(it => normalizeCode(it.code)) : null };
    }
    // 草稿涉及整轮采购，付款对应的草稿也可能尚未写入。
    default: return { global: true };
  }
}

function intersects(a, b) {
  if (a.global || b.global || a.complex || b.complex) return true;
  if ((a.id && a.id === b.id) || (a.order && a.order === b.order)) return true;
  if (a.plan || b.plan) {
    if (a.plan && b.plan) return a.creates || b.creates || !a.id || !b.id;
    return a.review || b.review;
  }
  if ((a.review && b.id) || (b.review && a.id)) return true;
  return !a.stock || !b.stock || a.stock.some(code => b.stock.includes(code));
}

export function waitingFor(device, index) {
  if (index <= 0) return null;
  const op = device.queue[index];
  const own = effects(device.snapshot, op);
  for (let i = 0; i < index; i++) {
    const prev = device.queue[i];
    if (prev.book !== op.book || prev.id === op.args.sourceId || prev.id === op.args.afterId ||
        intersects(effects(device.snapshot, prev), own)) return prev;
  }
  return null;
}

export function nextToSync(device) {
  return device.queue.find((op, i) => !op.blocked && !waitingFor(device, i));
}

export function finishPreview(data, pattern) {
  const colors = new Map(data.colors.map(c => [c.code, c]));
  return {
    id: pattern.id, name: pattern.name, version: pattern.finishVersion, plan: pattern.version,
    loss: data.config.lossRate, days: data.config.recentDays,
    items: pattern.items.map(it => {
      const color = colors.get(it.code);
      return {
        code: it.code, qty: it.qty, stock: color?.stock, counted: color?.counted,
        version: color?.version, pending: !!color?.pending, recent: it.recent || null
      };
    })
  };
}

export function isFinishConflict(op) {
  return op.action === 'finish' && !op.args.undo && op.blocked &&
    (!op.errorCode || op.errorCode === 'CONFLICT') &&
    /请重新预览完工|图纸计划有变|图纸已完工或不在计划中/.test(op.message || '');
}

function rowsByCode(items) {
  const map = new Map();
  for (const item of items) {
    const prev = map.get(item.code);
    map.set(item.code, prev ? { ...prev, qty: prev.qty + item.qty } : item);
  }
  return map;
}

export function finishReview(snapshot, op) {
  const args = op.args;
  const p = snapshot?.patterns.find(it => it.id === args.patternId);
  if (!p || op.book !== snapshot.book) return { reason: '没有找到原图纸，请先核对豆仓和图纸记录。' };
  if (p.state === '已完工') return { reason: '这张图已完工，无需再扣库存。确认后可移除这笔旧请求。' };
  if (p.state !== '待制作' || !p.checked || p.archived) return { reason: '这张图已移出备拼计划，请先核对图纸状态。' };
  if (!p.items.length || !p.finishVersion || !p.version) return { reason: '图纸用量不完整，请先检查表格。' };
  const now = finishPreview(snapshot, p);
  if (now.items.some(it => !it.version || !Number.isInteger(it.qty) || it.qty <= 0)) {
    return { reason: '有色号或用量无法确认，请先检查图纸明细。' };
  }
  const old = op.preview?.version === args.expected && op.preview?.id === p.id ? op.preview : null;
  const changes = [];
  const recent = new Set(now.items.filter(it => it.recent).map(it => it.code));
  const lost = Object.keys(args.overrides || {}).filter(code => !recent.has(code));
  const before = rowsByCode(old?.items || []);
  const after = rowsByCode(now.items);
  const codes = [...new Set([...before.keys(), ...after.keys()])].sort(collator.compare);
  if (old) {
    if (old.name !== now.name) changes.push('图名由「' + old.name + '」改为「' + now.name + '」');
    if (old.plan !== now.plan) changes.push('备拼计划已调整');
    if (old.loss !== now.loss) changes.push('损耗率 ' + number(old.loss * 100) + '% → ' + number(now.loss * 100) + '%');
    for (const code of codes) {
      const a = before.get(code), b = after.get(code);
      if (!b) { changes.push(code + ' 已移出图纸，原用量 ' + number(a.qty) + ' 颗'); continue; }
      if (!a) { changes.push(code + ' 新增用量 ' + number(b.qty) + ' 颗'); continue; }
      const diff = [];
      if (a.qty !== b.qty) diff.push('用量 ' + number(a.qty) + ' → ' + number(b.qty) + ' 颗');
      if (a.stock !== b.stock) diff.push('库存 ' + number(a.stock) + ' → ' + number(b.stock) + ' 颗');
      if (a.counted !== b.counted) diff.push(b.counted ? '已盘点' : '改为未盘点');
      if (a.recent?.at !== b.recent?.at || a.recent?.qty !== b.recent?.qty) {
        diff.push(b.recent ? '有新校准' : '已不在近期校准范围');
      } else if (!diff.length && a.version !== b.version) diff.push('库存记录已更新，颗数不变');
      if (diff.length) changes.push(code + ' · ' + diff.join('，'));
    }
  } else {
    changes.push('旧版没保存上次的库存明细，请核对下方最新用量。');
    for (const code of args.reviewed || []) if (!recent.has(code)) changes.push(code + ' 已不在近期校准范围或已移出图纸');
    for (const code of recent) if (!args.reviewed?.includes(code)) changes.push(code + ' 有新校准');
  }
  if (!changes.length) changes.push('请按最新库存确认本次扣减。');
  return { pattern: p, preview: now, changes, lost };
}

// 在同一条记录上替换已明确被拒绝的预览。保留原编号和队列位置，
// 服务端的提交回执仍能阻止旧请求晚到或多个页面同时确认造成的重复扣减。
export function replaceFinish(device, original, args, preview, automatic = false) {
  const index = device.queue.findIndex(entry => entry.id === original.id);
  const op = device.queue[index];
  if (!op || !isFinishConflict(op) || op.revision !== original.revision ||
      op.args.expected !== original.args.expected || waitingFor(device, index)) {
    throw new Error('这笔操作已更新，请重新查看同步记录');
  }
  const live = finishReview(device.snapshot, op);
  if (!live.pattern || args.patternId !== op.args.patternId || preview.id !== args.patternId ||
      args.expected !== live.pattern.finishVersion || preview.version !== args.expected ||
      args.planVersion !== live.pattern.version) {
    throw new Error('刚刚又有更新，请返回同步记录重新核对');
  }
  const queue = device.queue.slice();
  queue[index] = {
    id: op.id, book: op.book, action: 'finish', created: op.created, attempted: true,
    revision: (op.revision || 0) + 1, args, preview, autoUpdated: automatic
  };
  return { ...device, queue };
}

// 只允许在完全相同的扣减条件下，忽略因时间自然推移而消失的校准提醒。
// 旧版无明细、改过库存、手填余量过期、超时或撤销完工都不能走此路径。
function onlyReminderExpired(snapshot, op, now) {
  const old = op.preview;
  if (!old || !now || op.autoUpdated || op.errorCode !== 'CONFLICT' ||
      !op.message?.includes('请重新预览完工') || old.id !== now.id || old.name !== now.name ||
      old.plan !== now.plan || op.args.planVersion !== now.plan || old.version !== op.args.expected ||
      old.loss !== now.loss || old.days !== now.days || !(now.days > 0) ||
      old.items.length !== now.items.length || old.version === now.version) return false;
  const cutoff = Date.parse(snapshot.updatedAt) - now.days * 86400000;
  let expired = false;
  for (const [i, a] of old.items.entries()) {
    const b = now.items[i];
    if (a.pending || a.code !== b.code || a.qty !== b.qty || a.stock !== b.stock ||
        a.counted !== b.counted || a.version !== b.version) return false;
    if (a.recent?.at === b.recent?.at && a.recent?.qty === b.recent?.qty) continue;
    if (!a.recent || b.recent || !(Date.parse(a.recent.at) < cutoff) ||
        !op.args.reviewed?.includes(a.code) || Object.hasOwn(op.args.overrides || {}, a.code)) return false;
    expired = true;
  }
  return expired;
}

export function withSnapshot(device, snapshot) {
  if (device.queue.some(entry => entry.book !== snapshot.book)) throw new Error('连接的豆仓与待同步记录不一致');
  let next = { ...device, snapshot };
  for (const [i, op] of device.queue.entries()) {
    if (!isFinishConflict(op) || !op.checkExpiry || waitingFor(next, i)) continue;
    const { preview } = finishReview(snapshot, op);
    if (onlyReminderExpired(snapshot, op, preview)) {
      const reviewed = [...new Set(preview.items.filter(it => it.recent).map(it => it.code))];
      next = replaceFinish(next, op, { ...op.args, expected: preview.version, reviewed }, preview, true);
    } else {
      next = { ...next, queue: next.queue.map(it => it.id === op.id ? { ...it, checkExpiry: false } : it) };
    }
  }
  return next;
}

export function describe(op) {
  const a = op.args;
  switch (op.action) {
    case 'calibrate': return a.code + (a.review ? ' 核对实物' : ' 校准为 ' + number(a.qty) + ' 颗');
    case 'setPlan': {
      const name = a.patternDraft?.name || a.name || a.patternId;
      if (a.mode === 'undoMove') return name + ' 撤销计划操作';
      if (a.mode === 'repeat') return name + ' 再拼一次';
      return name + (a.archived ? ' 归档' : a.checked ? ' 加入备拼计划' : ' 移入心愿清单');
    }
    case 'finish': return (a.name || a.patternId) + (a.undo ? ' 撤销完工' : ' 标记完工');
    case 'saveDraft': return '保存采购草稿';
    case 'payDraft': return (a.orderId || '本机草稿') + ' 确认已付款';
    case 'receive': return a.orderId + (a.all ? ' 全部收齐' : ' 登记实收');
    default: return '库存操作';
  }
}
