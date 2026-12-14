const collator = new Intl.Collator('en', { numeric: true });
const families = {
  A: '#eac06c', B: '#83ad75', C: '#72aac8', D: '#9a89bc',
  E: '#dc93aa', F: '#d57b66', G: '#a2836d', H: '#b5b2ac', M: '#a99c96'
};

export const sortCodes = (a, b) => collator.compare(a.code, b.code);
export const yen = value => '¥' + Number(value || 0).toFixed(2);
export const number = value => Number(value || 0).toLocaleString('zh-CN');

export function swatch(color) {
  return /^#[0-9a-f]{6}$/i.test(color?.hex || '') ? color.hex : (families[color?.code?.[0]] || '#bdab90');
}

export function isLow(color) {
  return color.counted && (color.stock === 0 || color.tier === '缺货' || color.tier === '快没了');
}

export function filterColors(colors, filter, query) {
  const key = query.trim().toLocaleUpperCase();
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

export function purchaseText(items, packSize) {
  return 'Mard 补充装 ' + packSize + ' 颗/包：' + items.slice().sort(sortCodes)
    .map(it => it.code + '×' + it.packs + '包').join('，');
}

export function overlay(snapshot, queue) {
  if (!snapshot) return null;
  const colors = new Map(snapshot.colors.map(c => [c.code, { ...c }]));
  const patterns = new Map(snapshot.patterns.map(p => [p.id, { ...p }]));
  let draft = snapshot.drafts.at(-1);
  const transit = snapshot.transit.map(order => ({ ...order }));
  for (const op of queue) {
    const args = op.args;
    if (op.action === 'calibrate' && colors.has(args.code)) {
      const color = colors.get(args.code);
      color.pending = true;
      if (!op.blocked) {
        color.stock = args.qty;
        color.counted = true;
        color.tier = args.qty === 0 ? '缺货' : args.qty < 250 ? '快没了' : args.qty < 600 ? '半格' : '充足';
      }
    }
    if (['setPlan', 'finish'].includes(op.action) && patterns.has(args.patternId)) {
      const pattern = patterns.get(args.patternId);
      pattern.pending = true;
      if (op.action === 'setPlan' && !op.blocked) pattern.checked = args.checked;
      if (op.action === 'finish') pattern.finishing = true;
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
  if (action === 'calibrate') return 'color:' + args.code;
  if (action === 'setPlan') return 'pattern:' + args.patternId;
  return '';
}

export function appendIntent(device, action, args, id, created = new Date().toISOString()) {
  if (!device.snapshot?.book || !device.connection) throw new Error('请先连接并同步一次豆仓');
  const queue = device.queue.slice();
  const key = target(action, args);
  const previous = key && queue.findLast(item => target(item.action, item.args) === key);
  const entry = { id, book: device.snapshot.book, action, args: { ...args }, created };
  if (previous && queue.at(-1) === previous && !previous.attempted) {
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
    case 'calibrate': return a.code + ' 校准为 ' + number(a.qty) + ' 颗';
    case 'setPlan': return (a.name || a.patternId) + (a.checked ? ' 加入备料' : ' 移出备料');
    case 'finish': return (a.name || a.patternId) + ' 标记完工';
    case 'saveDraft': return '保存采购草稿';
    case 'payDraft': return (a.orderId || '本机草稿') + ' 确认已付款';
    case 'receive': return a.orderId + (a.all ? ' 全部收齐' : ' 登记实收');
    default: return '库存操作';
  }
}
