// 児童手当・子ども手当 受給額計算エンジン
// DOMに依存しない。制度データ（data/jidouteate_history.json）を受け取って計算する。
// 月は「年×12＋(月−1)」の整数（月インデックス）で扱う。

export const ymToIndex = (s) => { const [y, m] = s.split('-').map(Number); return y * 12 + m - 1; };
export const indexToYm = (t) => ({ year: Math.floor(t / 12), month: (t % 12) + 1 });
export const fiscalYearOf = (t) => { const y = Math.floor(t / 12); return t % 12 >= 3 ? y : y - 1; };

const DAY = 864e5;

// 子どもの年齢判定に必要な境界月を前計算する
function prepareChild(child, order) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(child.birth || '');
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const birthTime = Date.UTC(y, mo - 1, d);
  const chk = new Date(birthTime);
  if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d) return null;
  // 法定の年齢到達日 ＝ 誕生日の前日（年齢計算ニ関スル法律）
  const attain = (n) => new Date(Date.UTC(y + n, mo - 1, d) - DAY);
  const under = {}, sy = {};
  return {
    order, birth: child.birth, econ: !!child.econ, birthTime,
    birthMonth: y * 12 + mo - 1,
    // n歳未満である最後の月（到達日を含む月）。月初生まれは到達日が前月末になるため、誕生月から次の区分になる
    underEnd(n) { if (!(n in under)) { const a = attain(n); under[n] = a.getUTCFullYear() * 12 + a.getUTCMonth(); } return under[n]; },
    // n歳に達する日以後の最初の3月31日を含む月（3月）
    schoolYearEnd(n) { if (!(n in sy)) { const a = attain(n); const yy = a.getUTCMonth() <= 2 ? a.getUTCFullYear() : a.getUTCFullYear() + 1; sy[n] = yy * 12 + 2; } return sy[n]; },
  };
}

function parseDateUTC(s) { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }

// 支給対象の年齢等の条件
function eligible(ch, e, t) {
  switch (e.kind) {
    case 'birth_date_on_or_after': return ch.birthTime >= parseDateUTC(e.date);
    case 'age_under': return t <= ch.underEnd(e.age);
    case 'school_year_end': return t <= ch.schoolYearEnd(e.age);
    case 'age_band_to_school_year_end': return t > ch.underEnd(e.min_age) && t <= ch.schoolYearEnd(e.max_school_year_age);
    case 'school_year_age_band': return t > ch.schoolYearEnd(e.after_age) && t <= ch.schoolYearEnd(e.through_age);
    default: throw new Error('未対応の条件: ' + e.kind);
  }
}

// 第何子かを数える対象に入るか
function counted(ch, c, t) {
  if (ch.birthMonth > t) return false;
  if (c.kind === 'age_under') return t <= ch.underEnd(c.age);
  if (c.kind === 'school_year_end') {
    if (c.requires_economic_support) {
      const base = c.economic_support_applies_after_school_year_age ?? 18;
      return t <= ch.schoolYearEnd(base) || (ch.econ && t <= ch.schoolYearEnd(c.age));
    }
    return t <= ch.schoolYearEnd(c.age);
  }
  throw new Error('未対応の算定対象: ' + c.kind);
}

export function createCalculator(data) {
  const periods = data.periods.map((p) => ({
    ...p,
    start: ymToIndex(p.from_month),
    end: p.until_month_exclusive ? ymToIndex(p.until_month_exclusive) : Infinity,
  }));
  const coverageStart = ymToIndex(data.coverage.from_month);
  const asOf = ymToIndex(data.coverage.as_of_month);
  // 計算できる最終月（これより後は制度データの範囲外としてnull）
  const calcThrough = data.coverage.calculable_through_month ? ymToIndex(data.coverage.calculable_through_month) : asOf;
  const periodAt = (t) => periods.find((p) => t >= p.start && t < p.end) || null;

  // 1か月・1人分の金額。戻り値 { yen: number|null, rank }
  function amountFor(p, ch, rank, t) {
    const rule = p.rules.find((r) => rank >= r.birth_order_min && rank <= (r.birth_order_max ?? Infinity) && eligible(ch, r.eligibility, t));
    if (rule) return rule.monthly_yen;
    // どの規則の年齢等の条件にも当てはまらなければ、順位にかかわらず対象外が確定
    if (!p.rules.some((r) => eligible(ch, r.eligibility, t))) return 0;
    return p.unmatched_amount_yen ?? null;
  }

  function rankOf(list, ch, countRule, t) {
    let rank = 0;
    for (const o of list) {
      if (counted(o, countRule, t)) rank++;
      if (o === ch) return counted(ch, countRule, t) ? rank : null;
    }
    return null;
  }

  function calculate(children, endIndex) {
    const list = children.map((c, i) => prepareChild(c, i)).filter(Boolean)
      .sort((a, b) => a.birthTime - b.birthTime || a.order - b.order);
    const results = children.map((c, i) => ({ index: i, valid: false, months: [], total: 0, knownTotal: 0, unknownMonths: 0 }));
    for (const ch of list) {
      const r = results[ch.order]; r.valid = true;
      const from = Math.max(ch.birthMonth + 1, coverageStart); // 出生の翌月分から（適時申請を仮定）
      for (let t = from; t <= endIndex; t++) {
        const p = periodAt(t);
        if (!p) { r.months.push({ t, yen: null, rank: null, period: null, beyond: true }); continue; }
        const beyond = t > calcThrough;
        let yen, rank = null;
        if (beyond) { yen = null; }
        else if (p.count_eligibility) {
          rank = rankOf(list, ch, p.count_eligibility, t);
          yen = rank == null ? 0 : amountFor(p, ch, rank, t);
        } else if (p.count_candidates && p.count_candidates.length) {
          const vals = p.count_candidates.map((c) => { const k = rankOf(list, ch, c, t); return k == null ? 0 : amountFor(p, ch, k, t); });
          yen = vals.every((v) => v !== null && v === vals[0]) ? vals[0] : null;
        } else {
          // 子ども手当（2010年4月〜2011年9月）など、順位を使わない期間
          yen = amountFor(p, ch, 1, t);
        }
        if (yen === 0) continue;
        r.months.push({ t, yen, rank, period: periods.indexOf(p), beyond });
      }
      for (const m of r.months) { if (m.yen == null) r.unknownMonths++; else r.knownTotal += m.yen; }
      r.total = r.unknownMonths ? null : r.knownTotal;
    }
    return { children: results, endIndex, asOfIndex: asOf, calcThroughIndex: calcThrough };
  }

  return { calculate, periods, coverageStart, asOfIndex: asOf, calcThroughIndex: calcThrough };
}

// 年度ごとに集計する
export function summarizeByFiscalYear(result) {
  const years = new Map();
  for (const r of result.children) {
    for (const m of r.months) {
      const fy = fiscalYearOf(m.t);
      if (!years.has(fy)) years.set(fy, { fy, byChild: {}, unknownByChild: {}, months: new Map() });
      const y = years.get(fy);
      if (m.yen == null) y.unknownByChild[r.index] = (y.unknownByChild[r.index] || 0) + 1;
      else y.byChild[r.index] = (y.byChild[r.index] || 0) + m.yen;
      if (!y.months.has(m.t)) y.months.set(m.t, {});
      y.months.get(m.t)[r.index] = m;
    }
  }
  return [...years.values()].sort((a, b) => a.fy - b.fy);
}
