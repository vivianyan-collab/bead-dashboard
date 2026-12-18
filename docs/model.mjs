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
  if (!color.counted || warning.includes('未盘点')) return '未盘点，先看看实物';
  if (warning.includes('双向临界')) return '余量会影响买几包';
  if (warning.includes('略少')) return '少一些就要加 1 包';
  if (warning.includes('略多')) return '多一些可省 1 包';
  return warning.replace(/^⚠️?\s*/u, '');
}

export function colorsToReview(colors) {
  return colors.filter(color => color.reviewPending || (color.warning || '').startsWith('⚠'))
    .sort((a, b) => Number(a.warning?.includes('略多') || false) - Number(b.warning?.includes('略多') || false) || sortCodes(a, b));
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

export function appendIntent(device, action, args, id, created = new Date().toISOString()) {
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
