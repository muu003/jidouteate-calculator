// 計算エンジンの検証テスト（依存なし）  実行: node tests/engine.test.js
// 1. 手計算で確かめた世帯の金額
// 2. 1972年1月〜2000年5月：条文の「世帯の手当額の式」とエンジンの子別配分の合計が、各月で一致するか（ランダム世帯）
import { readFileSync } from 'node:fs';
import { createCalculator, ymToIndex, summarizeByFiscalYear } from '../js/engine.js';

const data = JSON.parse(readFileSync(new URL('../data/jidouteate_history.json', import.meta.url), 'utf8'));
const calc = createCalculator(data);
let failed = 0, passed = 0;
const eq = (name, got, want) => { if (got === want) passed++; else { failed++; console.error(`NG ${name}: got ${got}, want ${want}`); } };

// ---------- 1. 手計算ケース（2026年12月分まで） ----------
const END = ymToIndex('2026-12');
const totals = (kids) => calc.calculate(kids, END).children.map((c) => c.total);
const fy = (kids, i, year) => summarizeByFiscalYear(calc.calculate(kids, END)).find((y) => y.fy === year)?.byChild[i] ?? 0;

// 2010年5月15日生まれ1人：子ども手当13,000円×10か月から始まり、2011年10月から3歳未満15,000円
eq('1人 2010-05-15 総額', totals([{ birth: '2010-05-15' }])[0], 2138000);
eq('1人 2010-05-15 2011年度', fy([{ birth: '2010-05-15' }], 0, 2011), 13000 * 6 + 15000 * 6);
eq('1人 2010-05-15 2013年度', fy([{ birth: '2010-05-15' }], 0, 2013), 15000 * 2 + 10000 * 10);
// 1日生まれは誕生月から次の区分（2023年6月から10,000円）
eq('1日生まれ 2023年度', fy([{ birth: '2020-06-01' }], 0, 2023), 15000 * 2 + 10000 * 10);
// 1970年代の3人きょうだい：第3子のみ。1987年4月に経過措置（昭和53年4月2日以後生まれ）で対象外
eq('1976生 第3子', totals([{ birth: '1970-06-10' }, { birth: '1973-02-01' }, { birth: '1976-08-20' }])[2], 635000);
// 兄が18歳の年度末で数えから外れ、第3子→第2子（2009年度から5,000円）
const wide = [{ birth: '1990-05-10' }, { birth: '1995-07-01' }, { birth: '2005-04-01' }];
eq('第3子→第2子 2008年度', fy(wide, 2, 2008), 120000);
eq('第3子→第2子 2009年度', fy(wide, 2, 2009), 60000);
eq('1995-07-01生 総額', totals(wide)[1], 621000);
eq('2005-04-01生 総額', totals(wide)[2], 1784000);
// 2024年10月以降の多子加算：長子が大学生年代で経済的負担あり→第3子30,000円
const k3 = (econ) => [{ birth: '2004-05-10', econ }, { birth: '2008-07-01', econ }, { birth: '2020-04-02', econ }];
eq('多子加算なし 2024年度', fy(k3(false), 2, 2024), 120000);
eq('多子加算あり 2024年度', fy(k3(true), 2, 2024), 60000 + 180000);
eq('多子加算あり 総額', totals(k3(true))[2], 1520000);
eq('多子加算なし 総額', totals(k3(false))[2], 980000);
// 双子（1992年、平成3年1月2日以後生まれのみの世帯：第1号イ 5,000円×2）
const twins = calc.calculate([{ birth: '1991-06-10' }, { birth: '1991-06-10' }], ymToIndex('1992-01'));
const jan92 = (r) => r.children.reduce((s, c) => s + (c.months.find((m) => m.t === ymToIndex('1992-01'))?.yen || 0), 0);
eq('1992年1月 双子', jan92(twins), 10000);
// 計算できる最終月（2027年3月）まで計算し、その後はnull
const tail = calc.calculate([{ birth: '2020-06-01' }], ymToIndex('2027-04')).children[0];
eq('2027年3月分は計算', tail.months.find((m) => m.t === ymToIndex('2027-03'))?.yen, 10000);
eq('2027年4月分は範囲外', tail.months.find((m) => m.t === ymToIndex('2027-04'))?.yen, null);
// 不正な日付は計算しない
eq('不正な日付', calc.calculate([{ birth: '2021-02-30' }], END).children[0].valid, false);

// ---------- 2. 条文の世帯額の式との照合 ----------
const DAY = 864e5;
const attainMonth = (b, n) => { const a = new Date(Date.UTC(b.y + n, b.m - 1, b.d) - DAY); return a.getUTCFullYear() * 12 + a.getUTCMonth(); };
const syEnd = (b, n) => { const a = new Date(Date.UTC(b.y + n, b.m - 1, b.d) - DAY); return (a.getUTCMonth() <= 2 ? a.getUTCFullYear() : a.getUTCFullYear() + 1) * 12 + 2; };
const under = (b, n, t) => t <= attainMonth(b, n);
const sy = (b, n, t) => t <= syEnd(b, n);
const bornOnOrAfter = (b, s) => Date.UTC(b.y, b.m - 1, b.d) >= Date.UTC(...s.split('-').map((v, i) => (i === 1 ? v - 1 : +v)));
const T = ymToIndex;
const pos = (x) => Math.max(0, x);

// 各月の「世帯の手当額」（標準額）。kids は出生月より後（＝前月以前に生まれた）の子のみ
function lawAmount(t, all) {
  const kids = all.filter((b) => b.bm < t && (t < T('1995-04') ? under(b, 18, t) : sy(b, 18, t)));
  const n = kids.length;
  const cnt = (f) => kids.filter(f).length;
  if (t < T('1986-06')) { // 昭和46年法律第73号 第6条・附則第2条
    const Y = t < T('1973-04') ? (b) => bornOnOrAfter(b, '1967-01-02') : t < T('1974-04') ? (b) => bornOnOrAfter(b, '1963-04-02') : (b) => sy(b, 15, t);
    const unit = t < T('1974-10') ? 3000 : t < T('1975-10') ? 4000 : 5000;
    const nY = cnt(Y);
    if (!(n >= 3 && nY >= 1)) return 0;
    return unit * pos(nY - (nY === n ? 2 : n - nY === 1 ? 1 : 0));
  }
  if (t < T('1992-01')) { // 昭和60年法律第74号 第6条・附則第2条
    let A, B;
    if (t < T('1987-04')) { A = (b) => bornOnOrAfter(b, '1984-06-02'); B = (b) => sy(b, 15, t); }
    else if (t < T('1988-04')) { A = (b) => bornOnOrAfter(b, '1983-04-02'); B = (b) => bornOnOrAfter(b, '1978-04-02'); }
    else { A = (b) => sy(b, 6, t); B = A; }
    const nA = cnt(A), nB = cnt(B);
    const ok = t < T('1988-04') ? (nA >= 1 && n >= 2) || (nB >= 1 && n >= 3) : nA >= 1 && n >= 2;
    if (!ok) return 0;
    if (nA === n) return pos(5000 * (nA - 1) - 2500);
    if (n - nA === 1) return pos(5000 * nA - 2500);
    return 5000 * pos(nB - (nB === n ? 2 : n - nB === 1 ? 1 : 0));
  }
  if (t < T('1994-01')) { // 平成3年法律第54号 第6条・附則第2条
    const F = (b) => bornOnOrAfter(b, '1991-01-02');
    const age = t < T('1993-01') ? 5 : 4;
    const nF = cnt(F), nU = cnt((b) => under(b, age, t));
    if (!(nF >= 1 || (nU >= 1 && n >= 2))) return 0;
    if (nF === n) return n <= 2 ? 5000 * n : 10000 * n - 10000;
    const nonU = n - nU;
    return pos(nonU === 0 ? 10000 * (nU - 1) - 5000 : nonU === 1 ? 10000 * nU - 5000 : 10000 * nU);
  }
  if (t < T('2000-06')) { // 平成3年法律第54号による本則（3歳未満）
    const nU = cnt((b) => under(b, 3, t));
    if (nU < 1) return 0;
    if (nU === n) return n <= 2 ? 5000 * n : 10000 * n - 10000;
    return n - nU === 1 ? 10000 * nU - 5000 : 10000 * nU;
  }
  throw new Error('range');
}

// 乱数（再現性のため固定シード）
let seed = 20261207;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const randDate = (from, to) => { const x = new Date(from + rnd() * (to - from)); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() }; };
const fmt = (b) => `${b.y}-${String(b.m).padStart(2, '0')}-${String(b.d).padStart(2, '0')}`;

const HOUSEHOLDS = 4000, START = T('1972-01'), STOP = T('2000-05');
let mismatches = 0, checks = 0;
for (let h = 0; h < HOUSEHOLDS; h++) {
  const n = 1 + Math.floor(rnd() * 6);
  let cur = Date.UTC(1950, 0, 1) + rnd() * (Date.UTC(1999, 0, 1) - Date.UTC(1950, 0, 1));
  const births = [];
  for (let i = 0; i < n; i++) {
    const x = new Date(cur);
    // 月初・4月1日・4月2日・2月29日も混ぜる
    const r = rnd();
    let b = { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
    if (r < 0.1) b.d = 1; else if (r < 0.15) { b.m = 4; b.d = 1; } else if (r < 0.2) { b.m = 4; b.d = 2; }
    births.push(b);
    // 8%は双子（同日）。25%は年の離れたきょうだい（最大12年）も混ぜる
    if (rnd() > 0.08) cur += rnd() * (rnd() < 0.25 ? 12 : 6) * 365 * DAY;
  }
  births.forEach((b) => { b.bm = b.y * 12 + b.m - 1; });
  const res = calc.calculate(births.map((b) => ({ birth: fmt(b) })), STOP);
  const byMonth = new Map();
  res.children.forEach((c) => c.months.forEach((m) => byMonth.set(m.t, (byMonth.get(m.t) || 0) + m.yen)));
  for (let t = START; t <= STOP; t++) {
    checks++;
    const want = lawAmount(t, births), got = byMonth.get(t) || 0;
    if (want !== got) { mismatches++; if (mismatches <= 5) console.error('NG 条文照合', births.map(fmt).join(','), `${Math.floor(t / 12)}-${t % 12 + 1}`, 'engine', got, 'law', want); }
  }
}
eq('条文の世帯額式との照合（不一致月数）', mismatches, 0);
console.log(`条文照合: ${HOUSEHOLDS}世帯 × ${STOP - START + 1}か月 = ${checks}件`);
console.log(failed ? `失敗 ${failed}件 / 成功 ${passed}件` : `すべて成功（${passed}件）`);
process.exit(failed ? 1 : 0);
