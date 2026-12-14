import { normalizeCode, sortCodes } from './model.mjs';

const normalized = text => String(text || '').normalize('NFKC').toUpperCase();
const qtyToken = /^\(?([\d,]+)\)?$/;

export function parseLegend(text, validCodes) {
  const items = [];
  const errors = [];
  const seen = new Set();
  const pair = /([A-Z]+[ \t]*\d+)(?:[ \t]*[=:(×][ \t]*|[ \t]+)(\d{1,3}(?:,\d{3})+|\d+)[ \t]*(?:颗[ \t]*)?\)?/g;
  for (const [i, line] of normalized(text).split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const rest = line.replace(pair, (_, candidate, amount) => {
      const code = normalizeCode(candidate.replace(/\s/g, ''));
      const qty = Number(amount.replaceAll(',', ''));
      if (!validCodes.has(code)) errors.push('第 ' + (i + 1) + ' 行的 ' + code + ' 不在豆仓色卡里');
      else if (!Number.isSafeInteger(qty) || qty < 1 || qty > 10000000) errors.push(code + ' 的颗数无效');
      else if (seen.has(code)) errors.push(code + ' 出现了两次，请核对并合为一行');
      else {
        items.push({ code, qty });
        seen.add(code);
      }
      return '';
    });
    if (rest.replace(/[\s,;、|·]/g, '')) errors.push('第 ' + (i + 1) + ' 行还有没读懂的内容');
  }
  return { items: items.sort(sortCodes), errors, total: items.reduce((sum, item) => sum + item.qty, 0) };
}

function wordsFromTsv(tsv) {
  return (tsv || '').split('\n').slice(1).flatMap(line => {
    const [level, , , , , , left, top, width, height, confidence, text] = line.split('\t');
    if (level !== '5' || !text?.trim()) return [];
    return [{ text: normalized(text.trim()), x: Number(left) + Number(width) / 2,
      y: Number(top) + Number(height) / 2, h: Number(height), w: Number(width), confidence: Number(confidence) }];
  });
}

export function readLegend({ text, tsv }, validCodes) {
  const direct = parseLegend(text, validCodes);
  const words = wordsFromTsv(tsv);
  if (direct.items.length && !direct.errors.length) {
    const weakText = words.some(word => word.confidence < 65 && (validCodes.has(word.text) || qtyToken.test(word.text)));
    return { lines: direct.items.map(it => it.code + ' ' + it.qty).join('\n'), toCheck: [], incomplete: weakText };
  }

  // 色号在上、颗数在下的色卡按图中的相对位置配对。
  const lookalikes = { I: '1', L: '1', '|': '1', O: '0', Q: '9' };
  const codes = words.flatMap(word => {
    if (/^[A-Z]+\d+$/.test(word.text)) return [{ ...word, code: normalizeCode(word.text) }];
    if (!/^[A-Z][0-9ILOQ|]{1,2}$/.test(word.text)) return [];
    const corrected = normalizeCode(word.text.charAt(0) + word.text.slice(1).replace(/[ILOQ|]/g, symbol => lookalikes[symbol]));
    return [{ ...word, code: validCodes.has(corrected) ? corrected : word.text }];
  });
  const numbers = words.filter(word => qtyToken.test(word.text));
  const used = new Set();
  const toCheck = new Set();
  const pairs = codes.sort((a, b) => a.y - b.y || a.x - b.x).map(code => {
    const nearby = numbers.filter(num => {
      if (used.has(num)) return false;
      const height = Math.max(code.h, num.h);
      const sameLine = Math.abs(num.y - code.y) <= height * 0.45 && num.x > code.x &&
        num.x - code.x <= 3 * Math.max(code.w, num.w) &&
        !codes.some(other => other.x > code.x && other.x < num.x && Math.abs(other.y - code.y) <= height * 0.45);
      const underneath = num.y > code.y + height * 0.5 && num.y < code.y + height * 3.4 &&
        Math.abs(num.x - code.x) <= Math.max(code.w, num.w) * 0.65;
      return sameLine || underneath;
    }).sort((a, b) => Math.hypot(a.y - code.y, a.x - code.x) - Math.hypot(b.y - code.y, b.x - code.x));
    const match = nearby[0];
    if (match) used.add(match);
    if (!match || code.code !== code.text || !validCodes.has(code.code) ||
        Math.min(code.confidence, match.confidence) < 65) toCheck.add(code.code);
    return { code: code.code, qty: match ? qtyToken.exec(match.text)[1] : '?' };
  });
  return {
    lines: pairs.length ? pairs.sort(sortCodes).map(it => it.code + ' ' + it.qty).join('\n') : String(text || '').trim(),
    toCheck: [...toCheck], incomplete: numbers.length !== used.size || !pairs.length
  };
}

export function assessPattern(items, colors, tolerance = 100) {
  const byCode = new Map(colors.map(color => [color.code, color]));
  const rows = items.map(({ code, qty }) => {
    const color = byCode.get(code);
    const stock = color?.stock || 0;
    const transit = color?.transit || 0;
    const margin = color?.stockVerified ? 0 : Math.max(0, tolerance);
    const min = Math.max(0, stock - margin);
    const max = stock + margin;
    let status;
    if (!color?.counted || color.pending) status = 'verify';
    else if (min >= qty) status = 'ready';
    else if (max + transit < qty) status = 'missing';
    else if (max < qty && min + transit >= qty) status = 'transit';
    else status = 'verify';
    return { code, qty, stock, transit, status, gap: Math.max(0, qty - stock - transit), color };
  });
  const missing = rows.filter(row => row.status === 'missing');
  const verify = rows.filter(row => row.status === 'verify');
  const transit = rows.filter(row => row.status === 'transit');
  const status = missing.length ? 'missing' : verify.length ? 'verify' : transit.length ? 'transit' : 'ready';
  return { status, missing, verify, transit, rows };
}
