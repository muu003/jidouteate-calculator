// 画面の処理。計算は engine.js、制度データは data/jidouteate_history.json。
// 入力内容はこのページの変数にだけ持ち、外部送信やブラウザー保存（localStorage等）はしない。
import { createCalculator, summarizeByFiscalYear, indexToYm } from './engine.js';

const $ = (s) => document.querySelector(s);
const COLS = ['--c1', '--c2', '--c3', '--c4', '--c5'];
const col = (i) => `var(${COLS[i % COLS.length]})`;
const yen = (n) => n.toLocaleString('ja-JP') + '円';
const num = (n) => n.toLocaleString('ja-JP');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const era = (y) => (y >= 2019 ? (y === 2019 ? '令和元' : '令和' + (y - 2018)) : y >= 1989 ? (y === 1989 ? '平成元' : '平成' + (y - 1988)) : '昭和' + (y - 1925));
const ymText = (t) => { const { year, month } = indexToYm(t); return `${year}年${month}月`; };
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// 計算基準：ブラウザーの現在年月（今月分まで）。ただし制度データの計算できる最終月を超えない
const now = new Date();
const NOW = now.getFullYear() * 12 + now.getMonth();
let END = NOW;

let kids = [{ birth: '', econ: true }];
let calc = null, data = null, last = null, selFY = null;

function childLabel(i) { return `子ども${i + 1}`; }

function drawKids() {
  const max = todayStr();
  $('#kids').innerHTML = kids.map((k, i) => `<div class="kid">
    <span class="sw" style="background:${col(i)}"></span>
    <div><label for="b${i}">${childLabel(i)}の生年月日</label><br>
      <input type="date" id="b${i}" data-i="${i}" min="1950-01-01" max="${max}" value="${esc(k.birth)}"></div>
    <button class="del" type="button" data-del="${i}" aria-label="${childLabel(i)}を削除">削除</button>
    <label class="chk"><input type="checkbox" data-e="${i}" ${k.econ ? 'checked' : ''}>大学生年代（18歳の年度末後〜22歳の年度末）の間も親が経済的に負担している</label>
    <div class="err" id="err${i}" role="alert"></div>
  </div>`).join('');
}

function validBirth(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d && s <= todayStr() && y >= 1950;
}

function compute() {
  if (!calc) return;
  kids.forEach((k, i) => { const e = document.getElementById('err' + i); if (e) e.textContent = k.birth && !validBirth(k.birth) ? '1950年以降、今日までの日付を入れてください。' : ''; });
  const input = kids.map((k) => (validBirth(k.birth) ? { birth: k.birth, econ: k.econ } : { birth: '' }));
  const result = calc.calculate(input, END);
  const years = summarizeByFiscalYear(result);
  last = { result, years };
  const ch = result.children;
  const anyValid = ch.some((c) => c.valid);
  const anyUnknown = ch.some((c) => c.unknownMonths > 0);
  const known = ch.reduce((s, c) => s + c.knownTotal, 0);

  $('#total').textContent = !anyValid ? '—' : anyUnknown ? '算出不可' : yen(known);
  $('#per').innerHTML = kids.map((k, i) => {
    const c = ch[i];
    const v = !c.valid ? '未入力' : c.unknownMonths ? `${yen(c.knownTotal)}＋不明${c.unknownMonths}か月` : yen(c.total);
    return `<li><span>${childLabel(i)}${c.valid ? `（${esc(k.birth.replaceAll('-', '/'))}生）` : ''}</span><span class="num">${v}</span></li>`;
  }).join('');
  $('#asof').textContent = `${ymText(END)}分までを集計`;
  const notes = [];
  if (anyUnknown) notes.push(`制度データで金額を確定できない月があります（算出できた分の小計：${yen(known)}）。`);
  if (NOW > END) notes.push(`制度データで計算できる${ymText(END)}分までを集計しています。それより後の月は、制度データを更新すると計算できるようになります。`);
  $('#notice').innerHTML = notes.map((n) => `<div class="notice">${esc(n)}</div>`).join('');

  if (!years.length) {
    $('#tbl').innerHTML = `<tbody><tr><td class="empty">${anyValid ? '入力した生年月日では、受け取れる月がありませんでした。' : '生年月日を入れると、ここに年度ごとの受給額が並びます。'}</td></tr></tbody>`;
    $('#detail').innerHTML = '';
    return;
  }
  if (selFY != null && !years.some((y) => y.fy === selFY)) selFY = null;
  const rowTotal = (y) => Object.values(y.byChild).reduce((a, b) => a + b, 0);
  const mx = Math.max(...years.map(rowTotal), 1);
  const cell = (y, i) => {
    const v = y.byChild[i], u = y.unknownByChild[i];
    if (u) return `<td class="num unk">${v ? num(v) : ''}＋不明${u}か月</td>`;
    return `<td class="num">${v ? num(v) : '—'}</td>`;
  };
  $('#tbl').innerHTML = `<thead><tr><th>年度</th>${kids.map((_, i) => `<th>${childLabel(i)}</th>`).join('')}<th>合計</th><th class="barc"><span class="mut" style="font-weight:400">内訳</span></th></tr></thead>
  <tbody>${years.map((y) => { const t = rowTotal(y); return `<tr data-f="${y.fy}" class="${y.fy === selFY ? 'on' : ''}" tabindex="0" aria-label="${y.fy}年度の明細を表示">
    <td class="num">${y.fy}年度<span class="mut">（${era(y.fy)}）</span></td>${kids.map((_, i) => cell(y, i)).join('')}
    <td class="num"><b>${num(t)}</b></td>
    <td class="barc"><div class="bar" style="width:${(t / mx) * 100}%">${kids.map((_, i) => (y.byChild[i] ? `<i style="width:${(y.byChild[i] / t) * 100}%;background:${col(i)}"></i>` : '')).join('')}</div></td></tr>`; }).join('')}</tbody>
  <tfoot><tr><td>累計</td>${kids.map((_, i) => `<td class="num">${ch[i].valid ? num(ch[i].knownTotal) : '—'}</td>`).join('')}<td class="num">${num(known)}</td><td class="barc"></td></tr></tfoot>`;
  drawDetail();
}

function drawDetail() {
  const y = last && last.years.find((v) => v.fy === selFY);
  if (!y) { $('#detail').innerHTML = ''; return; }
  const ts = [...y.months.keys()].sort((a, b) => a - b);
  const periods = calc.periods;
  $('#detail').innerHTML = `<h3>${y.fy}年度（${era(y.fy)}年度）の月別明細</h3>
  <div class="scroll"><table><thead><tr><th>月分</th>${kids.map((_, i) => `<th>${childLabel(i)}</th>`).join('')}<th>合計</th><th style="text-align:left">適用した制度</th></tr></thead><tbody>
  ${ts.map((t) => {
    const row = y.months.get(t);
    const any = Object.values(row)[0];
    const sum = Object.values(row).reduce((s, m) => s + (m.yen || 0), 0);
    const label = any.period != null && !any.beyond ? periods[any.period].label : '制度データの範囲外';
    return `<tr><td class="num">${ymText(t)}</td>${kids.map((_, i) => {
      const m = row[i];
      if (!m) return '<td class="mut">—</td>';
      if (m.yen == null) return '<td class="unk">不明</td>';
      return `<td class="num">${num(m.yen)}${m.rank ? `<span class="mut">（第${m.rank}子）</span>` : ''}</td>`;
    }).join('')}<td class="num">${num(sum)}</td><td class="lab">${esc(label)}</td></tr>`;
  }).join('')}</tbody></table></div>
  <p class="mut" style="font-size:13px;margin:8px 0 0">（第○子）は、その月に数えの対象になっていた兄姉の中での順番です。子ども手当（2010年4月〜2011年9月）は順番を使わないため表示していません。</p>`;
}

// 制度の区切り：標準の月額の規則が変わった時点だけを表示
const SY = { 6: '義務教育就学前', 9: '小学3年修了前', 12: '小学校修了前', 15: '中学校修了前', 18: '18歳の年度末まで' };
function ruleText(r) {
  const e = r.eligibility;
  const who = r.birth_order_max == null ? (r.birth_order_min === 1 ? '' : `第${r.birth_order_min}子以降`) : r.birth_order_min === r.birth_order_max ? `第${r.birth_order_min}子` : `第${r.birth_order_min}〜${r.birth_order_max}子`;
  const when = e.kind === 'birth_date_on_or_after' ? `${e.date.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1年$2月$3日')}以後生まれ`
    : e.kind === 'age_under' ? `${e.age}歳未満`
    : e.kind === 'school_year_end' ? (SY[e.age] || `${e.age}歳の年度末まで`)
    : e.kind === 'age_band_to_school_year_end' ? `${e.min_age}歳〜${SY[e.max_school_year_age] || e.max_school_year_age + '歳の年度末'}`
    : e.kind === 'school_year_age_band' ? '中学生' : '';
  return `${[when, who].filter(Boolean).join('・')} ${num(r.monthly_yen)}円`;
}
function drawTimeline() {
  const shown = [];
  let prev = '';
  for (const p of data.periods) {
    // 月額の規則・兄姉の数え方・制度名（児童手当／子ども手当）のどれかが変わった時点
    const key = JSON.stringify([p.rules, p.count_eligibility, p.label.split('（')[0]]);
    if (key === prev) continue;
    prev = key; shown.push(p);
  }
  $('#tl').innerHTML = shown.map((p) => `<li><b class="num">${p.from_month.replace(/^(\d+)-0?(\d+)$/, '$1年$2月')}〜</b><span>${esc(p.change || p.label)}<small>${p.rules.map((r) => esc(ruleText(r))).join('／')}</small></span></li>`).join('');
}

function tsvText() {
  const { years, result } = last;
  const head = ['年度', ...kids.map((_, i) => childLabel(i)), '合計'];
  const rows = years.map((y) => { const v = kids.map((_, i) => y.byChild[i] || 0); return [`${y.fy}年度`, ...v, v.reduce((a, b) => a + b, 0)]; });
  const tot = kids.map((_, i) => result.children[i].knownTotal);
  return [head, ...rows, ['累計', ...tot, tot.reduce((a, b) => a + b, 0)], [`${ymText(END)}分までを集計（標準額）`]].map((r) => r.join('\t')).join('\n');
}

// イベント
document.addEventListener('input', (e) => { const i = e.target.dataset.i; if (i !== undefined) { kids[i].birth = e.target.value; compute(); } });
document.addEventListener('change', (e) => {
  const i = e.target.dataset.i; if (i !== undefined) { kids[i].birth = e.target.value; compute(); }
  const j = e.target.dataset.e; if (j !== undefined) { kids[j].econ = e.target.checked; compute(); }
});
document.addEventListener('click', (e) => {
  const d = e.target.closest('[data-del]');
  if (d) { kids.splice(+d.dataset.del, 1); if (!kids.length) kids = [{ birth: '', econ: true }]; drawKids(); compute(); return; }
  const tr = e.target.closest('#tbl tr[data-f]');
  if (tr) { selFY = +tr.dataset.f; compute(); $('#detail').scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }
});
document.addEventListener('keydown', (e) => { const tr = e.target.closest?.('#tbl tr[data-f]'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); tr.click(); } });
$('#add').addEventListener('click', () => { kids.push({ birth: '', econ: true }); drawKids(); compute(); document.getElementById('b' + (kids.length - 1))?.focus(); });
$('#copy').addEventListener('click', async () => {
  if (!last || !last.years.length) { $('#msg').textContent = '先に生年月日を入れてください'; return; }
  const text = tsvText();
  try { await navigator.clipboard.writeText(text); $('#msg').textContent = 'コピーしました'; $('#tsv').style.display = 'none'; }
  catch { const ta = $('#tsv'); ta.value = text; ta.style.display = 'block'; ta.select(); $('#msg').textContent = '自動でコピーできなかったため、下の欄からコピーしてください'; }
});

// 起動
drawKids();
fetch('data/jidouteate_history.json', { cache: 'no-cache' })
  .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then((json) => {
    data = json; calc = createCalculator(json);
    END = Math.min(NOW, calc.calcThroughIndex);
    $('#range').textContent = `今月分まで（制度データで計算できるのは${ymText(calc.calcThroughIndex)}分まで）`;
    drawTimeline();
    const ym = (s) => s.replace(/^(\d+)-0?(\d+)$/, '$1年$2月');
    $('#foot').textContent = `制度データ：v${json.schema_version}（${ym(json.coverage.as_of_month)}時点の制度で確認。${ym(json.coverage.from_month)}分〜${ym(json.coverage.calculable_through_month || json.coverage.as_of_month)}分を計算できます）。計算は所得制限の範囲内の標準額です。`;
    compute();
  })
  .catch(() => {
    $('#asof').textContent = '制度データを読み込めませんでした。ページを再読み込みしてください。（ファイルを直接開いた場合は、READMEの「手元での確認」の方法で開いてください）';
  });
