// 問題集の一覧、階層ツリー、タグ絞り込み、選択と削除。
// ----------------------------------------------------------------------

// --- 6. 問題集ライブラリ（非公開リポジトリから読み書きする） -----------------
// 通信はすべて /api/questions を経由する。GitHub のトークンはサーバー側にしかなく、
// ブラウザが持つのは合言葉だけ。


let libraryIndex = { sets: [] };
// 選択状態。パスごとに、そのまま(normal)・逆にして(swap)のどちらを選んでいるかを持つ。
// 「問題と答えを逆にする」は問題集ごとに許可・不許可が決まっており（upload.js の allowSwap）、
// 許可されている問題集だけ、選択欄にチェックボックスが2つ並ぶ。
let selection = {};
let closedFolders = {};       // 閉じているフォルダ（既定は開いた状態）

// ごみ箱（もう解かなくてもいい問題集の置き場）。一番上の階層の「ごみ箱」フォルダがそれ。出し入れは、管理ページの「移動」。
// 一覧では、ほかとは別の木として下に置き、上の「全部を選ぶ」には含めない。記憶の推移も、ふだんは数えない。
const TRASH_FOLDER = 'ごみ箱';
closedFolders[TRASH_FOLDER] = true;   // ごみ箱は、ふだん閉じておく

function isTrashPath(path) { return path === TRASH_FOLDER || path.indexOf(TRASH_FOLDER + '/') === 0; }

// 木から、ごみ箱を取り分ける（root.trash に移す）。無ければ、空のごみ箱を付ける
function splitTrash(root) {
  const at = root.folders.findIndex(function (f) { return f.key === TRASH_FOLDER; });
  root.trash = at >= 0 ? root.folders[at] : { name: TRASH_FOLDER, key: TRASH_FOLDER, folders: [], items: [], order: [] };
  if (at >= 0) root.folders.splice(at, 1);
  root.order = root.order.filter(function (e) { return !(e.folder && e.folder.key === TRASH_FOLDER); });
  return root;
}

function makeTrashIcon(className) {
  const box = document.createElement('span');
  box.className = 'flex shrink-0';
  box.innerHTML = '<svg class="' + className + '" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>';
  return box;
}

// ごみ箱の行。上の名前の無い行と同じ形（チェックで中の全部を選ぶ）で、ごみ箱の絵を付ける。▸ で中を開く
function renderTrashRow(trash, container) {
  const row = makeEl('div', 'w-full flex items-center py-1.5 mt-3 border-t border-slate-100 hover:bg-slate-50');
  row.style.position = 'relative';
  const box = makeFolderCheckbox(trash, true);
  box.classList.add('mr-2');
  box.title = 'ごみ箱の問題集をすべて選ぶ／外す';
  row.appendChild(box);

  const hasItems = trash.order.length > 0;
  const isClosed = closedFolders[TRASH_FOLDER] === true;
  const toggle = makeEl('button', 'flex-1 flex items-center gap-1 text-left text-slate-400 focus:outline-none');
  toggle.title = 'ごみ箱';
  toggle.appendChild(makeTrashIcon('w-4 h-4'));
  if (hasItems) toggle.appendChild(makeEl('span', '', isClosed ? '▸' : '▾'));
  const prediction = makeEl('span', 'set-prediction ml-2 flex items-center shrink-0');   // ごみ箱の中全部の、正答率の予測
  prediction.dataset.folder = TRASH_FOLDER;
  toggle.appendChild(prediction);
  toggle.addEventListener('click', function () {
    closedFolders[TRASH_FOLDER] = !isClosed;
    renderLibrary();
  });
  row.appendChild(toggle);

  if (hasItems && !isClosed) {
    const line = makeEl('div', 'absolute bg-slate-400 pointer-events-none');
    line.style.left = '10px';
    line.style.top = 'calc(50% + 10px)';
    line.style.bottom = '0';
    line.style.width = '1px';
    row.appendChild(line);
  }
  container.appendChild(row);
  if (hasItems && !isClosed) renderNode(trash, container, 0);
}


function isSelected(path) {
  const s = selection[path];
  return !!(s && (s.normal || s.swap));
}

// 問題集の選択の状態: 'off'（未選択）/ 'normal'（そのまま）/ 'swap'（逆向きだけ）/ 'both'（両方）
function selectionState(path) {
  const s = selection[path];
  if (s && s.normal && s.swap) return 'both';
  if (s && s.swap) return 'swap';
  if (s && s.normal) return 'normal';
  return 'off';
}

function setSelectionState(path, state) {
  if (!selection[path]) selection[path] = { normal: false, swap: false };
  selection[path].normal = (state === 'normal' || state === 'both');
  selection[path].swap = (state === 'swap' || state === 'both');
}

function setAllowsSwap(path) {
  const set = libraryIndex.sets.find(function (x) { return x.path === path; });
  return !!(set && set.allowSwap);
}

// 押すたびの切り替え。逆向きを許可した問題集: 未選択 → そのまま → 逆向き → 両方 → 未選択。それ以外: 未選択 ↔ 選択
function cycleSelection(path) {
  const order = setAllowsSwap(path) ? ['off', 'normal', 'swap', 'both'] : ['off', 'normal'];
  const at = order.indexOf(selectionState(path));
  setSelectionState(path, order[(at + 1) % order.length]);
}

// 問題集を、選ぶ（そのまま）／外す。フォルダのチェックや、名前を押したときに使う
function setSelected(path, on) {
  setSelectionState(path, on ? 'normal' : 'off');
}

// チェックボックスの中の絵。そのまま ✓（逆向きを許可していない問題集）、→ そのまま、← 逆向きだけ、⇄ 両方
const SELECT_ICONS = {
  check: ['M5 13l4 4L19 7'],
  normal: ['M5 12h14', 'M13 6l6 6-6 6'],
  swap: ['M19 12H5', 'M11 6l-6 6 6 6'],
  both: ['M4 8h14', 'M14 4l4 4-4 4', 'M20 16H6', 'M10 12l-4 4 4 4']
};
const SELECT_TITLES = {
  off: '未選択（押すと、そのまま）',
  normal: 'そのまま出題する（押すと、逆向きだけ）',
  swap: '答えを問題として、逆向きだけを出題する（押すと、両方）',
  both: 'そのまま と 逆向き の両方を出題する（押すと、未選択）'
};

// チェックボックス（ボタン）。選ぶと、白地から黒地＋白い絵へ反転する。
// 逆向きを許可した問題集は、絵が矢印になる（→ そのまま、← 逆向きだけ、⇄ 両方）。それ以外は ✓。
function makeSelectBox(path) {
  const state = selectionState(path);
  const swappable = setAllowsSwap(path);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'relative flex items-center justify-center w-5 h-5 border-2 border-black cursor-pointer shrink-0 focus:outline-none ' +
    (state === 'off' ? 'bg-white text-white' : 'bg-black text-white');
  btn.title = swappable ? SELECT_TITLES[state] : (state === 'off' ? '出題する問題集として選ぶ' : '選択を外す');

  if (state !== 'off') {
    const icon = swappable ? SELECT_ICONS[state] : SELECT_ICONS.check;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', swappable ? '3' : '3.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', swappable ? 'w-3.5 h-3.5' : 'w-3 h-3');
    icon.forEach(function (d) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    btn.appendChild(svg);
  }
  btn.addEventListener('click', function () {
    cycleSelection(path);
    renderLibrary();   // フォルダのチェック（一部・全部）も、合わせて更新する
  });
  return btn;
}


// --- 一覧の読み込み ---
function setTreeMessage(text, isError) {
  libraryTree.innerHTML = '';
  const p = document.createElement('p');
  p.className = isError ? 'text-xs text-red-600' : 'text-xs text-slate-400';
  p.textContent = text;
  libraryTree.appendChild(p);
}

// 合言葉が無いときの案内。ボタンを押すまでは合言葉の入力欄を勝手に出さない
// （初めて開いた人が、合言葉を持っていなくても「サンプル」だけは試せるように）。
function setTreeMessageNoPassphrase() {
  libraryTree.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'text-xs text-slate-400';
  p.textContent = '自分の問題集を使うには合言葉が必要です。';
  const btn = document.createElement('button');
  btn.className = 'mt-1 text-xs text-black underline hover:no-underline focus:outline-none';
  btn.textContent = '合言葉を入力する';
  btn.addEventListener('click', function () { askPassphrase(''); });
  libraryTree.appendChild(p);
  libraryTree.appendChild(btn);
}

// 一覧の控え（端末）。起動直後は、通信の結果を待たずに、前回の一覧をすぐ見せるために使う。
// モバイル通信では、一覧を取るだけで数秒かかることがあるため。通信が済んだら、新しい一覧に置き換える。
const STORAGE_KEY_LIBRARY_INDEX = 'flashmemo_library_index';

function readLibraryCache() {
  try {
    const j = JSON.parse(localStorage.getItem(STORAGE_KEY_LIBRARY_INDEX) || 'null');
    return (j && Array.isArray(j.sets) && j.sets.length > 0) ? j : null;
  } catch (err) { return null; }
}

function writeLibraryCache() {
  try { localStorage.setItem(STORAGE_KEY_LIBRARY_INDEX, JSON.stringify(libraryIndex)); } catch (err) {}
}

// 成績の読み込み（通信中のもの）。成績が要るのは、解き始めるときと、記憶の推移を計算するときだけ
let progressLoading = null;

// その問題集の問題のうち、ほかの問題集にも入っているもの（ID が同じ）。{ ID: [{ path, title }] }。問題集ごとに控える
// （問題集を書き換えたあとは、loadLibrary で控えを捨てる）
let sharedInfoCache = {};
function loadSharedInfo(path) {
  if (!sharedInfoCache[path]) {
    sharedInfoCache[path] = api('/api/questions?kind=shared&path=' + encodeURIComponent(path)).then(function (r) { return (r && r.shared) || {}; });
    sharedInfoCache[path].catch(function () { delete sharedInfoCache[path]; });   // 失敗したら、控えない
  }
  return sharedInfoCache[path];
}

// silent が true のときは、起動直後の自動読み込みなので、入力欄を勝手に出さない。
// 「再読み込み」を押すなど、本人が明示的に操作したときだけ自動で聞く。
async function loadLibrary(silent) {
  if (!getPassphrase()) {
    setTreeMessageNoPassphrase();
    if (!silent) askPassphrase('');
    return;
  }

  // 起動直後は、前回の一覧があればすぐ見せる（管理での書き換えや削除のあとの読み直しでは、古い一覧を出さない）
  const cached = silent ? readLibraryCache() : null;
  if (cached) {
    libraryIndex = cached;
    renderLibrary();
  } else {
    setTreeMessage('読み込み中…');
  }
  sharedInfoCache = {};   // 問題集が書き換わっていることがあるので、共有の確認の控えは捨てる

  try {
    // 一覧・成績・ショートカットは、互いに待たずに、同時に取りにいく
    progressLoading = loadProgress();
    const shortcutsLoading = loadShortcuts();
    modelLoading = syncModelSettings();
    const data = await api('/api/questions');
    libraryIndex = (data && Array.isArray(data.sets)) ? data : { sets: [] };
    writeLibraryCache();
    // 無くなった問題集の選択は捨て、許可が外れた問題集の「逆」選択も外す
    Object.keys(selection).forEach(function (p) {
      const set = libraryIndex.sets.find(function (s) { return s.path === p; });
      if (!set) { delete selection[p]; return; }
      if (!set.allowSwap) selection[p].swap = false;
    });
    renderLibrary();
    await progressLoading;   // 過去の日の値の確定と、正答率の予測には、成績が要る
    updateSetPredictions();  // 控えのある分は、すぐ出す
    refreshSetPredictions();
    startupSnapshots();   // 開かなかった日も含めて、過去の日の値を確定させる
    await shortcutsLoading;
  } catch (err) {
    if (!err.unauthorized) setTreeMessage(err.message, true);
  }
}

// --- ツリー ---
// 木の字下げ（1階層ぶん、px）。フォルダも問題集も、同じ階層なら同じ左端にそろえる。
// 階層の違い（フォルダの中身か、フォルダと同じ階層か）が、字下げの差ではっきり見えるように、広めにしている
const TREE_INDENT = 20;

// 木の線（├ └ │）を、行の中に描く。どの項目が、どのフォルダの下にあるかを、線でたどれるようにする。
// 最上位の項目も、「見えないルートフォルダ」の中身として、線でつなぐ（最上位の行は階層1）。
//   depth: この行の階層（1 が最上位）
//   lastFlags: 上の階層のフォルダが、兄弟の最後かどうか。最後でなければ、その階層の位置に縦線を続ける
//   isLast: この行が、兄弟の最後かどうか。最後なら「└」、そうでなければ「├」
// 線は、親の行のチェックボックスの真ん中（階層の左端 + 10px）に引く。
function addTreeGuides(row, depth, lastFlags, isLast) {
  row.style.position = 'relative';
  const line = function (css) {
    const d = document.createElement('div');
    d.className = 'absolute bg-slate-400 pointer-events-none';
    Object.keys(css).forEach(function (k) { d.style[k] = css[k]; });
    row.appendChild(d);
  };
  lastFlags.forEach(function (last, k) {
    if (!last) line({ left: (k * TREE_INDENT + 10) + 'px', top: '0', bottom: '0', width: '1px' });
  });
  const x = (depth - 1) * TREE_INDENT + 10;
  line({ left: x + 'px', top: '0', height: isLast ? '50%' : '100%', width: '1px' });                  // 縦線（最後の行は、真ん中まで）
  line({ left: x + 'px', top: '50%', width: (TREE_INDENT - 12) + 'px', height: '1px' });               // 横線（項目の手前まで）
}

// 木を作る。各階層に、フォルダと問題集を混ぜた1本の並び（order）を持たせる。
// 並びは、一覧（index.json）の配列の順番で決まる。問題集は自分の順番、フォルダは「中の最初の問題集」の順番。
// これで、問題集をフォルダより上にも置ける（▲▼で、フォルダと問題集を区別せず入れ替える）。
function buildTree(sets) {
  const root = { name: '', key: '', folders: [], items: [], order: [] };
  sets.forEach(function (s) {
    const parts = s.path.split('/');
    let node = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? (prefix + '/' + parts[i]) : parts[i];
      let next = null;
      for (const f of node.folders) { if (f.name === parts[i]) { next = f; break; } }
      if (!next) {
        next = { name: parts[i], key: prefix, folders: [], items: [], order: [] };
        node.folders.push(next);
        node.order.push({ folder: next });
      }
      node = next;
    }
    node.items.push(s);
    node.order.push({ item: s });
  });
  return root;
}

// フォルダの中（さらに下のフォルダも含む）の問題集すべて
function collectSets(node) {
  let out = node.items.slice();
  node.folders.forEach(function (f) { out = out.concat(collectSets(f)); });
  return out;
}

// フォルダの中の選び方: 'off'（未選択）/ 'normal'（そのまま）/ 'swap'（逆向き）/ 'both'（両方）/ 'partial'（まちまち）
// 逆向きを許可していない問題集は、'swap' では選ばず（出題しない）、'normal' と 'both' では「そのまま」で選ぶ
function folderSelectionState(sets) {
  const selected = sets.filter(function (s) { return isSelected(s.path); }).length;
  if (selected === 0) return 'off';
  const swappable = sets.filter(function (s) { return s.allowSwap; });
  if (swappable.length === 0) return selected === sets.length ? 'normal' : 'partial';
  const first = selectionState(swappable[0].path);
  if (!swappable.every(function (s) { return selectionState(s.path) === first; })) return 'partial';
  if (first === 'swap') return selected === swappable.length ? 'swap' : 'partial';   // ほかの問題集が選ばれていれば、まちまち
  return selected === sets.length ? first : 'partial';
}

// 中の問題集を、まとめて選ぶ
function setFolderSelection(sets, state) {
  sets.forEach(function (s) {
    const other = (state === 'off' || state === 'swap') ? 'off' : 'normal';   // 逆向きを許可していない問題集
    setSelectionState(s.path, s.allowSwap ? state : other);
  });
}

// フォルダの選択欄。問題集の選択欄と同じで、逆向きを許可した問題集が中にあれば、
// 押すたびに 未選択 → そのまま → 逆向き → 両方 → 未選択。無ければ 未選択 ↔ 選択
function makeFolderCheckbox(folder, isRoot) {
  const sets = collectSets(folder);
  const state = folderSelectionState(sets);
  const swappable = sets.some(function (s) { return s.allowSwap; });
  const full = state !== 'off' && state !== 'partial';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'relative flex items-center justify-center w-5 h-5 border-2 border-black cursor-pointer shrink-0 focus:outline-none ' +
    (full ? 'bg-black text-white' : 'bg-white text-black');
  const what = isRoot ? 'すべての問題集' : 'このフォルダの問題集';
  btn.title = state === 'off' ? what + 'を選ぶ'
    : state === 'partial' ? what + 'を、まとめて選ぶ'
    : swappable ? what + ': ' + SELECT_TITLES[state] : what + 'の選択を外す';

  if (state !== 'off') {
    const arrows = swappable && state !== 'partial';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', arrows ? '3' : '3.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', arrows ? 'w-3.5 h-3.5' : 'w-3 h-3');
    const icon = state === 'partial' ? ['M6 12h12'] : arrows ? SELECT_ICONS[state] : SELECT_ICONS.check;   // 一部だけなら横線
    icon.forEach(function (d) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    btn.appendChild(svg);
  }

  if (sets.length === 0) btn.classList.add('opacity-30', 'pointer-events-none');   // 中身が無い（空のごみ箱など）
  btn.addEventListener('click', function () {
    if (state === 'partial') {
      // まだ選んでいない問題集を「そのまま」で選ぶ（選んでいる向きは残す）。全部選んであって向きがまちまちなら、「そのまま」にそろえる
      const rest = sets.filter(function (s) { return !isSelected(s.path); });
      if (rest.length > 0) rest.forEach(function (s) { setSelected(s.path, true); });
      else setFolderSelection(sets, 'normal');
    } else {
      const order = swappable ? ['off', 'normal', 'swap', 'both'] : ['off', 'normal'];
      setFolderSelection(sets, order[(order.indexOf(state) + 1) % order.length]);
    }
    renderLibrary();
  });
  return btn;
}

// 一番上の階層（名前のないルートフォルダ）の行。チェックボックスは、全問題集をまとめて選ぶ・外す。
// 名前も絵も置かない（完全に無名）。最上位の項目は、この行の下に線でつながる。
function renderRootRow(root, container) {
  const row = document.createElement('div');
  row.className = 'w-full flex items-center py-1.5 hover:bg-slate-50';
  row.style.position = 'relative';

  const box = makeFolderCheckbox(root, true);
  box.classList.add('mr-2');

  row.appendChild(box);

  // ごみ箱を除く全部の、正答率の予測
  const prediction = makeEl('span', 'set-prediction flex items-center shrink-0');
  prediction.dataset.root = '1';
  row.appendChild(prediction);

  // チェックボックスの真ん中から、行の下まで縦線を引く（次の行の線へつなげる）
  const line = document.createElement('div');
  line.className = 'absolute bg-slate-400 pointer-events-none';
  line.style.left = '10px';
  line.style.top = 'calc(50% + 10px)';
  line.style.bottom = '0';
  line.style.width = '1px';
  if (root.order.length > 0) row.appendChild(line);   // 下に何も無いとき（全部がごみ箱の中）は、引かない

  container.appendChild(row);
}

function renderNode(node, container, depth, lastFlags) {
  lastFlags = lastFlags || [];
  function renderFolder(f, isLast) {
    const isClosed = closedFolders[f.key] === true;

    const row = document.createElement('div');
    row.className = 'w-full flex items-center py-1.5 hover:bg-slate-50';
    row.style.paddingLeft = ((depth + 1) * TREE_INDENT) + 'px';   // 最上位も、ルートの中の1階層目として、線の分だけ内側から始める

    const toggle = document.createElement('button');
    toggle.className = 'flex-1 flex items-center text-left focus:outline-none';

    const mark = document.createElement('span');
    mark.className = 'w-4 text-slate-400';
    mark.textContent = isClosed ? '▸' : '▾';

    const name = document.createElement('span');
    name.className = 'font-bold text-slate-700';
    name.textContent = f.name;

    // フォルダの中全部の、正答率の予測（問題集の行と同じ形）
    const prediction = document.createElement('span');
    prediction.className = 'set-prediction ml-3 flex items-center shrink-0';
    prediction.dataset.folder = f.key;

    toggle.appendChild(mark);
    toggle.appendChild(name);
    toggle.appendChild(prediction);
    toggle.addEventListener('click', function () {
      closedFolders[f.key] = !isClosed;
      renderLibrary();
    });

    const box = makeFolderCheckbox(f);
    box.classList.add('mr-2');
    row.appendChild(box);
    row.appendChild(toggle);
    addTreeGuides(row, depth + 1, lastFlags, isLast);
    container.appendChild(row);

    // 中の階層には、この行が兄弟の最後かどうかを渡す
    if (!isClosed) renderNode(f, container, depth + 1, lastFlags.concat([isLast]));
  }

  function renderItem(s, isLast) {
    const row = document.createElement('div');
    row.className = 'flex items-center py-1.5 hover:bg-slate-50';
    row.style.paddingLeft = ((depth + 1) * TREE_INDENT) + 'px';   // フォルダと同じ階層なら、同じ左端（余分な字下げを付けない）

    if (!selection[s.path]) selection[s.path] = { normal: false, swap: false };

    const solo = document.createElement('div');
    solo.className = 'mr-2';
    solo.appendChild(makeSelectBox(s.path));
    row.appendChild(solo);

    const label = document.createElement('span');
    label.className = 'text-slate-800 cursor-pointer';
    label.textContent = s.title || s.path.split('/').pop();
    label.addEventListener('click', function () {
      // 名前を押したときは、選ぶ（そのまま）／外すを切り替える。向きを順に切り替えず、手軽に選び外しできるようにする
      setSelected(s.path, !isSelected(s.path));
      renderLibrary();
    });

    const count = document.createElement('span');
    count.className = 'ml-2 text-xs text-slate-400';
    count.textContent = (s.count || 0) + '問';

    // 正答率の予測（中身は updateSetPredictions が入れる）
    const prediction = document.createElement('span');
    prediction.className = 'set-prediction ml-3 flex items-center shrink-0';
    prediction.dataset.path = s.path;

    row.appendChild(label);
    row.appendChild(count);
    row.appendChild(prediction);
    addTreeGuides(row, depth + 1, lastFlags, isLast);
    container.appendChild(row);
  }

  // フォルダと問題集は、混ぜた1本の並びのまま描く
  node.order.forEach(function (e, i) {
    const isLast = i === node.order.length - 1;
    if (e.folder) renderFolder(e.folder, isLast); else renderItem(e.item, isLast);
  });
}

function renderLibrary() {
  const sets = libraryIndex.sets;
  const scrollTop = libraryTree.scrollTop;   // 描き直しても、スクロール位置が先頭へ戻らないように
  libraryTree.innerHTML = '';

  if (libraryIndex.sets.length === 0) {
    setTreeMessage('まだ問題集がありません。「問題集を追加」から登録してください。');
  } else {
    const root = splitTrash(buildTree(sets));
    renderRootRow(root, libraryTree);
    renderNode(root, libraryTree, 0);
    renderTrashRow(root.trash, libraryTree);
  }
  libraryTree.scrollTop = scrollTop;
  updateSetPredictions();
  // 矢印の意味の凡例。逆向きを許可した問題集があるときだけ出す
  libraryLegend.classList.toggle('hidden', !sets.some(function (s) { return s.allowSwap; }));
  updateSelectionUI();
  if (currentPhase === 'manage') renderManage();
}

// --- 問題集・フォルダごとの正答率（予測） ---
// 中の問題の「いま思い出せる確率」の平均。記憶の推移の値と同じ数え方で、まだ解いていない問題は 0、
// 逆向きを許可した問題集は、逆向きの問題も別の1問として数え、同じ問題が何冊かに入っていても1問として数える。
// 中の問題の ID がまだ分からない・成績をまだ読んでいないときは null（何も出さない）。
function predictSets(sets, cache) {
  if (!progressReady) return null;
  let sum = 0, total = 0;
  const seen = {};
  const ok = sets.every(function (set) {
    const c = cache[set.path];
    if (!c || !Array.isArray(c.ids)) return false;
    c.ids.forEach(function (id) {
      (set.allowSwap ? [id, id + ':swap'] : [id]).forEach(function (key) {
        if (seen[key]) return;
        seen[key] = true;
        total++;
        const st = progressStats[key];
        if (st) sum += calculateProbability({ last_answered_at: st.last_answered_at, lifespan: st.lifespan });
      });
    });
    return true;
  });
  return ok && total > 0 ? { solvable: sum, total: total } : null;
}

// 一覧の正答率の欄を、書き直す（一覧そのものは作り直さない）
function updateSetPredictions() {
  const cache = readIdCache();
  libraryTree.querySelectorAll('.set-prediction').forEach(function (box) {
    box.textContent = '';
    box.removeAttribute('title');
    const folder = box.dataset.folder;
    const sets = libraryIndex.sets.filter(function (s) {
      if (box.dataset.root) return !isTrashPath(s.path);
      return folder ? s.path.indexOf(folder + '/') === 0 : s.path === box.dataset.path;
    });
    const a = sets.length ? predictSets(sets, cache) : null;
    if (!a) return;
    const percent = Math.round(a.solvable / a.total * 100);
    const bar = makeEl('span', 'block w-12 h-1.5 bg-slate-200');
    const fill = makeEl('span', 'block h-full bg-black');
    fill.style.width = percent + '%';
    bar.appendChild(fill);
    box.appendChild(bar);
    box.appendChild(makeEl('span', 'ml-1 text-xs font-normal text-slate-500', percent + '%'));
    box.title = '正答率の予測（解ける問題数 ' + fmtKnowledge(a.solvable) + ' ／ ' + a.total + '問）';
  });
}

// 問題IDの控えが無い（古い）問題集を読んで、出し直す
function refreshSetPredictions() {
  if (!getPassphrase() || libraryIndex.sets.length === 0) return;
  ensureQuestionIds().then(updateSetPredictions).catch(function () {});   // 出せなくても、解くことには影響させない
}

function updateSelectionUI() {
  let setCount = 0, questionCount = 0;
  libraryIndex.sets.forEach(function (s) {
    const sel = selection[s.path];
    if (!sel || (!sel.normal && !sel.swap)) return;
    setCount++;
    if (sel.normal) questionCount += (s.count || 0);
    if (sel.swap) questionCount += (s.count || 0);   // 逆向きは同じ問題数の別出題として数える
  });
  librarySelected.textContent = setCount === 0
    ? '未選択'
    : (setCount + '冊 / ' + questionCount + '問を選択中');
  btnStartSelected.disabled = setCount === 0;
  renderShortcuts();   // 選び直したとき、ショートカットの「変更あり」を更新する
}

// 答えを問題として出す「逆向き」の1問を作る。
// 答えが「／」で複数に分かれている問題は、そのまま問題文として表示される
// （「走る／経営する」のように）。元の問題文はその答えになる。
// id は元と変えて、正解・不正解の記録（記憶予測）を順方向とは別に持つ
// （逆向きを覚えていることと、順向きを覚えていることは別なので）。
// setPath・swapOf・origin は、出題中の✎で「元の問題」を書き換えるためのもの
// （逆向きの問題は、元の問題から作るその場限りの問題。書き換えは、元の問題に対して行い、逆向きの問題は作り直す）
function makeSwappedQuestion(q, setPath) {
  return {
    id: q.id + ':swap',
    question: splitAnswers(q.answer).join('／'),
    answer: String(q.question).replace(/／/g, '／／'),
    commentary: q.commentary || '',
    setPath: setPath || null,
    swapOf: q.id,
    origin: { question: String(q.question), answer: String(q.answer), commentary: q.commentary || '' }
  };
}

// 同じ問題は、1回だけ出す。同じ問題 ＝ ID が同じ、または、問題文と答えが同じ（前後の空白と改行コードの違いは除く）。
// ID が違う重複（まだ「まとめる」をしていないもの、1冊の中の重複）は、成績がいちばん新しいものを残し、
// ほかの ID を sameIds に控える。解いた成績は、その ID にも写す（progress.js の recordProgress）
function uniqueQuestions(list) {
  const clean = function (s) { return String(s || '').replace(/\r\n?/g, '\n').trim(); };
  const groups = [];
  const byId = new Map(), byText = new Map();
  list.forEach(function (q) {
    const text = clean(q.question) + '\u0001' + clean(q.answer);
    let g = byId.get(q.id) || byText.get(text);
    if (!g) { g = []; groups.push(g); }
    g.push(q);
    byId.set(q.id, g);
    byText.set(text, g);
  });
  const answeredAt = function (q) {
    const st = progressStats[q.id];
    return st && st.last_answered_at ? Date.parse(st.last_answered_at) : -1;
  };
  return groups.map(function (g) {
    let kept = g[0];
    g.forEach(function (q) { if (answeredAt(q) > answeredAt(kept)) kept = q; });
    const others = Array.from(new Set(g.map(function (q) { return q.id; }))).filter(function (id) { return id !== kept.id; });
    if (others.length > 0) kept.sameIds = others;
    return kept;
  });
}

// --- 選択した問題集で開始 ---
async function startFromSelection() {
  const paths = Object.keys(selection).filter(isSelected);
  if (paths.length === 0) return;
  btnStartSelected.disabled = true;
  btnStartSelected.textContent = '読み込み中…';
  try {
    if (progressLoading) await progressLoading;   // 成績がまだ届いていなければ待つ（出題の優先順位に使うため）
    if (modelLoading) await modelLoading;         // 記憶モデルの数値も（寿命の更新に使う）
    // 問題集は、順番に待たずに、まとめて同時に取りにいく
    const sets = await Promise.all(paths.map(function (p) {
      return api('/api/questions?path=' + encodeURIComponent(p));
    }));
    let merged = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const sel = selection[p];
      const set = sets[i];
      if (!Array.isArray(set.questions)) continue;
      // 出題中に問題を書き換えられるよう、どの問題集の問題かを持たせる（逆向きも、元の問題を書き換える）
      if (sel.normal) merged = merged.concat(set.questions.map(function (q) {
        return Object.assign({}, q, { setPath: p });
      }));
      if (sel.swap) merged = merged.concat(set.questions.map(function (q) { return makeSwappedQuestion(q, p); }));
    }
    if (merged.length === 0) throw new Error('選んだ問題集に問題が入っていません。');
    startLearning(uniqueQuestions(merged));
  } catch (err) {
    if (!err.unauthorized) alert(err.message);
  } finally {
    btnStartSelected.textContent = '選択した問題集で開始';
    updateSelectionUI();
  }
}

async function deleteSet(set) {
  const label = (set.title || set.path) + '（' + (set.count || 0) + '問）';
  if (!confirm(label + ' を削除します。よろしいですか。' + String.fromCharCode(10) +
               '成績の記録は残りますが、同じ問題集を入れ直すと新しい問題として扱われるので、成績は戻りません' + String.fromCharCode(10) +
               '（ほかの問題集に同じ問題が入っていれば、その成績を引き継ぎます）。')) return;
  try {
    await saveOrderNow();   // 保存待ちの並び順を先に送る（読み直したときに古い並びに戻らないように）
    await enqueueManage(function () {
      return api('/api/questions?path=' + encodeURIComponent(set.path), { method: 'DELETE' });
    });
    delete selection[set.path];
    await loadLibrary();
  } catch (err) {
    if (!err.unauthorized) alert(err.message);
  }
}

btnStartSelected.addEventListener('click', startFromSelection);
btnLibraryReload.addEventListener('click', function () { loadLibrary(); });
