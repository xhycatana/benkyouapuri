// 問題集の追加。CSV または JSON を読み取って保存する。フォルダを選んで、まとめて追加することもできる。
// ----------------------------------------------------------------------

// --- 問題集の追加 ---
// 保存先は「入れるフォルダ（一覧から選ぶ）」と「問題集の名前（打つ）」に分ける。
// フォルダは、前に使ったものを覚えておく。名前と問題の欄は、開くたびと、保存するたびに空にする
// （前の名前が残っていると、別の問題集を上書きしかねない）。
const STORAGE_KEY_UPLOAD_FOLDER = 'flashmemo_upload_folder';

function joinPath() {
  return Array.from(arguments).join('/').split('/').map(function (p) { return p.trim(); }).filter(Boolean).join('/');
}

function uploadDestFolder() { return joinPath(uploadFolderSelect.value, uploadNewFolder.value); }

function rememberUploadFolder(folder) {
  try { localStorage.setItem(STORAGE_KEY_UPLOAD_FOLDER, folder); } catch (err) {}
}

function rememberedUploadFolder() {
  try { return localStorage.getItem(STORAGE_KEY_UPLOAD_FOLDER) || ''; } catch (err) { return ''; }
}

// フォルダの選択欄を作り直して、selected を選ぶ（無くなっていれば、一番上）
function showUploadFolder(selected) {
  uploadFolderSelect.innerHTML = '';
  const add = function (value, label) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    uploadFolderSelect.appendChild(o);
  };
  add('', '（一番上）');
  const paths = collectFolderPaths().filter(function (fp) { return !isTrashPath(fp[0]); });   // ごみ箱には、追加しない
  paths.forEach(function (fp) { add(fp[0], '　'.repeat(fp[1]) + fp[0].split('/').pop()); });
  uploadFolderSelect.value = paths.some(function (fp) { return fp[0] === selected; }) ? selected : '';
  uploadNewFolder.value = '';
  uploadNewFolder.classList.add('hidden');
}

function clearUploadName() {
  uploadName.value = '';
}

// 貼り付け欄は、ふだんは隠しておく（「貼り付けて入力」を押したときと、ファイルを1つ読み込んだときに出す）
function showPasteArea(on) {
  uploadTextArea.classList.toggle('hidden', !on);
  btnUploadPaste.classList.toggle('hidden', on);
  uploadEmpty.classList.toggle('hidden', on);
}

btnUploadPaste.addEventListener('click', function () {
  showPasteArea(true);
  uploadCsv.focus();
});

function resetUploadForm() {
  leaveFolderMode();
  clearUploadName();
  showUploadFolder(rememberedUploadFolder());
  uploadAllowSwap.checked = false;
  uploadCsv.value = '';
  showPasteArea(false);
  uploadMessage.textContent = '';
  uploadMessage.className = 'text-xs';
  updateUploadPreview();
}

btnOpenUpload.addEventListener('click', function () {
  resetUploadForm();
  switchPhase('upload');
});

btnUploadSample.addEventListener('click', function () {
  showUploadFolder('');
  uploadNewFolder.value = 'サンプル';
  uploadNewFolder.classList.remove('hidden');
  uploadName.value = '果物';
  showPasteArea(true);
  uploadCsv.value = sampleQuestionsJSON.map(function (q) {
    return q.question + ',' + q.answer + ',' + q.commentary;
  }).join(String.fromCharCode(10));
  updateUploadPreview();
});
btnUploadBack.addEventListener('click', function () {
  if (!mayLeaveFolder()) return;
  leaveFolderMode();
  switchPhase('import');
});

function updateUploadPreview() {
  if (folderItems) { updateFolderPreview(); return; }   // フォルダから読んでいるとき
  const parsed = parseUploadText(uploadCsv.value);
  const rows = parsed.rows;
  const name = joinPath(uploadName.value);

  // どこに置かれるかを、その場で見せる
  uploadPathPreview.textContent = name ? joinPath(uploadDestFolder(), name).split('/').join('  >  ') : '';

  // CSV と JSON、どちらとして読んだかを常に見せる。判定を誤ったときにすぐ気づけるように。
  // JSON を複数つなげて読んだときは、その数も出す（パートの貼り忘れに気づけるように）
  const formatLabel = uploadCsv.value.trim() === '' ? ''
    : parsed.format === 'csv' ? '[CSV] '
    : parsed.parts > 1 ? '[JSON×' + parsed.parts + '] ' : '[JSON] ';
  uploadPreview.textContent = uploadCsv.value.trim() === '' ? 'まだ何も読み込まれていません。' : formatLabel + (parsed.error ? parsed.error
    : rows.length === 0
      ? '読み取れる問題がありません。'
      : (rows.length + '問を読み取りました。先頭: ' +
         rows[0].question.replace(/\n/g, ' / ') + ' → ' + rows[0].answer));
  btnUploadSave.disabled = (rows.length === 0 || name.length === 0 || !!parsed.error);
}

uploadCsv.addEventListener('input', updateUploadPreview);
uploadName.addEventListener('input', updateUploadPreview);
uploadNewFolder.addEventListener('input', updateUploadPreview);
uploadFolderSelect.addEventListener('change', function () {
  rememberUploadFolder(uploadFolderSelect.value);
  updateUploadPreview();
});
btnUploadNewFolder.addEventListener('click', function () {
  const show = uploadNewFolder.classList.contains('hidden');
  uploadNewFolder.classList.toggle('hidden', !show);
  if (show) uploadNewFolder.focus(); else uploadNewFolder.value = '';
  updateUploadPreview();
});

// ファイルの中身を貼り付け欄へコピーする。
// 「ファイルから読み込む」ボタンと、ホーム画面のドロップゾーン（quiz.js の
// handleHomeDrop）の両方から呼ばれる共通処理。
async function loadFileIntoUploadForm(file) {
  try {
    uploadCsv.value = await file.text();
    showPasteArea(true);   // 読み込んだ中身を、見て直せるように
    // 名前は、読み込んだファイル名（拡張子を除く）。入れたあとで、手で直せる
    uploadName.value = file.name.replace(/\.[^.]+$/, '');
    uploadMessage.className = 'text-xs text-slate-500';
    uploadMessage.textContent = file.name + ' を読み込みました。';
  } catch (err) {
    uploadMessage.className = 'text-xs text-red-600';
    uploadMessage.textContent = 'ファイルを読めませんでした: ' + err.message;
  }
  updateUploadPreview();
}

// CSV・JSON はファイルからも読み込めるようにする。
// iPad では「ファイル」アプリが開くので、Gemini の出力を保存しておけばそのまま選べる。
btnUploadFile.addEventListener('click', function () { uploadFile.click(); });

uploadFile.addEventListener('change', async function (e) {
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;
  // まとめて追加の一覧を開いているときや、複数選んだときは、一覧に足す
  if (folderItems || files.length > 1) addListItems(await readListItems(files));
  else await loadFileIntoUploadForm(files[0]);
  uploadFile.value = '';   // 同じファイルを続けて選べるようにする
});

async function saveUpload(overwrite) {
  const parsed = parseUploadText(uploadCsv.value);
  if (parsed.error) {
    uploadMessage.className = 'text-xs text-red-600';
    uploadMessage.textContent = parsed.error;
    return;
  }
  const rows = parsed.rows;
  const folder = uploadDestFolder();
  const path = joinPath(folder, uploadName.value);
  const payload = {
    path: path,
    title: path.split('/').pop(),
    allowSwap: uploadAllowSwap.checked,
    questions: rows.map(function (r) {
      return { question: r.question, answer: r.answer, commentary: r.commentary };
    }),
    overwrite: !!overwrite
  };

  btnUploadSave.disabled = true;
  btnUploadSave.textContent = '保存中…';
  uploadMessage.textContent = '';

  try {
    const r = await api('/api/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    uploadMessage.className = 'text-xs text-green-700';
    uploadMessage.textContent = (r.updated ? '上書き保存しました: ' : '保存しました: ') +
                                r.path + '（' + r.count + '問）' +
                                (r.shared > 0 ? '。' + r.shared + '問は、すでにある同じ問題なので、成績を共有します' : '');
    // 問題の欄と名前の欄は、次の追加のために空にする。フォルダは、そのまま
    uploadCsv.value = '';
    clearUploadName();
    rememberUploadFolder(folder);
    await loadLibrary();
    showUploadFolder(folder);   // 新しく作ったフォルダも、一覧に出る
  } catch (err) {
    if (err.unauthorized) return;
    if (err.data && err.data.exists && !overwrite) {
      if (confirm('同じ場所に問題集があります。上書きしますか？')) {
        await saveUpload(true);
        return;
      }
      uploadMessage.className = 'text-xs text-slate-500';
      uploadMessage.textContent = '保存を中止しました。';
    } else {
      uploadMessage.className = 'text-xs text-red-600';
      uploadMessage.textContent = err.message;
    }
  } finally {
    btnUploadSave.textContent = '保存する';
    updateUploadPreview();
  }
}

btnUploadSave.addEventListener('click', function () {
  if (folderItems) saveFolder(false); else saveUpload(false);
});


// --- フォルダから、まとめて追加する ---
// 選んだフォルダに含まれる CSV ファイル（中のフォルダの分も）を全部拾って、1ファイル1冊として「入れるフォルダ」にまとめて追加する。
// 名前はファイル名。中のフォルダ分けは再現しない。
// 保存する前に、問題集を開いて中身を確かめ、直し・削除・追加ができる（直すのは、読み込んだ内容だけ。元のファイルは変わらない）。
let folderItems = null;     // [{ name, rows: [{ question, answer, commentary }], readError, open }]。フォルダから読んでいないときは null
let folderEdited = false;   // 読み込んだあと、手で直したか（やめる・戻るときに確かめる）

function safePathPart(s) { return s.replace(/[<>:"/|?*\u0000-\u001f\\]/g, '_').trim(); }

// files: { name, webkitRelativePath, text() } の並び
async function readFolderFiles(files) {
  const list = Array.from(files).filter(function (f) {
    const hidden = String(f.webkitRelativePath || f.name).split('/').some(function (p) { return p.charAt(0) === '.'; });
    return !hidden && /\.csv$/i.test(f.name);
  });
  return readListItems(list);
}

// ファイルを、一覧の項目にする（名前の順）
async function readListItems(files) {
  const list = Array.from(files).sort(function (a, b) { return a.name.localeCompare(b.name, 'ja', { numeric: true }); });   // 第2回 を、第10回 より前に
  const items = [];
  for (const f of list) {
    const item = { name: safePathPart(f.name.replace(/\.[^.]+$/, '')), rows: [], readError: null, open: false };
    try {
      item.rows = parseUploadText(await f.text()).rows.map(function (r) {
        return { question: r.question, answer: r.answer, commentary: r.commentary || '' };
      });
    } catch (err) {
      item.readError = 'ファイルを読めませんでした: ' + err.message;
    }
    items.push(item);
  }
  return items;
}

// 保存する問題（問題文と答えの両方があるもの）
function folderRows(item) {
  return item.rows.filter(function (q) { return q.question.trim() && q.answer.trim(); });
}

// 保存できない理由。保存できるなら null。同じ名前は、一覧で先にあるほうだけを保存する
function folderItemError(item) {
  const name = safePathPart(item.name);
  if (!name) return '名前がありません。';
  const first = folderItems.find(function (x) { return safePathPart(x.name) === name && folderRows(x).length > 0; });
  if (first && first !== item && folderRows(item).length > 0) return '同じ名前があります。';
  if (folderRows(item).length === 0) return item.readError || '問題がありません。';
  return null;
}

function folderSavable() { return folderItems.filter(function (x) { return !folderItemError(x); }); }

// 開いた問題集の中身（名前と、問題の一覧）
function renderFolderPanel(item, panel) {
  panel.innerHTML = '';
  panel.classList.toggle('hidden', !item.open);
  if (!item.open) return;
  const changed = function () { folderEdited = true; updateFolderPreview(); };
  const input = function (tag, value, placeholder, onInput) {
    const e = makeEl(tag, 'w-full min-w-0 p-1.5 border border-slate-300 bg-white focus:outline-none focus:border-black');
    e.value = value;
    e.placeholder = placeholder;
    e.addEventListener('input', function () { onInput(e.value); changed(); });
    return e;
  };

  panel.appendChild(input('input', item.name, '問題集の名前', function (v) { item.name = v; item.label.textContent = v; }));
  item.rows.forEach(function (q, i) {
    const box = makeEl('div', 'flex items-start gap-1 border-t border-slate-100 pt-2');
    box.appendChild(makeEl('span', 'w-6 shrink-0 pt-1.5 text-slate-400 text-right', String(i + 1)));
    const fields = makeEl('div', 'flex-1 min-w-0 space-y-1');
    const question = input('textarea', q.question, '問題', function (v) { q.question = v; });
    question.rows = q.question.split('\n').length;
    fields.appendChild(question);
    const second = makeEl('div', 'flex gap-1');
    second.appendChild(input('input', q.answer, '答え', function (v) { q.answer = v; }));
    second.appendChild(input('input', q.commentary, '解説', function (v) { q.commentary = v; }));
    fields.appendChild(second);
    box.appendChild(fields);
    const del = makeEl('button', 'w-8 h-8 shrink-0 text-slate-400 hover:text-red-600 text-base focus:outline-none', '×');
    del.title = 'この問題を削除';
    del.addEventListener('click', function () {
      item.rows.splice(item.rows.indexOf(q), 1);
      renderFolderPanel(item, panel);
      changed();
    });
    box.appendChild(del);
    panel.appendChild(box);
  });
  const add = makeEl('button', 'w-full py-2 border border-slate-300 text-slate-600 hover:border-black hover:text-black focus:outline-none', '＋ 問題を追加');
  add.addEventListener('click', function () {
    item.rows.push({ question: '', answer: '', commentary: '' });
    renderFolderPanel(item, panel);
    changed();
    const areas = panel.querySelectorAll('textarea');
    areas[areas.length - 1].focus();
  });
  panel.appendChild(add);
}

// 問題集の一覧を作り直す（読み込んだとき・外したとき）。入力中の欄が消えないように、直すたびには作り直さない
function renderFolderList() {
  uploadFolderList.innerHTML = '';
  uploadFolderList.appendChild(makeEl('div', 'folder-summary font-bold text-slate-700 py-1'));
  folderItems.forEach(function (item) {
    const wrap = makeEl('div', 'border-t border-slate-200');
    const head = makeEl('div', 'flex items-center gap-2');
    const toggle = makeEl('button', 'flex-1 min-w-0 flex items-center text-left py-2 focus:outline-none');
    const mark = makeEl('span', 'w-4 shrink-0 text-slate-400', item.open ? '▾' : '▸');
    item.label = makeEl('span', 'min-w-0 break-all', item.name);
    toggle.appendChild(mark);
    toggle.appendChild(item.label);
    item.status = makeEl('span', 'shrink-0 text-right');
    const remove = makeEl('button', 'w-8 h-8 shrink-0 text-slate-300 hover:text-red-600 text-base focus:outline-none', '×');
    remove.title = 'この問題集を、追加する一覧から外す';
    const panel = makeEl('div', 'pb-2 space-y-2');
    toggle.addEventListener('click', function () {
      item.open = !item.open;
      mark.textContent = item.open ? '▾' : '▸';
      renderFolderPanel(item, panel);
    });
    remove.addEventListener('click', function () {
      if (!confirm('「' + item.name + '」を、追加する一覧から外しますか？（元のファイルは消えません）')) return;
      folderItems.splice(folderItems.indexOf(item), 1);
      folderEdited = true;
      renderFolderList();
      updateFolderPreview();
    });
    head.appendChild(toggle);
    head.appendChild(item.status);
    head.appendChild(remove);
    wrap.appendChild(head);
    wrap.appendChild(panel);
    renderFolderPanel(item, panel);
    uploadFolderList.appendChild(wrap);
  });
}

// 冊数・問題数・保存できない理由と、保存ボタンを書き直す
function updateFolderPreview() {
  const base = uploadDestFolder();
  const good = folderSavable();
  const total = good.reduce(function (a, x) { return a + folderRows(x).length; }, 0);
  uploadPathPreview.textContent = base ? base.split('/').join('  >  ') + ' の中に入ります' : '一番上に入ります';
  uploadPreview.textContent = '';
  uploadFolderList.querySelector('.folder-summary').textContent = good.length + '冊 ／ ' + total + '問' +
    (folderItems.length > good.length ? '（赤い ' + (folderItems.length - good.length) + ' 件は、保存しません）' : '');
  folderItems.forEach(function (x) {
    const error = folderItemError(x);
    x.status.textContent = error || folderRows(x).length + '問';
    x.status.className = 'shrink-0 text-right ' + (error ? 'text-red-600' : 'text-slate-400');
    x.label.className = 'min-w-0 break-all ' + (error ? 'text-red-600' : 'text-slate-700');
  });
  btnUploadSave.disabled = good.length === 0;
  btnUploadSave.textContent = good.length + '冊を保存する';
}

// 一覧に足す（まだ一覧を開いていなければ、開く）
function addListItems(items) {
  if (!folderItems) { enterFolderMode(items); return; }
  folderItems = folderItems.concat(items);
  folderEdited = true;
  uploadMessage.textContent = '';
  renderFolderList();
  updateFolderPreview();
}

// 読み込んだ内容を手で直していたら、捨てる前に確かめる
function mayLeaveFolder() {
  return !folderItems || !folderEdited || confirm('一覧の内容は、まだ保存されていません。捨てますか？');
}

function enterFolderMode(items) {
  folderItems = items;
  folderEdited = false;
  uploadNameLabel.classList.add('hidden');   // 名前はファイル名なので、打たない
  uploadName.classList.add('hidden');
  uploadTextArea.classList.add('hidden');
  btnUploadPaste.classList.add('hidden');   // まとめて追加の一覧には、貼り付けて足せない
  uploadEmpty.classList.add('hidden');
  uploadFolderBox.classList.remove('hidden');
  btnUploadFolder.textContent = '＋ フォルダから抽出して追加';
  btnUploadFile.textContent = '＋ ファイルを追加';
  uploadMessage.textContent = '';
  renderFolderList();
  updateFolderPreview();
}

function leaveFolderMode() {
  if (!folderItems) return;
  folderItems = null;
  uploadNameLabel.classList.remove('hidden');
  uploadName.classList.remove('hidden');
  showPasteArea(uploadCsv.value.trim() !== '');   // 一覧を開く前に入れた文章があれば、また見せる
  uploadFolderBox.classList.add('hidden');
  btnUploadFolder.textContent = 'フォルダから抽出して読み込む';
  btnUploadFile.textContent = 'ファイルから読み込む';
  btnUploadSave.textContent = '保存する';
}

btnUploadFolder.addEventListener('click', function () { uploadFolder.click(); });
btnUploadFolderCancel.addEventListener('click', function () { if (mayLeaveFolder()) { leaveFolderMode(); updateUploadPreview(); } });

uploadFolder.addEventListener('change', async function () {
  if (!uploadFolder.files || uploadFolder.files.length === 0) return;
  uploadMessage.className = 'text-xs text-slate-500';
  uploadMessage.textContent = '読み込み中…';
  const items = await readFolderFiles(uploadFolder.files);
  uploadFolder.value = '';   // 同じフォルダを続けて選べるようにする
  if (items.length === 0) {
    uploadMessage.textContent = 'このフォルダに、CSV ファイルがありません。';
    return;
  }
  addListItems(items);
  if (folderItems) uploadMessage.textContent = '';
});

async function saveFolder(overwrite) {
  const base = uploadDestFolder();
  const sets = folderSavable().map(function (x) {
    const name = safePathPart(x.name);
    return {
      path: joinPath(base, name),
      title: name,
      allowSwap: uploadAllowSwap.checked,
      questions: folderRows(x)
    };
  });
  const body = JSON.stringify({ kind: 'import', sets: sets, overwrite: !!overwrite });
  const fail = function (text) { uploadMessage.className = 'text-xs text-red-600'; uploadMessage.textContent = text; };
  // 1回の通信で送れる大きさと、冊数には、上限がある
  if (sets.length > 100) { fail('1回に追加できるのは、100冊までです。フォルダを分けてください。'); return; }
  if (new Blob([body]).size > 4 * 1000 * 1000) { fail('合計が大きすぎます（約4MBまで）。フォルダを分けてください。'); return; }

  btnUploadSave.disabled = true;
  btnUploadSave.textContent = '保存中…';
  uploadMessage.textContent = '';
  try {
    const r = await api('/api/questions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body });
    const folder = uploadDestFolder();
    rememberUploadFolder(folder);
    leaveFolderMode();
    uploadAllowSwap.checked = false;
    updateUploadPreview();
    uploadMessage.className = 'text-xs text-green-700';
    uploadMessage.textContent = r.sets + '冊（' + r.count + '問）を保存しました' +
      (r.shared > 0 ? '。' + r.shared + '問は、すでにある同じ問題なので、成績を共有します' : '');
    await loadLibrary();
    showUploadFolder(folder);
  } catch (err) {
    if (err.unauthorized) return;
    if (err.data && err.data.exists && !overwrite) {
      if (confirm(err.data.exists.length + '冊は、同じ場所に問題集があります（' + err.data.exists.slice(0, 3).join('、') +
                  (err.data.exists.length > 3 ? ' など' : '') + '）。上書きしますか？')) {
        await saveFolder(true);
        return;
      }
      uploadMessage.className = 'text-xs text-slate-500';
      uploadMessage.textContent = '保存を中止しました。';
    } else {
      fail(err.message);
    }
  } finally {
    if (folderItems) updateFolderPreview();
  }
}
