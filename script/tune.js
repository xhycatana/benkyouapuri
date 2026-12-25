// 記憶モデルの自動調整。自分の解答履歴から、忘却曲線の設定を当てはめる。
// ----------------------------------------------------------------------
// 解答履歴（history/）には、解答ごとに「いつ・どの問題を・正解したか」が残っている。
// これを問題ごとに時間順に再生して、「そのとき、何%で思い出せると予測していたか」と「実際はどうだったか」を突き合わせる。
// 予測の当たり具合は、対数損失（小さいほど良い）で測る。
//
// 合わせるのは、式（memory.js の srsRetrievability）の数値だけで、式の形は変えない。
// 動かす数値: 伸び（ease）・残す割合（lapseKeep）・初回の寿命（firstInterval）・解き直しの失敗（retryPenalty）
//
// 過学習（手元のデータにだけ当てはまって、これから解く問題には当たらなくなること）を避けるため、次のことをしている。
//   ・動かすのは、意味のある4つの数値だけ
//   ・問題を5組に分けて、4組で数値を当てはめ、残りの1組（当てはめに一切使っていない問題）で、当たり具合を測る。これを5回行う
//     （問題ごとに分けるのは、「見ていない問題にも当たるか」を直接測れるため。履歴を、時間の前半・後半で分けると、
//       復習が深く進んだあとの寿命の伸び方を、前半だけでは決められず、検証が実際より悪く出る）
//   ・いまの数値からの離れ具合に罰を付ける（データが少ないときに、極端な値にならないように）
//   ・いまの数値との差が、偶然とは考えにくい（標準誤差の 2.5 倍以上）ときだけ「おすすめ」にする。そうでなければ「いまのままでよい」と答える
//   ・結果は見せるだけ。数値を書き換えるのは、本人が「この設定にする」を押したときだけ（元にも戻せる）
// 「基準」（何も予測せず、いつも平均の正答率を答える）は、式がこれより当たらないときに注意を出すためだけに使う。

const TUNE_DAY_MS = 86400000;
const TUNE_BOUNDS = {
  ease: [1.3, 4.0], lapseKeep: [0, 0.6], firstInterval: [0.25, 7], retryPenalty: [0.3, 1.0]
};
// 採点の対象は、設定（伸び・残す割合など）に関わらず、同じ解答にそろえる。これが設定で変わると、「難しい解答を、採点から外せる設定」が、見かけだけ有利になってしまう。
// 外すのは、「まだ一度も正解したことがない問題」の解答だけ（初めて間違えた直後の寿命は、どの設定でも同じになり、設定の良し悪しを測れないため）。
const TUNE_P_CLIP = 0.01;             // 予測は、1%〜99% に収めて採点する（極端な予測が、1回で損失を大きくしすぎないように）
const TUNE_PRIOR_WEIGHT = 25;         // いまの設定からの離れ具合への罰の強さ（範囲の全体の離れ具合 1 で、25）
const TUNE_FOLDS = 5;                 // 問題を、この数の組に分けて、検証する
const TUNE_MIN_SCORED = 120;          // 採点できる解答が、これより少ないときは、調整しない
const TUNE_MIN_ITEMS = 25;            // 問題の数が、これより少ないときは、調整しない（5組に分けると、1組が小さすぎる）
const TUNE_MIN_Z = 2.5;               // 検証での損失の改善が、ばらつき（標準誤差）の、これだけ倍以上あるときだけ、おすすめにする（偶然を、おすすめにしないため）
const TUNE_MIN_REL = 0.01;            // かつ、損失が、相対的に 1% 以上減っていること

// --- 履歴を、問題ごとの時間順の列にする ---
// raw: サーバーの kind=historyall の返事 { q: [...], e: [[問題の番号, 日時(ms), 正解(1/0), 前回からの経過日数, そのときの寿命]…] }
function tuneBuildSequences(raw) {
  const by = {};
  (raw.e || []).forEach(function (r) {
    const k = r[0];
    if (!by[k]) by[k] = [];
    by[k].push({ t: r[1], c: r[2] ? 1 : 0, e: (typeof r[3] === 'number') ? r[3] : null, l: (typeof r[4] === 'number' && r[4] > 0) ? r[4] : null,
      r: (typeof r[5] === 'number' && r[5] > 0) ? r[5] : 0 });   // r: 解き直しで、また間違えた回数（記録が無ければ 0）
  });
  return Object.keys(by).map(function (k, i) { const s = by[k].sort(function (a, b) { return a.t - b.t; }); s.id = i; return s; });
}

// 履歴を再生して、採点する。th: { ease, lapseKeep, firstInterval, retryPenalty }
// 採点するのは、時刻が [from, to) の解答のうち、前回の解答があって、予測できるもの。
// 戻り値: { n, loss（合計）, sumP（予測の合計）, sumC（正解の数）, finalLife: { 問題の番号: 最後の寿命 } }
function tuneReplay(seqs, th, retryBoost, from, to, wantFinal, perObs) {
  let n = 0, loss = 0, sumP = 0, sumC = 0;
  const losses = perObs ? [] : null;   // 採点した解答ごとの損失 { item: 問題の列の番号, v: 損失 }（設定が違っても、同じ解答が、同じ順に並ぶ）
  const finals = wantFinal ? [] : null;
  seqs.forEach(function (seq, seqIdx) {
    let life = 0, last = null, everCorrect = false;
    seq.forEach(function (en, idx) {
      // 履歴が始まる前から解いていた問題は、最初の記録に、そのときの寿命と経過日数が残っている。そこから始める
      if (idx === 0 && en.e !== null && en.l !== null) { life = en.l; last = en.t - en.e * TUNE_DAY_MS; everCorrect = true; }
      let p = null;
      if (last !== null && life > 0) p = srsRetrievability((en.t - last) / TUNE_DAY_MS, life);
      if (p !== null && everCorrect && en.t >= from && en.t < to) {
        const pc = Math.min(1 - TUNE_P_CLIP, Math.max(TUNE_P_CLIP, p));
        const l1 = -(en.c ? Math.log(pc) : Math.log(1 - pc));
        loss += l1;
        if (losses) losses.push({ item: (seq.id !== undefined ? seq.id : seqIdx), v: l1 });
        sumP += pc; sumC += en.c; n++;
      }
      // 寿命の更新（memory.js の updateSrsMetrics と同じ）
      if (en.c) {
        everCorrect = true;
        life = (life > 0 && last !== null)
          ? Math.max(life * th.ease, th.firstInterval)
          : th.firstInterval;
      } else {
        life = Math.max((life > 0 ? life : 0) * th.lapseKeep, MIN_LIFESPAN_DAYS);
        // 間違えた問題は、その場で解き直して、正解すると、寿命がわずかに伸びる（解き直しそのものは履歴に残らないが、起きるものとして扱う）。
        // 解き直しで、また間違えた回数（en.r）があれば、その分、寿命が縮む（retryPenalty。memory.js の updateSrsMetrics と同じ）
        life *= retryBoost * Math.pow(th.retryPenalty, en.r);
      }
      last = en.t;
    });
    if (finals) finals.push(life);
  });
  return { n: n, loss: loss, sumP: sumP, sumC: sumC, finalLives: finals, losses: losses };
}

// --- 当てはめ ---
function tuneGrid(key) {
  const out = [];
  if (key === 'ease') for (let v = 1.3; v <= 4.0001; v += 0.05) out.push(Math.round(v * 100) / 100);
  else if (key === 'lapseKeep') for (let v = 0; v <= 0.6001; v += 0.025) out.push(Math.round(v * 1000) / 1000);
  else if (key === 'firstInterval') for (let v = 0.25; v <= 7.001; v *= 1.15) out.push(Math.round(v * 100) / 100);
  else if (key === 'retryPenalty') for (let v = 0.3; v <= 1.0001; v += 0.05) out.push(Math.round(v * 100) / 100);
  return out;
}

// いまの設定からの離れ具合への罰。範囲の全体を 1 として、離れ具合の2乗（初回の寿命は、対数で測る）
function tunePenalty(th, center) {
  let s = 0;
  Object.keys(TUNE_BOUNDS).forEach(function (k) {
    const lo = TUNE_BOUNDS[k][0], hi = TUNE_BOUNDS[k][1];
    const d = (k === 'firstInterval')
      ? (Math.log(th[k]) - Math.log(center[k])) / (Math.log(hi) - Math.log(lo))
      : (th[k] - center[k]) / (hi - lo);
    s += d * d;
  });
  return TUNE_PRIOR_WEIGHT * s;
}

// 1つずつ値を動かして、よくなる方へ進める（座標降下）。free: 動かす設定。start: 出発点（いくつか試して、いちばん良いもの）
function tuneFit(seqs, free, starts, center, retryBoost, from, to) {
  const objective = function (th) { return tuneReplay(seqs, th, retryBoost, from, to, false).loss + tunePenalty(th, center); };
  let bestAll = null, bestObj = Infinity;
  starts.forEach(function (st) {
    let best = Object.assign({}, st);
    let obj = objective(best);
    for (let pass = 0; pass < 8; pass++) {
      let improved = false;
      free.forEach(function (k) {
        tuneGrid(k).forEach(function (v) {
          if (v === best[k]) return;
          const cand = Object.assign({}, best);
          cand[k] = v;
          const o = objective(cand);
          if (o < obj - 1e-9) { best = cand; obj = o; improved = true; }
        });
      });
      if (!improved) break;
    }
    if (obj < bestObj) { bestObj = obj; bestAll = best; }
  });
  return bestAll;
}

// 検証: 後半の、1解答あたりの損失と、予測と実際の平均
function tuneScore(seqs, th, retryBoost, from, to) {
  const r = tuneReplay(seqs, th, retryBoost, from, to, false);
  return { n: r.n, loss: r.n ? r.loss / r.n : null, meanP: r.n ? r.sumP / r.n : null, meanC: r.n ? r.sumC / r.n : null };
}

// 2通りの数値の、損失の差（base − cand。正なら、cand が良い）が、偶然とは考えにくいかを調べる。
// la・lb: 同じ解答どうしを、同じ順に並べた、解答ごとの損失 { item, v }。
// 差の平均を、標準誤差で割る。同じ問題の解答は、互いに似ているので、標準誤差は、問題ごとにまとめて見積もる
// （解答ごとに独立だとすると、偶然を、本物と見間違えやすい）
function tunePairedLosses(la, lb) {
  const n = la.length;
  if (n === 0 || n !== lb.length) return { z: 0, gain: 0, n: n };
  const perItem = {};
  let sum = 0, sumBase = 0;
  for (let i = 0; i < n; i++) {
    const d = la[i].v - lb[i].v;
    sum += d; sumBase += la[i].v;
    const k = la[i].item;
    if (!perItem[k]) perItem[k] = { d: 0, m: 0 };
    perItem[k].d += d; perItem[k].m += 1;
  }
  const mean = sum / n;
  const items = Object.keys(perItem).map(function (k) { return perItem[k]; });
  const g = items.length;
  let ss = 0;
  items.forEach(function (it) { const r = it.d - mean * it.m; ss += r * r; });
  const se = g > 1 ? Math.sqrt(g / (g - 1) * ss) / n : Infinity;
  return { z: se > 0 ? mean / se : 0, gain: (sum / sumBase), n: n };
}

// 問題を、番号順に並べ替えたあと、組に割り当てる（毎回同じ結果になる乱数で）。戻り値: 問題ごとの組の番号
function tuneAssignFolds(count, folds) {
  let s = 12345;
  const rand = function () { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  const order = Array.from({ length: count }, function (_, i) { return i; });
  for (let i = count - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const tmp = order[i]; order[i] = order[j]; order[j] = tmp; }
  const fold = new Array(count);
  order.forEach(function (idx, pos) { fold[idx] = pos % folds; });
  return fold;
}

// 全体の流れ。current: いまの設定（memorySettings）。戻り値は、画面に出す結果
function tuneRun(raw, current) {
  const seqs = tuneBuildSequences(raw);
  const retry = current.retryBoost;
  const cur = { ease: current.ease, lapseKeep: current.lapseKeep, firstInterval: current.firstInterval, retryPenalty: current.retryPenalty };
  const defaults = { ease: 2.5, lapseKeep: 0.2, firstInterval: 1.0, retryPenalty: 1.0 };
  const retryEntries = (raw.e || []).filter(function (r) { return typeof r[5] === 'number' && r[5] > 0; }).length;
  const result = { entries: (raw.e || []).length, questions: seqs.length, scoredAll: 0, current: cur, status: '', candidates: [], retryEntries: retryEntries };

  const all = tuneScore(seqs, cur, retry, -Infinity, Infinity);
  result.scoredAll = all.n;
  if (all.n < TUNE_MIN_SCORED || seqs.length < TUNE_MIN_ITEMS) { result.status = 'few'; return result; }

  const free = ['ease', 'lapseKeep', 'firstInterval', 'retryPenalty'];
  const starts = [cur, defaults];

  // 検証: 問題を TUNE_FOLDS 組に分けて、1組ずつ、残りで当てはめて測る。解答ごとの損失を、全部の組で集める
  const foldOf = tuneAssignFolds(seqs.length, TUNE_FOLDS);
  const oof = {};
  ['cur', 'fit'].forEach(function (k) { oof[k] = { losses: [], n: 0, sumP: 0, sumC: 0 }; });
  let baseLossSum = 0;
  for (let f = 0; f < TUNE_FOLDS; f++) {
    const trainSeqs = seqs.filter(function (_, i) { return foldOf[i] !== f; });
    const testSeqs = seqs.filter(function (_, i) { return foldOf[i] === f; });
    const fit = tuneFit(trainSeqs, free, starts, cur, retry, -Infinity, Infinity);
    // 基準の確率は、当てはめに使った問題の、平均の正答率
    const train = tuneReplay(trainSeqs, cur, retry, -Infinity, Infinity, false);
    const baseP = Math.min(1 - TUNE_P_CLIP, Math.max(TUNE_P_CLIP, train.n ? train.sumC / train.n : 0.5));
    [['cur', cur], ['fit', fit]].forEach(function (pair) {
      const r = tuneReplay(testSeqs, pair[1], retry, -Infinity, Infinity, false, true);
      const o = oof[pair[0]];
      o.n += r.n; o.sumP += r.sumP; o.sumC += r.sumC;
      r.losses.forEach(function (x) { o.losses.push(x); });
      if (pair[0] === 'cur') baseLossSum += -(r.sumC * Math.log(baseP) + (r.n - r.sumC) * Math.log(1 - baseP));
    });
  }
  const summary = function (k) {
    const o = oof[k];
    return { n: o.n, loss: o.n ? o.losses.reduce(function (a, x) { return a + x.v; }, 0) / o.n : null, meanP: o.n ? o.sumP / o.n : null, meanC: o.n ? o.sumC / o.n : null };
  };
  result.nTest = oof.cur.n;
  result.baseLoss = oof.cur.n ? baseLossSum / oof.cur.n : null;

  // 表に出す「調整した数値」は、全部の問題で当てはめ直したもの（おすすめにするときの数値と同じ）
  const fitted = tuneFit(seqs, free, starts, cur, retry, -Infinity, Infinity);
  result.candidates = [
    { name: 'いまの数値', kind: 'cur', th: cur, test: summary('cur') },
    { name: '調整した数値', kind: 'fit', th: fitted, test: summary('fit') }
  ];

  // 検証での損失が、いまの数値より、偶然とは考えにくい差で小さいときだけ、おすすめにする（差が、標準誤差の TUNE_MIN_Z 倍以上、かつ 1% 以上）
  const pair = tunePairedLosses(oof.cur.losses, oof.fit.losses);
  result.gain = pair.gain;
  result.z = pair.z;
  if (!(pair.z >= TUNE_MIN_Z && pair.gain >= TUNE_MIN_REL)) { result.status = 'keep'; return result; }

  result.status = 'tuned';
  result.recommended = fitted;
  result.beatsBase = summary('fit').loss <= result.baseLoss;
  return result;
}

// --- 画面 ---
const STORAGE_KEY_MEMORY_BACKUP = 'flashmemo_memorySettings_backup';
let tuneLast = null;

function tuneSettingsText(th) {
  return '伸び ' + th.ease.toFixed(2) + ' 倍 ／ 残す ' + Math.round(th.lapseKeep * 100) + ' % ／ 初回の寿命 ' + th.firstInterval.toFixed(2) + ' 日' +
    ' ／ 解き直しの失敗 ×' + th.retryPenalty.toFixed(2);
}

function tuneShowCurrent() {
  tuneCurrent.textContent = 'いまの設定: ' + tuneSettingsText(memorySettings);
  let hasBackup = false;
  try { hasBackup = !!localStorage.getItem(STORAGE_KEY_MEMORY_BACKUP); } catch (err) {}
  btnTuneRevert.classList.toggle('hidden', !hasBackup);
}

function tunePct(v) { return v === null ? '-' : (v * 100).toFixed(1) + ' %'; }

function tuneRender(r) {
  tuneResult.innerHTML = '';
  const add = function (cls, text) { const d = document.createElement('div'); d.className = cls; d.textContent = text; tuneResult.appendChild(d); return d; };
  add('text-slate-500', '解答 ' + r.entries + ' 件（' + r.questions + ' 問）。そのうち、2回目以降で予測と比べられる解答は ' + r.scoredAll + ' 件です。');
  add('text-[10px] text-slate-400', '解き直しで失敗した回数の記録がある解答: ' + r.retryEntries + ' 件' + (r.retryEntries < 30 ? '（まだ少ないので、解き直しの失敗の影響は、ほとんど調べられません。解くほど増えます）' : '') + '。');
  if (r.status === 'few') {
    add('font-bold text-slate-700', 'まだデータが少ないので、調整しません。もう少し解いてから、また試してください。');
    btnTuneApply.classList.add('hidden');
    return;
  }
  // 比べる表
  const table = document.createElement('div');
  table.className = 'border border-slate-200 divide-y divide-slate-200';
  const head = document.createElement('div');
  head.className = 'grid grid-cols-3 gap-1 p-1 text-slate-400';
  ['', '損失（小さいほど良い）', '予測 → 実際の正答率'].forEach(function (h) { const s = document.createElement('span'); s.textContent = h; head.appendChild(s); });
  table.appendChild(head);
  r.candidates.forEach(function (c) {
    const row = document.createElement('div');
    const picked = r.status === 'tuned' && c.kind === 'fit';
    row.className = 'grid grid-cols-3 gap-1 p-1' + (picked ? ' font-bold text-slate-900' : ' text-slate-600');
    [c.name, c.test.loss.toFixed(3), tunePct(c.test.meanP) + ' → ' + tunePct(c.test.meanC)].forEach(function (x) { const s = document.createElement('span'); s.textContent = x; row.appendChild(s); });
    table.appendChild(row);
  });
  tuneResult.appendChild(table);
  add('text-[10px] text-slate-400', '損失と正答率は、問題を5組に分けて、4組で当てはめ、残りの1組（当てはめに使っていない問題）で測った、' + r.nTest + ' 件の結果です。');

  if (r.status === 'keep') {
    add('font-bold text-slate-700', 'いまの設定のままでよさそうです。調整しても、当てはめに使っていない問題で、はっきりとは良くなりませんでした。');
    btnTuneApply.classList.add('hidden');
    return;
  }
  add('font-bold text-slate-900', 'おすすめ（当てはめに使っていない問題で、いまの数値より損失が ' + (r.gain * 100).toFixed(1) + ' % 減りました）');
  if (r.beatsBase === false) add('text-[10px] text-red-600', '注意: おすすめの数値でも、いつも平均の正答率を答えるだけのほうが、よく当たります。いまよりは良くなりますが、式そのものの作りに、まだ無理があるかもしれません。');
  add('text-slate-700', tuneSettingsText(r.recommended));
  btnTuneApply.classList.remove('hidden');
}

btnTune.addEventListener('click', async function () {
  btnTune.disabled = true;
  tuneResult.textContent = '解答履歴を読み込んでいます…';
  btnTuneApply.classList.add('hidden');
  try {
    const raw = await api('/api/questions?kind=historyall');
    tuneResult.textContent = '調べています…';
    await new Promise(function (r) { setTimeout(r, 30); });   // 「調べています」を先に描く
    tuneLast = tuneRun(raw, memorySettings);
    tuneRender(tuneLast);
  } catch (err) {
    if (!err.unauthorized) tuneResult.textContent = '調べられませんでした: ' + err.message;
  } finally {
    btnTune.disabled = false;
  }
});

btnTuneApply.addEventListener('click', function () {
  if (!tuneLast || tuneLast.status !== 'tuned') return;
  try { localStorage.setItem(STORAGE_KEY_MEMORY_BACKUP, JSON.stringify(memorySettings)); } catch (err) {}   // 元に戻せるように、いまの設定を控える
  const rec = tuneLast.recommended;
  const before = modelValues();
  ['ease', 'lapseKeep', 'firstInterval', 'retryPenalty'].forEach(function (k) { memorySettings[k] = rec[k]; });
  saveMemorySettings();
  noteModelChange(before);
  applyMemorySettingsToUI();
  tuneShowCurrent();
  btnTuneApply.classList.add('hidden');
  tuneResult.textContent = 'この設定にしました。';
});

btnTuneRevert.addEventListener('click', function () {
  try {
    const b = JSON.parse(localStorage.getItem(STORAGE_KEY_MEMORY_BACKUP) || 'null');
    if (b && typeof b === 'object') {
      const before = modelValues();
      Object.keys(memorySettings).forEach(function (k) { if (typeof b[k] === 'number' && isFinite(b[k])) memorySettings[k] = b[k]; });
      saveMemorySettings();
      noteModelChange(before);
      applyMemorySettingsToUI();
    }
    localStorage.removeItem(STORAGE_KEY_MEMORY_BACKUP);
  } catch (err) {}
  tuneShowCurrent();
  tuneResult.textContent = '元の設定に戻しました。';
});

// 歯車を開いたときに、いまの設定を出す
btnOpenSettings.addEventListener('click', tuneShowCurrent);
btnOpenSettingsHome.addEventListener('click', tuneShowCurrent);
