
// オフラインでも開けるように、Service Workerを登録する(未対応ブラウザでは何もしない)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((e) => {
      console.error("Service Workerの登録に失敗しました", e);
    });
  });
}

const STORAGE_KEY = "calendarAppData";
const ARCHIVE_KEY = "completedTasksData";

// 保存データが何らかの理由で壊れていても、アプリ全体が止まらないようにするための安全な読み込み関数。
// 壊れていた場合はfallbackの値(空配列/空オブジェクト)を返す。
function safeParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error("保存データの読み込みに失敗しました。初期状態として扱います。", e);
    return fallback;
  }
}

[
  "moneyEntriesData", "moneyCategoriesData",
  "habitEntriesData", "habitNamesData",
  "healthEntriesData", "healthItemsData",
  // 配色の切り替え(モノ/カラー/ダーク/BASIC)をやめてBASIC固定にしたため、不要になった設定
  "themePreference", "colorThemeMode", "practicalModeOn",
].forEach(key => localStorage.removeItem(key));

let openPanelCount = 0;
let savedScrollY = 0; // 一覧表示で下までスクロールしていても、パネルを閉じたら元の位置に戻すため
function lockBackgroundScroll() {
  if (openPanelCount === 0) savedScrollY = window.scrollY;
  openPanelCount++;
  document.body.classList.add("panel-open");
}
function unlockBackgroundScroll() {
  openPanelCount = Math.max(0, openPanelCount - 1);
  if (openPanelCount === 0) {
    document.body.classList.remove("panel-open");
    window.scrollTo(0, savedScrollY);
  }
}

let currentYear;
let currentMonth; // 0-11
let selectedDateKey = null;

const monthLabel = document.getElementById("monthLabel");
const calendarGrid = document.getElementById("calendarGrid");
const prevMonthBtn = document.getElementById("prevMonth");
const nextMonthBtn = document.getElementById("nextMonth");

// 表示のしかた: "calendar"=月表示 / "list"=一覧表示(最後に使った方を覚えておく)
const VIEW_KEY = "calendarViewMode";
const dayList = document.getElementById("dayList");
const viewButtons = document.querySelectorAll(".view-btn");
let currentView = localStorage.getItem(VIEW_KEY) === "list" ? "list" : "calendar";
const openMonthMemoBtn = document.getElementById("openMonthMemo");
const monthMemoOverlay = document.getElementById("monthMemoOverlay");
const monthMemoPanel = document.getElementById("monthMemoPanel");
const closeMonthMemoPanelBtn = document.getElementById("closeMonthMemoPanel");
const monthMemoText = document.getElementById("monthMemoText");
const copyMonthMemoBtn = document.getElementById("copyMonthMemoBtn");
const renameMemoSheetBtn = document.getElementById("renameMemoSheetBtn");
const deleteMemoSheetBtn = document.getElementById("deleteMemoSheetBtn");
const addMemoSheetBtn = document.getElementById("addMemoSheetBtn");
const memoSheetTabs = document.getElementById("memoSheetTabs");
const memoSheetRows = document.getElementById("memoSheetRows");
const checkMemoSheetBtn = document.getElementById("checkMemoSheetBtn");

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// NOTEPADは、Excelのシートのように複数枚に分けて使える。
// 旧: FREE_MEMO_KEY ……メモ帳が1枚だけだった頃の保存場所(文字がそのまま入っている)
// 新: MEMO_SHEETS_KEY …… { sheets: [{ id, name, text, checklist }, ...], activeId } の形で保存する
//     checklist が true のシートは「チェック型」: 中身は文章のまま、1行ずつチェックボックス付きで見せる。
//     チェックした行は、行の頭に「✓ 」を付けて保存する(DONE_MARK)。
// 旧データは、はじめてNOTEPADを開いたときに「シート1」へ自動で引き継ぐ。
// LIST_KEY ………………… 廃止した「LIST」機能の保存場所。あるリストは、NOTEPADを開いたときに
//                        チェック型のシートへ引き継ぐ(migrateOldLists)。「全データ削除」の対象でもある。
const FREE_MEMO_KEY = "freeMemoData";
const MEMO_SHEETS_KEY = "freeMemoSheets";
const LIST_KEY = "checklistListsData";
const DONE_MARK = "✓ ";
const MAX_MEMO_SHEETS = 20;        // シートは20枚まで
const MAX_MEMO_SHEET_NAME = 20;    // シート名は20文字まで

let memoSheets = null; // NOTEPADを開いたときに読み込む

function saveMemoSheets() {
  localStorage.setItem(MEMO_SHEETS_KEY, JSON.stringify(memoSheets));
}

function normalizeMemoSheetName(name) {
  return String(name).trim().slice(0, MAX_MEMO_SHEET_NAME);
}

function loadMemoSheets() {
  const parsed = safeParse(localStorage.getItem(MEMO_SHEETS_KEY), null);
  let data;
  if (parsed && Array.isArray(parsed.sheets) && parsed.sheets.length > 0) {
    // 保存データが多少おかしくても動くように、1枚ずつ整えて読み込む
    const sheets = parsed.sheets.slice(0, MAX_MEMO_SHEETS).map((s, i) => ({
      id: (s && typeof s.id === "string" && s.id) ? s.id : makeId(),
      name: (s && typeof s.name === "string" && s.name.trim()) ? normalizeMemoSheetName(s.name) : "シート" + (i + 1),
      text: (s && typeof s.text === "string") ? s.text : "",
      checklist: !!(s && s.checklist === true),
    }));
    const activeId = sheets.some(s => s.id === parsed.activeId) ? parsed.activeId : sheets[0].id;
    data = { sheets, activeId };
  } else {
    // はじめて開いたとき: 以前のメモ帳(1枚だけの頃)の内容があれば「シート1」に引き継ぐ
    const oldText = localStorage.getItem(FREE_MEMO_KEY) || "";
    const id = makeId();
    data = { sheets: [{ id, name: "シート1", text: oldText, checklist: false }], activeId: id };
    try {
      localStorage.setItem(MEMO_SHEETS_KEY, JSON.stringify(data));
      // 新しい場所に保存できてから、古い場所を消す(保存に失敗したら古い方は消さない)
      localStorage.removeItem(FREE_MEMO_KEY);
    } catch (e) {
      console.error("メモ帳の引き継ぎ保存に失敗しました", e);
    }
  }
  migrateOldLists(data);
  return data;
}

// 廃止した「LIST」(ジャンルごとのチェックリスト)のデータを、NOTEPADの「チェック型のシート」へ引き継ぐ。
// リスト名がシート名になり、チェック済みの項目は行の頭に「✓ 」が付く。
// 新しい場所に保存できてから、古い場所を消す。シートが20枚に達して入りきらないリストは、古い場所に残す
// (シートを減らしてNOTEPADを開き直すと、続きが引き継がれる)。
function migrateOldLists(data) {
  const lists = safeParse(localStorage.getItem(LIST_KEY), []);
  if (!Array.isArray(lists) || lists.length === 0) return;

  const sheetsBefore = data.sheets.length;
  const rest = [];
  lists.forEach(l => {
    if (!l || typeof l !== "object") return; // 読めないものは引き継げないので捨てる
    if (data.sheets.length >= MAX_MEMO_SHEETS) {
      rest.push(l);
      return;
    }
    const items = Array.isArray(l.items) ? l.items : [];
    const text = items
      .filter(it => it && typeof it.text === "string")
      .map(it => (it.done ? DONE_MARK : "") + it.text.replace(/\r?\n/g, " "))
      .join("\n");
    const name = (typeof l.name === "string" && l.name.trim()) ? normalizeMemoSheetName(l.name) : "リスト";
    data.sheets.push({ id: makeId(), name, text, checklist: true });
  });

  try {
    localStorage.setItem(MEMO_SHEETS_KEY, JSON.stringify(data));
    if (rest.length === 0) localStorage.removeItem(LIST_KEY);
    else localStorage.setItem(LIST_KEY, JSON.stringify(rest));
  } catch (e) {
    console.error("LISTの引き継ぎ保存に失敗しました", e);
    data.sheets.length = sheetsBefore; // 保存できなかったので、画面の上でも引き継ぎをなかったことにする(古い方は残してある)
    return;
  }
  if (rest.length > 0) {
    alert(`シートが${MAX_MEMO_SHEETS}枚までのため、以前のリストのうち${rest.length}個はまだ引き継げていません。\n不要なシートを減らしてから、NOTEPADをもう一度開くと、続きが引き継がれます。`);
  }
}

function activeMemoSheet() {
  return memoSheets.sheets.find(s => s.id === memoSheets.activeId) || memoSheets.sheets[0];
}

// シートのタブとメモ欄を、いまの状態に合わせて描き直す
function renderMemoSheets() {
  const activeId = activeMemoSheet().id;
  const prevScroll = memoSheetTabs.scrollLeft; // 作り直してもタブの横スクロール位置が飛ばないように

  memoSheetTabs.innerHTML = "";
  memoSheets.sheets.forEach(sheet => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "list-tab memo-sheet-tab" + (sheet.id === activeId ? " active" : "");
    btn.textContent = (sheet.checklist ? DONE_MARK : "") + sheet.name; // チェック型のシートは、タブの頭に「✓」
    btn.addEventListener("click", () => {
      if (sheet.id === memoSheets.activeId) return;
      memoSheets.activeId = sheet.id;
      saveMemoSheets();
      renderMemoSheets();
    });
    memoSheetTabs.appendChild(btn);
  });

  // 選ばれているタブが画面から見切れていたら、見える位置までだけ動かす
  memoSheetTabs.scrollLeft = prevScroll;
  const activeTab = memoSheetTabs.querySelector(".memo-sheet-tab.active");
  if (activeTab) {
    const left = activeTab.offsetLeft;
    const right = left + activeTab.offsetWidth;
    if (left < memoSheetTabs.scrollLeft) {
      memoSheetTabs.scrollLeft = left;
    } else if (right > memoSheetTabs.scrollLeft + memoSheetTabs.clientWidth) {
      memoSheetTabs.scrollLeft = right - memoSheetTabs.clientWidth;
    }
  }

  // メモ型は1つの入力欄、チェック型は1行ずつの行を見せる(中身はどちらも同じ文章)
  const sheet = activeMemoSheet();
  const isChecklist = sheet.checklist === true;
  monthMemoText.hidden = isChecklist;
  memoSheetRows.hidden = !isChecklist;
  checkMemoSheetBtn.setAttribute("aria-pressed", isChecklist ? "true" : "false");
  if (isChecklist) renderMemoRows();
  else monthMemoText.value = sheet.text;
  addMemoSheetBtn.disabled = memoSheets.sheets.length >= MAX_MEMO_SHEETS;
}

monthMemoText.addEventListener("input", () => {
  if (!memoSheets) return;
  activeMemoSheet().text = monthMemoText.value;
  saveMemoSheets();
});

// ---- チェック型のシート: 1行ずつ「チェックボックス + 文字」を見せる ----
// 文章を行に分ける。頭に「✓」がある行は、チェック済み
function parseMemoLines(text) {
  return text.split("\n").map(line => {
    const m = /^✓\s?/.exec(line);
    return m ? { done: true, text: line.slice(m[0].length) } : { done: false, text: line };
  });
}

function createMemoRow(line) {
  const row = document.createElement("div");
  row.className = "memo-row" + (line.done ? " done" : "");
  const label = document.createElement("label");
  label.className = "memo-row-check";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = line.done;
  box.setAttribute("aria-label", "済み");
  label.appendChild(box);
  const input = document.createElement("textarea");
  input.className = "memo-row-text";
  input.rows = 1;
  input.value = line.text;
  input.setAttribute("aria-label", "やること");
  row.appendChild(label);
  row.appendChild(input);
  return row;
}

// 行の高さを、中の文字の量に合わせる(画面に出ていないときは、高さを測れないので何もしない)
function growMemoRow(box) {
  box.style.height = "auto";
  if (box.scrollHeight > 0) box.style.height = box.scrollHeight + "px";
}
function growAllMemoRows() {
  memoSheetRows.querySelectorAll(".memo-row-text").forEach(growMemoRow);
}

function renderMemoRows() {
  memoSheetRows.innerHTML = "";
  parseMemoLines(activeMemoSheet().text).forEach(line => memoSheetRows.appendChild(createMemoRow(line)));
  // 空のシートの最初の行には、薄い説明を出す
  const first = memoSheetRows.querySelector(".memo-row-text");
  if (first && memoSheetRows.querySelectorAll(".memo-row").length === 1 && first.value === "") {
    first.placeholder = "やることを書く";
  }
  // 一番下: 「＋ 行を追加」と「済みを消す」
  const footer = document.createElement("div");
  footer.className = "memo-row-footer";
  [["memo-row-add", "＋ 行を追加"], ["memo-row-clear", "済みを消す"]].forEach(([cls, label]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "list-tab " + cls;
    btn.textContent = label;
    footer.appendChild(btn);
  });
  memoSheetRows.appendChild(footer);
  growAllMemoRows();
}

// 画面の行 → 文章(チェックした行の頭に「✓ 」を付ける)
function memoRowsToText() {
  return Array.from(memoSheetRows.querySelectorAll(".memo-row"), row => {
    const done = row.querySelector('input[type="checkbox"]').checked;
    const text = row.querySelector(".memo-row-text").value.replace(/\r?\n/g, " ");
    return (done ? DONE_MARK : "") + text;
  }).join("\n");
}

function saveMemoRows() {
  activeMemoSheet().text = memoRowsToText();
  saveMemoSheets();
}

// 行を足す(rowの下。nullなら一番下)。足した行に、すぐ書けるようにする
function addMemoRowAfter(row) {
  const newRow = createMemoRow({ done: false, text: "" });
  if (row) row.after(newRow);
  else memoSheetRows.insertBefore(newRow, memoSheetRows.querySelector(".memo-row-footer"));
  const input = newRow.querySelector(".memo-row-text");
  growMemoRow(input);
  input.focus();
  saveMemoRows();
}

// チェックした行を、まとめて消す
function clearDoneMemoRows() {
  const sheet = activeMemoSheet();
  const lines = parseMemoLines(sheet.text);
  const doneCount = lines.filter(l => l.done).length;
  if (doneCount === 0) {
    alert("チェックした行は、ありません");
    return;
  }
  if (!confirm(`チェックした${doneCount}行を消します。元に戻せませんが、よろしいですか?`)) return;
  sheet.text = lines.filter(l => !l.done).map(l => l.text).join("\n");
  saveMemoSheets();
  renderMemoRows();
}

memoSheetRows.addEventListener("input", (e) => {
  if (e.target.classList.contains("memo-row-text")) {
    growMemoRow(e.target);
    saveMemoRows();
  }
});

memoSheetRows.addEventListener("change", (e) => {
  if (e.target.type === "checkbox") {
    e.target.closest(".memo-row").classList.toggle("done", e.target.checked);
    saveMemoRows();
  }
});

memoSheetRows.addEventListener("keydown", (e) => {
  const input = e.target.closest(".memo-row-text");
  if (!input || e.isComposing || e.keyCode === 229) return; // 日本語の変換中のEnterでは、何もしない
  const row = input.closest(".memo-row");
  if (e.key === "Enter") {
    e.preventDefault();
    addMemoRowAfter(row); // Enterで、下に新しい行
  } else if (e.key === "Backspace" && input.value === "") {
    const prev = row.previousElementSibling;
    if (prev && prev.classList.contains("memo-row")) {
      e.preventDefault(); // 空の行でBackspace → その行を消して、前の行へ
      row.remove();
      const prevInput = prev.querySelector(".memo-row-text");
      prevInput.focus();
      prevInput.setSelectionRange(prevInput.value.length, prevInput.value.length);
      saveMemoRows();
    }
  }
});

memoSheetRows.addEventListener("click", (e) => {
  if (e.target.closest(".memo-row-add")) addMemoRowAfter(null);
  else if (e.target.closest(".memo-row-clear")) clearDoneMemoRows();
});

// 「CHECK」: このシートを、メモ型とチェック型で切り替える(中身は文章のまま。見せ方だけが変わる)
checkMemoSheetBtn.addEventListener("click", () => {
  if (!memoSheets) return;
  const sheet = activeMemoSheet();
  sheet.checklist = !sheet.checklist;
  saveMemoSheets();
  renderMemoSheets();
});

openMonthMemoBtn.addEventListener("click", () => {
  memoSheets = loadMemoSheets();
  renderMemoSheets();
  monthMemoOverlay.classList.remove("hidden");
  monthMemoPanel.classList.remove("hidden");
  lockBackgroundScroll();
  growAllMemoRows(); // 画面に出てから、行の高さを合わせる
});

function closeMonthMemoPanel() {
  monthMemoOverlay.classList.add("hidden");
  monthMemoPanel.classList.add("hidden");
  unlockBackgroundScroll();
}

closeMonthMemoPanelBtn.addEventListener("click", closeMonthMemoPanel);
monthMemoOverlay.addEventListener("click", closeMonthMemoPanel);

// COPY: 開いているシートの文章をそのままコピーする(チェック型のシートは、チェックした行の頭に「✓ 」が付く)
copyMonthMemoBtn.addEventListener("click", async () => {
  if (!memoSheets) return;
  const text = activeMemoSheet().text;
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
  copyMonthMemoBtn.textContent = "コピーしました";
  setTimeout(() => { copyMonthMemoBtn.textContent = "COPY"; }, 1200);
});

// 「＋」: 押すだけで「シート2」のような名前の新しいシートができる(名前はあとからRENAMEで変えられる)
addMemoSheetBtn.addEventListener("click", () => {
  if (!memoSheets) return;
  if (memoSheets.sheets.length >= MAX_MEMO_SHEETS) {
    alert(`シートは${MAX_MEMO_SHEETS}枚までです`);
    return;
  }
  let n = memoSheets.sheets.length + 1;
  while (memoSheets.sheets.some(s => s.name === "シート" + n)) n++;
  const sheet = { id: makeId(), name: "シート" + n, text: "", checklist: false };
  memoSheets.sheets.push(sheet);
  memoSheets.activeId = sheet.id;
  saveMemoSheets();
  renderMemoSheets();
});

renameMemoSheetBtn.addEventListener("click", () => {
  if (!memoSheets) return;
  const sheet = activeMemoSheet();
  const input = prompt(`シートの名前を入力してください(${MAX_MEMO_SHEET_NAME}文字まで)`, sheet.name);
  if (input === null) return; // キャンセル
  const name = normalizeMemoSheetName(input);
  if (!name) return;          // 空の名前にはしない
  sheet.name = name;
  saveMemoSheets();
  renderMemoSheets();
});

deleteMemoSheetBtn.addEventListener("click", () => {
  if (!memoSheets) return;
  const sheet = activeMemoSheet();
  if (memoSheets.sheets.length === 1) {
    // 最後の1枚は、シートそのものは残して中身だけ空にする(シートが0枚にならないように)
    if (sheet.text === "") return;
    if (!confirm("メモ帳の内容をすべて削除します。元に戻せませんが、よろしいですか?")) return;
    sheet.text = "";
  } else {
    if (!confirm(`「${sheet.name}」を削除します。中のメモも含めて元に戻せませんが、よろしいですか?`)) return;
    const index = memoSheets.sheets.indexOf(sheet);
    memoSheets.sheets.splice(index, 1);
    // 消したシートの右隣(なければ左隣)を開く
    memoSheets.activeId = (memoSheets.sheets[index] || memoSheets.sheets[index - 1]).id;
  }
  saveMemoSheets();
  renderMemoSheets();
});

/* ==========================================================================
   HABIT: 月ごとの表。列=項目、行=日付(MONEYと同じ形)。マスをタップすると濃いグレーに塗りつぶされ、もう一度で消える
   保存データの形は、表の形にする前と同じ(縦と横を入れ替えて見せているだけ):
     habitListData = [{ id, name }]
     habitLogData  = { "YYYY-MM-DD": { 項目id: true / false } }
   表の見た目(固定の行と列・曜日の色)と、項目の追加・名前変更の小さな画面は、MONEYと共通
   ========================================================================== */
const HABIT_LIST_KEY = "habitListData";
const HABIT_LOG_KEY = "habitLogData";
const MAX_HABIT_NAME = 20; // 新しく付ける項目は20文字まで

const openHabitBtn = document.getElementById("openHabit");
const habitOverlay = document.getElementById("habitOverlay");
const habitPanel = document.getElementById("habitPanel");
const closeHabitPanelBtn = document.getElementById("closeHabitPanel");
const habitPrevMonthBtn = document.getElementById("habitPrevMonth");
const habitNextMonthBtn = document.getElementById("habitNextMonth");
const habitMonthLabel = document.getElementById("habitMonthLabel");
const habitGridWrap = document.getElementById("habitGridWrap");
const habitGrid = document.getElementById("habitGrid");
const habitEmptyHint = document.getElementById("habitEmptyHint");
const addHabitBtn = document.getElementById("addHabitBtn");
const copyHabitBtn = document.getElementById("copyHabitBtn");
const habitProgressWrap = document.getElementById("habitProgressWrap");
const habitProgressFill = document.getElementById("habitProgressFill");
const habitProgressText = document.getElementById("habitProgressText");

let habitViewYear;
let habitViewMonth; // 0-11

function loadHabitList() {
  const raw = localStorage.getItem(HABIT_LIST_KEY);
  const list = safeParse(raw, []);
  // 過去のバグでIDが重複していた場合に備えて、重複を自動で振り直す
  const seen = new Set();
  let fixed = false;
  list.forEach(h => {
    if (seen.has(h.id)) {
      h.id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      fixed = true;
    }
    seen.add(h.id);
  });
  if (fixed) saveHabitList(list);
  return list;
}
function saveHabitList(list) {
  localStorage.setItem(HABIT_LIST_KEY, JSON.stringify(list));
}
function loadHabitLog() {
  const raw = localStorage.getItem(HABIT_LOG_KEY);
  return safeParse(raw, {});
}
function saveHabitLog(log) {
  localStorage.setItem(HABIT_LOG_KEY, JSON.stringify(log));
}

// 表示している月の、1日〜月末の日付
function habitDayKeys() {
  const daysInMonth = new Date(habitViewYear, habitViewMonth + 1, 0).getDate();
  return Array.from({ length: daysInMonth }, (_, i) => dateKey(habitViewYear, habitViewMonth, i + 1));
}
// keys の日のうち、チェックが付いた日の数(連続でなくてもOK)
function habitCountIn(log, keys, habitId) {
  return keys.filter(key => log[key] && log[key][habitId]).length;
}

// 表を描く。上の3行(項目・今月・全部)と左の日付は、スクロールしても固定される(CSSのsticky)
function renderHabitPanel() {
  const list = loadHabitList();
  const log = loadHabitLog();
  const today = todayKeyString();
  const dayKeys = habitDayKeys();
  const hasItems = list.length > 0;

  habitMonthLabel.textContent = `${habitViewYear}年${habitViewMonth + 1}月`;
  habitGridWrap.hidden = !hasItems;
  habitEmptyHint.classList.toggle("hidden", hasItems);
  habitProgressWrap.classList.toggle("hidden", !hasItems);
  copyHabitBtn.disabled = !hasItems;
  habitGrid.innerHTML = "";
  if (!hasItems) return;

  const thead = habitGrid.createTHead();
  const nameRow = thead.insertRow();
  mgCell(nameRow, "th", "日付", "mg-corner");
  list.forEach(h => mgCell(nameRow, "th", h.name, "mg-cat", { habit: h.id }));

  const monthRow = thead.insertRow();
  mgCell(monthRow, "th", "今月", "mg-rowlabel");
  list.forEach(h => mgCell(monthRow, "td", habitCountIn(log, dayKeys, h.id), "mg-calc"));

  const totalRow = thead.insertRow();
  mgCell(totalRow, "th", "全部", "mg-rowlabel");
  list.forEach(h => mgCell(totalRow, "td", habitCountIn(log, Object.keys(log), h.id), "mg-calc"));

  const body = habitGrid.createTBody();
  dayKeys.forEach((key, i) => {
    const tr = addSheetDayRow(body, habitViewYear, habitViewMonth, i + 1, today);
    list.forEach(h => {
      const done = !!(log[key] && log[key][h.id]);
      const td = mgCell(tr, "td", "", "mg-cell habit-check" + (done ? " habit-done" : ""), { date: key, habit: h.id });
      td.setAttribute("aria-label", `${h.name} ${key}${done ? " 達成" : ""}`);
    });
  });

  const isCurrentMonth = dayKeys.includes(today);
  const doneCount = isCurrentMonth ? list.filter(h => log[today] && log[today][h.id]).length : 0;
  const allDone = doneCount === list.length;
  habitProgressFill.style.width = `${Math.round((doneCount / list.length) * 100)}%`;
  habitProgressText.textContent = !isCurrentMonth ? ""
    : allDone ? "今日はぜんぶ達成!"
    : `今日: ${doneCount} / ${list.length} 達成`;
  habitProgressText.classList.toggle("all-done", allDone);
}

// チェックや項目を変えたあとの描き直し。見ていた位置はそのままにする
function refreshHabitPanel() {
  const wasEmpty = habitGridWrap.hidden;
  const top = habitGridWrap.scrollTop;
  const left = habitGridWrap.scrollLeft;
  renderHabitPanel();
  if (wasEmpty) {
    scrollSheetToToday(habitGridWrap, habitGrid);
    return;
  }
  habitGridWrap.scrollTop = top;
  habitGridWrap.scrollLeft = left;
}

openHabitBtn.addEventListener("click", () => {
  const now = new Date();
  habitViewYear = now.getFullYear();
  habitViewMonth = now.getMonth();
  renderHabitPanel();
  habitOverlay.classList.remove("hidden");
  habitPanel.classList.remove("hidden");
  lockBackgroundScroll();
  scrollSheetToToday(habitGridWrap, habitGrid); // 画面に出してから動かす
});

function closeHabitPanel() {
  closeMoneyDialog();
  habitOverlay.classList.add("hidden");
  habitPanel.classList.add("hidden");
  unlockBackgroundScroll();
}
closeHabitPanelBtn.addEventListener("click", closeHabitPanel);
habitOverlay.addEventListener("click", closeHabitPanel);

habitPrevMonthBtn.addEventListener("click", () => {
  habitViewMonth--;
  if (habitViewMonth < 0) { habitViewMonth = 11; habitViewYear--; }
  renderHabitPanel();
  scrollSheetToToday(habitGridWrap, habitGrid);
});
habitNextMonthBtn.addEventListener("click", () => {
  habitViewMonth++;
  if (habitViewMonth > 11) { habitViewMonth = 0; habitViewYear++; }
  renderHabitPanel();
  scrollSheetToToday(habitGridWrap, habitGrid);
});

habitGrid.addEventListener("click", (e) => {
  const el = e.target.closest("[data-habit]");
  if (!el) return;
  const id = el.dataset.habit;
  const date = el.dataset.date;
  if (!date) { // 項目の名前をタップした
    openHabitItemDialog(id);
    return;
  }
  const log = loadHabitLog();
  log[date] = log[date] || {};
  log[date][id] = !log[date][id];
  saveHabitLog(log);
  refreshHabitPanel();
  if (log[date][id]) { // 塗った瞬間だけ、まん中から広がる動きを付ける
    const cell = [...habitGrid.querySelectorAll("td.habit-done")]
      .find(td => td.dataset.date === date && td.dataset.habit === id);
    if (cell) cell.classList.add("habit-just-done");
  }
});

function habitNameError(name, ownId) {
  if (!name) return "項目を入れてください(例: 早起き)";
  if (name.length > MAX_HABIT_NAME) return `${MAX_HABIT_NAME}文字までにしてください`;
  if (loadHabitList().some(h => h.id !== ownId && h.name === name)) return "同じ名前の項目がすでにあります";
  return null;
}

// 項目の名前をタップ: 名前の変更と、項目の削除
function openHabitItemDialog(id) {
  const item = loadHabitList().find(h => h.id === id);
  if (!item) return;
  showMoneyDialog({
    title: "項目の設定",
    label1: "項目(例: 早起き)",
    value1: item.name,
    extraLabel: "この項目を削除",
    extra: () => {
      if (!confirm(`「${item.name}」を削除します。これまでの記録も含めて元に戻せませんが、よろしいですか?`)) return false;
      saveHabitList(loadHabitList().filter(h => h.id !== id));
      return true;
    },
    ok: (text) => {
      const name = text.trim();
      if (name === item.name) return null; // 変えていなければ、そのまま閉じる
      const error = habitNameError(name, id);
      if (error) return error;
      const list = loadHabitList();
      const target = list.find(h => h.id === id);
      if (target) target.name = name;
      saveHabitList(list);
      return null;
    },
    render: refreshHabitPanel,
  });
}

// 「＋ 項目を追加」
addHabitBtn.addEventListener("click", () => {
  showMoneyDialog({
    title: "項目を追加",
    label1: "項目(例: 早起き・運動・読書)",
    value1: "",
    ok: (text) => {
      const name = text.trim();
      const error = habitNameError(name, null);
      if (error) return error;
      const list = loadHabitList();
      list.push({ id: makeId(), name });
      saveHabitList(list);
      return null;
    },
    render: refreshHabitPanel,
  });
});

copyHabitBtn.addEventListener("click", () => {
  const list = loadHabitList();
  if (list.length === 0) return;
  const log = loadHabitLog();
  const dayKeys = habitDayKeys();
  const clean = (s) => String(s).replace(/[\t\r\n]/g, " ");
  const lines = [["日付", ...list.map(h => clean(h.name))].join("\t")];
  lines.push(["今月", ...list.map(h => habitCountIn(log, dayKeys, h.id))].join("\t"));
  lines.push(["全部", ...list.map(h => habitCountIn(log, Object.keys(log), h.id))].join("\t"));
  dayKeys.forEach((key, i) => {
    const weekday = WEEKDAY_NAMES[new Date(habitViewYear, habitViewMonth, i + 1).getDay()];
    lines.push([`${habitViewMonth + 1}/${i + 1}(${weekday})`, ...list.map(h => (log[key] && log[key][h.id]) ? "■" : "")].join("\t"));
  });
  copySheetText(lines.join("\n"), copyHabitBtn);
});

/* ==========================================================================
   MONEY(家計簿): 月ごとの表。列=項目、行=日付。セルをタップして金額を入れる(エクセルのような形)
   保存データ(localStorage "moneyBookData")の形:
     { "2026-12": { categories: [{ id, name, budget }], cells: { "2026-12-03": { <項目のid>: 金額 } } }, ... }
   ・表の上に固定して見せる「使った」は、その項目のセルの合計。「残り」は 予算 − 使った。
   ・新しい月は、いちばん近い保存済みの月から項目と予算をコピーした「仮の表」として表示する。
     何かを変更したときに、はじめてその月が保存される(見るだけの月は保存しない)。
   ・以前の形(cells のかわりに、1件ずつの明細 entries が入っている月)は、読み込むときに、
     同じ日・同じ項目の明細を合計してセルに直す(明細のメモは引き継がない)。その月を変更して保存すると、新しい形になる。
   ・画面に出す文字は、すべてtextContentで入れる(入力された文字がHTMLとして働かないように)。
   ========================================================================== */
const MONEY_KEY = "moneyBookData";
const MAX_MONEY_AMOUNT = 99999999;   // 金額は1億円未満
const MAX_MONEY_CATEGORIES = 30;     // 項目は30個まで
const MAX_MONEY_NAME = 20;           // 項目名は20文字まで

const openMoneyBtn = document.getElementById("openMoney");
const moneyOverlay = document.getElementById("moneyOverlay");
const moneyPanel = document.getElementById("moneyPanel");
const closeMoneyPanelBtn = document.getElementById("closeMoneyPanel");
const moneyPrevMonthBtn = document.getElementById("moneyPrevMonth");
const moneyNextMonthBtn = document.getElementById("moneyNextMonth");
const moneyMonthLabel = document.getElementById("moneyMonthLabel");
const moneyGridWrap = document.getElementById("moneyGridWrap");
const moneyGrid = document.getElementById("moneyGrid");
const moneyEmptyHint = document.getElementById("moneyEmptyHint");
const addMoneyCategoryBtn = document.getElementById("addMoneyCategoryBtn");
const copyMoneyBtn = document.getElementById("copyMoneyBtn");

// 入力用の小さな画面(金額・予算・項目の名前を入れる)
const moneyDlgOverlay = document.getElementById("moneyDlgOverlay");
const moneyDlg = document.getElementById("moneyDlg");
const moneyDlgTitle = document.getElementById("moneyDlgTitle");
const moneyDlgLabel1 = document.getElementById("moneyDlgLabel1");
const moneyDlgInput1 = document.getElementById("moneyDlgInput1");
const moneyDlgCalc = document.getElementById("moneyDlgCalc");
const moneyDlgPreview = document.getElementById("moneyDlgPreview");
const moneyDlgLabel2 = document.getElementById("moneyDlgLabel2");
const moneyDlgInput2 = document.getElementById("moneyDlgInput2");
const moneyDlgPreview2 = document.getElementById("moneyDlgPreview2");
const moneyDlgError = document.getElementById("moneyDlgError");
const moneyDlgCancel = document.getElementById("moneyDlgCancel");
const moneyDlgOk = document.getElementById("moneyDlgOk");
const moneyDlgExtra = document.getElementById("moneyDlgExtra");

let moneyViewYear;
let moneyViewMonth; // 0-11
let moneyDlgConfig = null;

function moneyMonthKey(year, month) {
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

// 画面に出す金額の形(例: ¥20,000 / -¥3,000)。COPYでは使わない(表計算で計算できるように、数字のまま出す)
function formatYen(n) {
  return (n < 0 ? "-¥" : "¥") + Math.abs(n).toLocaleString("ja-JP");
}

// 入力された式を計算する。数字と + − だけ(例: 800 / 800+650 / 1000-300)。全角・カンマ・円記号・空白は許す。
// 読めないときは null。範囲(0以上・上限以下)のチェックは、呼ぶ側で行う。
function evalMoneyExpr(text) {
  const s = String(text)
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/＋/g, "+")
    .replace(/[－−]/g, "-")
    .replace(/[,，、\s円¥￥]/g, "");
  if (!/^\d+([+-]\d+)*$/.test(s)) return null;
  const total = s.match(/[+-]?\d+/g).reduce((sum, part) => sum + Number(part), 0);
  return Number.isSafeInteger(total) ? total : null;
}

// 0〜上限の整数だけを受け取る(予算など)。読めない・範囲外は null
function parseMoneyAmount(text) {
  const n = evalMoneyExpr(text);
  return (n !== null && n >= 0 && n <= MAX_MONEY_AMOUNT) ? n : null;
}

function loadMoneyBook() {
  const raw = safeParse(localStorage.getItem(MONEY_KEY), {});
  return (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {};
}
function saveMoneyBook(book) {
  localStorage.setItem(MONEY_KEY, JSON.stringify(book));
}

// 保存データが多少おかしくても動くように、1つずつ整えて読み込む
function cleanMoneyCategories(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(c => c && typeof c === "object")
    .slice(0, MAX_MONEY_CATEGORIES)
    .map((c, i) => ({
      id: (typeof c.id === "string" && c.id) ? c.id : "c" + i,
      name: (typeof c.name === "string" && c.name.trim()) ? c.name.trim().slice(0, MAX_MONEY_NAME) : "項目" + (i + 1),
      budget: (Number.isInteger(c.budget) && c.budget >= 0 && c.budget <= MAX_MONEY_AMOUNT) ? c.budget : 0,
    }));
}

// セル(日付ごと・項目ごとの金額)。この月の日付で、1以上の整数のものだけを残す
function cleanMoneyCells(obj, monthKey) {
  const out = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  Object.keys(obj).forEach(date => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.slice(0, 7) !== monthKey) return;
    const day = obj[date];
    if (!day || typeof day !== "object" || Array.isArray(day)) return;
    Object.keys(day).forEach(catId => {
      const n = day[catId];
      if (Number.isInteger(n) && n > 0 && n <= MAX_MONEY_AMOUNT) {
        (out[date] = out[date] || {})[catId] = n;
      }
    });
  });
  return out;
}

// 以前の形(1件ずつの明細)を、セルに直す。同じ日・同じ項目の明細は合計する(メモは引き継がない)
function moneyCellsFromEntries(entries, monthKey) {
  const out = {};
  if (!Array.isArray(entries)) return out;
  entries.forEach(e => {
    if (!e || typeof e !== "object" || typeof e.catId !== "string" || typeof e.date !== "string") return;
    if (!Number.isInteger(e.amount) || e.amount <= 0 || e.amount > MAX_MONEY_AMOUNT) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date) || e.date.slice(0, 7) !== monthKey) return;
    const day = out[e.date] = out[e.date] || {};
    day[e.catId] = Math.min(MAX_MONEY_AMOUNT, (day[e.catId] || 0) + e.amount);
  });
  return out;
}

// その月の表を返す。保存されていない月は、いちばん近い保存済みの月(なければ、あとの月)から
// 項目と予算だけをコピーした「仮の表」を返す。項目のidはコピー元と同じにして、仮の表でも毎回同じidになるようにする。
function getMoneyMonth(book, year, month) {
  const key = moneyMonthKey(year, month);
  const saved = book[key];
  if (saved && typeof saved === "object" && Array.isArray(saved.categories)) {
    const cells = (saved.cells && typeof saved.cells === "object")
      ? cleanMoneyCells(saved.cells, key)
      : moneyCellsFromEntries(saved.entries, key);
    return { key, categories: cleanMoneyCategories(saved.categories), cells };
  }
  const keys = Object.keys(book)
    .filter(k => /^\d{4}-\d{2}$/.test(k) && book[k] && Array.isArray(book[k].categories) && book[k].categories.length > 0)
    .sort();
  const earlier = keys.filter(k => k < key);
  const later = keys.filter(k => k > key);
  const source = earlier.length > 0 ? earlier[earlier.length - 1] : (later.length > 0 ? later[0] : null);
  return { key, categories: source ? cleanMoneyCategories(book[source].categories) : [], cells: {} };
}

// いま見ている月の表を変更して保存する(仮の表だった月は、ここではじめて保存される)
function updateMoneyMonth(mutator) {
  const book = loadMoneyBook();
  const m = getMoneyMonth(book, moneyViewYear, moneyViewMonth);
  mutator(m);
  book[m.key] = { categories: m.categories, cells: m.cells };
  saveMoneyBook(book);
}

function currentMoneyMonth() {
  return getMoneyMonth(loadMoneyBook(), moneyViewYear, moneyViewMonth);
}

// 項目ごとの 予算・使った・残り と、合計。日ごとの合計(dayTotals)も求める
function summarizeMoney(m) {
  const known = new Set(m.categories.map(c => c.id));
  const spentById = {};
  const dayTotals = {};
  Object.keys(m.cells).forEach(date => {
    Object.keys(m.cells[date]).forEach(id => {
      if (!known.has(id)) return; // 消した項目の金額は数えない
      spentById[id] = (spentById[id] || 0) + m.cells[date][id];
      dayTotals[date] = (dayTotals[date] || 0) + m.cells[date][id];
    });
  });
  const rows = m.categories.map(c => {
    const spent = spentById[c.id] || 0;
    return { id: c.id, name: c.name, budget: c.budget, spent, left: c.budget - spent };
  });
  const total = rows.reduce(
    (t, r) => ({ budget: t.budget + r.budget, spent: t.spent + r.spent, left: t.left + r.left }),
    { budget: 0, spent: 0, left: 0 }
  );
  return { rows, total, dayTotals };
}

function mgCell(tr, tag, text, className, data) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.textContent = text;
  if (data) Object.keys(data).forEach(k => { el.dataset[k] = data[k]; });
  tr.appendChild(el);
  return el;
}

// 表の「日付の行」を1つ作る(MONEYとHABITで共通)。日曜は赤・土曜は青・祝日は赤(月表示のカレンダーと同じ決まり)
function addSheetDayRow(body, year, month, day, today) {
  const date = dateKey(year, month, day);
  const weekday = new Date(year, month, day).getDay();
  const tr = body.insertRow();
  tr.className = "mg-day"
    + (weekday === 0 ? " sun" : weekday === 6 ? " sat" : "")
    + (getAutoHolidayName(date) ? " national" : "")
    + (date === today ? " today" : "");
  tr.dataset.date = date;

  const th = document.createElement("th");
  th.className = "mg-date";
  th.scope = "row";
  th.textContent = day;
  const wd = document.createElement("span");
  wd.className = "wd";
  wd.textContent = WEEKDAY_NAMES[weekday];
  th.appendChild(wd);
  tr.appendChild(th);
  return tr;
}

// 表を描く。上の4行(項目名・予算・使った・残り)は、スクロールしても上に固定される(CSSのsticky)
function renderMoneyPanel() {
  moneyMonthLabel.textContent = `${moneyViewYear}年${moneyViewMonth + 1}月`;
  const m = currentMoneyMonth();
  const { rows, total, dayTotals } = summarizeMoney(m);
  const hasCategories = rows.length > 0;

  moneyGridWrap.hidden = !hasCategories;
  moneyEmptyHint.classList.toggle("hidden", hasCategories);
  copyMoneyBtn.disabled = !hasCategories;
  moneyGrid.innerHTML = "";
  if (!hasCategories) return;

  const thead = moneyGrid.createTHead();
  const nameRow = thead.insertRow();
  mgCell(nameRow, "th", "日付", "mg-corner");
  rows.forEach(r => mgCell(nameRow, "th", r.name, "mg-cat", { kind: "cat", cat: r.id }));
  mgCell(nameRow, "th", "合計", "mg-sumhead");

  const budgetRow = thead.insertRow();
  mgCell(budgetRow, "th", "予算", "mg-rowlabel");
  rows.forEach(r => mgCell(budgetRow, "td", formatYen(r.budget), "mg-budget", { kind: "budget", cat: r.id }));
  mgCell(budgetRow, "td", formatYen(total.budget), "mg-sum");

  const spentRow = thead.insertRow();
  mgCell(spentRow, "th", "使った", "mg-rowlabel");
  rows.forEach(r => mgCell(spentRow, "td", formatYen(r.spent), "mg-calc"));
  mgCell(spentRow, "td", formatYen(total.spent), "mg-sum");

  const leftRow = thead.insertRow();
  mgCell(leftRow, "th", "残り", "mg-rowlabel");
  rows.forEach(r => mgCell(leftRow, "td", formatYen(r.left), "mg-calc" + (r.left < 0 ? " over" : "")));
  mgCell(leftRow, "td", formatYen(total.left), "mg-sum" + (total.left < 0 ? " over" : ""));

  // 日付の行(1日〜月末)
  const body = moneyGrid.createTBody();
  const monthKey = moneyMonthKey(moneyViewYear, moneyViewMonth);
  const daysInMonth = new Date(moneyViewYear, moneyViewMonth + 1, 0).getDate();
  const todayKey = todayKeyString();
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${monthKey}-${String(day).padStart(2, "0")}`;
    const tr = addSheetDayRow(body, moneyViewYear, moneyViewMonth, day, todayKey);

    const dayCells = m.cells[date] || {};
    rows.forEach(r => mgCell(tr, "td", dayCells[r.id] ? formatYen(dayCells[r.id]) : "", "mg-cell", { kind: "cell", date, cat: r.id }));
    mgCell(tr, "td", dayTotals[date] ? formatYen(dayTotals[date]) : "", "mg-sum");
  }
}

// 今日の行が、上に固定された行の下に見える位置まで動かす(今日がその月になければ、先頭へ)
function scrollSheetToToday(wrap, table) {
  wrap.scrollTop = 0;
  wrap.scrollLeft = 0;
  const row = table.querySelector(".mg-day.today");
  if (!row || !table.tHead) return;
  wrap.scrollTop = Math.max(0, row.offsetTop - table.tHead.offsetHeight - 72);
}
function scrollMoneyGridToToday() {
  scrollSheetToToday(moneyGridWrap, moneyGrid);
}

openMoneyBtn.addEventListener("click", () => {
  // いまカレンダーで見ている月の家計簿を開く
  moneyViewYear = currentYear;
  moneyViewMonth = currentMonth;
  renderMoneyPanel();
  moneyOverlay.classList.remove("hidden");
  moneyPanel.classList.remove("hidden");
  lockBackgroundScroll();
  scrollMoneyGridToToday(); // 画面に出してから動かす
});

function closeMoneyPanel() {
  closeMoneyDialog();
  moneyOverlay.classList.add("hidden");
  moneyPanel.classList.add("hidden");
  unlockBackgroundScroll();
}
closeMoneyPanelBtn.addEventListener("click", closeMoneyPanel);
moneyOverlay.addEventListener("click", closeMoneyPanel);

moneyPrevMonthBtn.addEventListener("click", () => {
  moneyViewMonth--;
  if (moneyViewMonth < 0) { moneyViewMonth = 11; moneyViewYear--; }
  renderMoneyPanel();
  scrollMoneyGridToToday();
});
moneyNextMonthBtn.addEventListener("click", () => {
  moneyViewMonth++;
  if (moneyViewMonth > 11) { moneyViewMonth = 0; moneyViewYear++; }
  renderMoneyPanel();
  scrollMoneyGridToToday();
});

// ---- 入力用の小さな画面 ----
// 画面の下ではなく上のほうに出す(iPhoneのキーボードに隠れないように)。
// cfg: { title, label1, value1, placeholder1, numeric1, calc, label2, value2, placeholder2, numeric2,
//        preview, extraLabel, extra(), ok(値1, 値2) → エラーの文章 or null }
function showMoneyDialog(cfg) {
  moneyDlgConfig = cfg;
  moneyDlgTitle.textContent = cfg.title;
  moneyDlgLabel1.textContent = cfg.label1;
  moneyDlgInput1.value = cfg.value1 || "";
  moneyDlgInput1.placeholder = cfg.placeholder1 || "";
  moneyDlgInput1.inputMode = cfg.numeric1 ? "numeric" : "text";
  moneyDlgCalc.hidden = !cfg.calc;
  const hasSecond = !!cfg.label2;
  moneyDlgLabel2.hidden = !hasSecond;
  moneyDlgInput2.hidden = !hasSecond;
  moneyDlgPreview2.hidden = !(hasSecond && cfg.numeric2);
  if (hasSecond) {
    moneyDlgLabel2.textContent = cfg.label2;
    moneyDlgInput2.value = cfg.value2 || "";
    moneyDlgInput2.placeholder = cfg.placeholder2 || "";
    moneyDlgInput2.inputMode = cfg.numeric2 ? "numeric" : "text";
  }
  moneyDlgError.textContent = "";
  moneyDlgExtra.hidden = !cfg.extraLabel;
  moneyDlgExtra.textContent = cfg.extraLabel || "";
  moneyDlgOverlay.classList.remove("hidden");
  moneyDlg.classList.remove("hidden");
  updateMoneyDlgPreview();
  moneyDlgInput1.focus();
  moneyDlgInput1.select();
}

function closeMoneyDialog() {
  moneyDlgOverlay.classList.add("hidden");
  moneyDlg.classList.add("hidden");
  moneyDlgConfig = null;
}

// 金額の欄の下に、¥とカンマを付けた形を見せる(足し算の答えもここに出る。例: 800+650 → ＝ ¥1,450)
function showMoneyPreview(preview, input, isAmount) {
  const n = isAmount ? evalMoneyExpr(input.value) : null;
  preview.textContent = (n !== null && n >= 0) ? `＝ ${formatYen(n)}` : "";
}

function updateMoneyDlgPreview() {
  const cfg = moneyDlgConfig;
  showMoneyPreview(moneyDlgPreview, moneyDlgInput1, cfg && cfg.numeric1);
  showMoneyPreview(moneyDlgPreview2, moneyDlgInput2, cfg && cfg.numeric2);
}

moneyDlgInput1.addEventListener("input", updateMoneyDlgPreview);
moneyDlgInput2.addEventListener("input", updateMoneyDlgPreview);
[moneyDlgInput1, moneyDlgInput2].forEach(input => {
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { // 日本語の変換中のEnterは無視
      e.preventDefault();
      moneyDlgOk.click();
    }
  });
});

// 「＋」「－」: iPhoneの数字キーボードには出ないので、ボタンで入れる(キーボードは閉じない)
moneyDlgCalc.addEventListener("mousedown", (e) => e.preventDefault());
moneyDlgCalc.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-op]");
  if (!btn) return;
  const input = moneyDlgInput1;
  const start = input.selectionStart === null ? input.value.length : input.selectionStart;
  const end = input.selectionEnd === null ? start : input.selectionEnd;
  input.value = input.value.slice(0, start) + btn.dataset.op + input.value.slice(end);
  input.focus();
  input.setSelectionRange(start + 1, start + 1);
  updateMoneyDlgPreview();
});

moneyDlgOk.addEventListener("click", () => {
  if (!moneyDlgConfig) return;
  const error = moneyDlgConfig.ok(moneyDlgInput1.value, moneyDlgInput2.value);
  if (error) {
    moneyDlgError.textContent = error;
    return;
  }
  const render = moneyDlgConfig.render || renderMoneyPanel;
  closeMoneyDialog();
  render();
});
moneyDlgExtra.addEventListener("click", () => {
  if (!moneyDlgConfig || !moneyDlgConfig.extra) return;
  if (moneyDlgConfig.extra() === false) return; // 確認でキャンセルされた
  const render = moneyDlgConfig.render || renderMoneyPanel;
  closeMoneyDialog();
  render();
});
moneyDlgCancel.addEventListener("click", closeMoneyDialog);
moneyDlgOverlay.addEventListener("click", closeMoneyDialog);

function setMoneyCell(date, catId, amount) {
  updateMoneyMonth(m => {
    if (amount > 0) {
      (m.cells[date] = m.cells[date] || {})[catId] = amount;
    } else if (m.cells[date]) {
      delete m.cells[date][catId];
      if (Object.keys(m.cells[date]).length === 0) delete m.cells[date];
    }
  });
}

// セルをタップ: その日・その項目に使った金額を入れる
function openMoneyCellDialog(date, catId) {
  const m = currentMoneyMonth();
  const cat = m.categories.find(c => c.id === catId);
  if (!cat) return;
  const current = (m.cells[date] || {})[catId] || 0;
  const parts = date.split("-");
  const weekday = WEEKDAY_NAMES[new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).getDay()];
  showMoneyDialog({
    title: `${Number(parts[1])}/${Number(parts[2])}(${weekday}) ${cat.name}`,
    label1: "使った金額(円)",
    value1: current ? String(current) : "",
    placeholder1: "例: 800 または 800+650",
    numeric1: true,
    calc: true,
    extraLabel: current ? "この日の金額を消す" : "",
    extra: () => { setMoneyCell(date, catId, 0); return true; },
    ok: (text) => {
      if (text.trim() === "") { // 空にしてOK = 消す
        setMoneyCell(date, catId, 0);
        return null;
      }
      const n = evalMoneyExpr(text);
      if (n === null) return "数字で入れてください(例: 800 / 800+650)";
      if (n < 0) return "マイナスにはできません";
      if (n > MAX_MONEY_AMOUNT) return "金額が大きすぎます(1億円未満)";
      setMoneyCell(date, catId, n);
      return null;
    },
  });
}

// 「予算」のセルをタップ: その項目の1か月の予算を変える(この月だけ変わる)
function openMoneyBudgetDialog(catId) {
  const cat = currentMoneyMonth().categories.find(c => c.id === catId);
  if (!cat) return;
  showMoneyDialog({
    title: `${cat.name}の予算`,
    label1: "1か月の予算(円・この月だけ変わります)",
    value1: String(cat.budget),
    placeholder1: "例: 20000",
    numeric1: true,
    ok: (text) => {
      const n = text.trim() === "" ? 0 : parseMoneyAmount(text);
      if (n === null) return "数字で入れてください(例: 20000)";
      updateMoneyMonth(m => { const c = m.categories.find(x => x.id === catId); if (c) c.budget = n; });
      return null;
    },
  });
}

// 項目の名前をタップ: 名前の変更と、項目の削除
function openMoneyCategoryDialog(catId) {
  const cat = currentMoneyMonth().categories.find(c => c.id === catId);
  if (!cat) return;
  showMoneyDialog({
    title: "項目の設定",
    label1: "項目(例: 昼食代)",
    value1: cat.name,
    extraLabel: "この項目を削除",
    extra: () => {
      if (!confirm(`「${cat.name}」を削除します。この月の金額も消えます。元に戻せませんが、よろしいですか?`)) return false;
      updateMoneyMonth(m => {
        m.categories = m.categories.filter(c => c.id !== catId);
        Object.keys(m.cells).forEach(date => {
          delete m.cells[date][catId];
          if (Object.keys(m.cells[date]).length === 0) delete m.cells[date];
        });
      });
      return true;
    },
    ok: (text) => {
      const name = text.trim().slice(0, MAX_MONEY_NAME);
      if (!name) return "項目を入れてください(例: 昼食代)";
      if (currentMoneyMonth().categories.some(c => c.id !== catId && c.name === name)) return "同じ名前の項目がすでにあります";
      updateMoneyMonth(m => { const c = m.categories.find(x => x.id === catId); if (c) c.name = name; });
      return null;
    },
  });
}

// 「＋ 項目を追加」
addMoneyCategoryBtn.addEventListener("click", () => {
  showMoneyDialog({
    title: "項目を追加",
    label1: "項目(例: 昼食代)",
    value1: "",
    label2: "1か月の予算(円・あとで変えられます)",
    value2: "",
    placeholder2: "例: 20000",
    numeric2: true,
    ok: (nameText, budgetText) => {
      const name = nameText.trim().slice(0, MAX_MONEY_NAME);
      if (!name) return "項目を入れてください(例: 昼食代)";
      const budget = budgetText.trim() === "" ? 0 : parseMoneyAmount(budgetText);
      if (budget === null) return "予算は数字で入れてください(例: 20000)";
      const m = currentMoneyMonth();
      if (m.categories.length >= MAX_MONEY_CATEGORIES) return `項目は${MAX_MONEY_CATEGORIES}個までです`;
      if (m.categories.some(c => c.name === name)) return "同じ名前の項目がすでにあります";
      updateMoneyMonth(mm => { mm.categories.push({ id: makeId(), name, budget }); });
      return null;
    },
  });
});

// 表のタップ(セル・予算・項目名)
moneyGrid.addEventListener("click", (e) => {
  const el = e.target.closest("[data-kind]");
  if (!el) return;
  if (el.dataset.kind === "cell") openMoneyCellDialog(el.dataset.date, el.dataset.cat);
  else if (el.dataset.kind === "budget") openMoneyBudgetDialog(el.dataset.cat);
  else if (el.dataset.kind === "cat") openMoneyCategoryDialog(el.dataset.cat);
});

// 表全体を、表計算ソフトにそのまま貼り付けられる形(タブ区切り)でコピーする。金額はカンマなしの数字にする
copyMoneyBtn.addEventListener("click", () => {
  const m = currentMoneyMonth();
  const { rows, total, dayTotals } = summarizeMoney(m);
  if (rows.length === 0) return;
  const clean = (s) => String(s).replace(/[\t\r\n]/g, " ");
  const lines = [["日付", ...rows.map(r => clean(r.name)), "合計"].join("\t")];
  lines.push(["予算", ...rows.map(r => r.budget), total.budget].join("\t"));
  lines.push(["使った", ...rows.map(r => r.spent), total.spent].join("\t"));
  lines.push(["残り", ...rows.map(r => r.left), total.left].join("\t"));
  const daysInMonth = new Date(moneyViewYear, moneyViewMonth + 1, 0).getDate();
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${moneyMonthKey(moneyViewYear, moneyViewMonth)}-${String(day).padStart(2, "0")}`;
    const weekday = WEEKDAY_NAMES[new Date(moneyViewYear, moneyViewMonth, day).getDay()];
    const dayCells = m.cells[date] || {};
    lines.push([`${moneyViewMonth + 1}/${day}(${weekday})`, ...rows.map(r => dayCells[r.id] || ""), dayTotals[date] || ""].join("\t"));
  }
  copySheetText(lines.join("\n"), copyMoneyBtn);
});

// 表をクリップボードに入れて、ボタンの文字で知らせる(MONEYとHABITで共通)
async function copySheetText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
  button.textContent = "コピーしました";
  setTimeout(() => { button.textContent = "COPY"; }, 1200);
}


const overlay = document.getElementById("overlay");
const panel = document.getElementById("panel");
const panelDate = document.getElementById("panelDate");
const closePanelBtn = document.getElementById("closePanel");
const holidayCheck = document.getElementById("holidayCheck");
const markChecks = document.getElementById("markChecks");
const scheduleInput = document.getElementById("scheduleInput");
const scheduleTimeInput = document.getElementById("scheduleTimeInput");
const addScheduleBtn = document.getElementById("addSchedule");
const scheduleList = document.getElementById("scheduleList");
const taskInput = document.getElementById("taskInput");
const addTaskBtn = document.getElementById("addTask");
const taskList = document.getElementById("taskList");
const diaryText = document.getElementById("diaryText");
const saveDiaryBtn = document.getElementById("saveDiary");

const openTaskArchiveBtn = document.getElementById("openTaskArchive");
const archiveOverlay = document.getElementById("archiveOverlay");
const archivePanel = document.getElementById("archivePanel");
const closeArchivePanelBtn = document.getElementById("closeArchivePanel");
const archiveList = document.getElementById("archiveList");

const openScheduleListBtn = document.getElementById("openScheduleList");
const scheduleListOverlay = document.getElementById("scheduleListOverlay");
const scheduleListPanel = document.getElementById("scheduleListPanel");
const closeScheduleListPanelBtn = document.getElementById("closeScheduleListPanel");
const scheduleListAll = document.getElementById("scheduleListAll");
const scheduleSearchInput = document.getElementById("scheduleSearchInput");

const openDiaryListBtn = document.getElementById("openDiaryList");
const diaryOverlay = document.getElementById("diaryOverlay");
const diaryPanel = document.getElementById("diaryPanel");
const closeDiaryPanelBtn = document.getElementById("closeDiaryPanel");
const diaryListEl = document.getElementById("diaryListEl");

const openExportBtn = document.getElementById("openExport");
const exportOverlay = document.getElementById("exportOverlay");
const exportPanel = document.getElementById("exportPanel");
const closeExportPanelBtn = document.getElementById("closeExportPanel");
const exportText = document.getElementById("exportText");
const copyExportBtn = document.getElementById("copyExportBtn");
const exportRangeFrom = document.getElementById("exportRangeFrom");
const exportRangeTo = document.getElementById("exportRangeTo");
const bulkDeleteFrom = document.getElementById("bulkDeleteFrom");
const bulkDeleteTo = document.getElementById("bulkDeleteTo");
const bulkDeleteBtn = document.getElementById("bulkDeleteBtn");
const exportCheckSchedule = document.getElementById("exportCheckSchedule");
const exportCheckMemo = document.getElementById("exportCheckMemo");
const exportCheckTask = document.getElementById("exportCheckTask");
const exportCheckHoliday = document.getElementById("exportCheckHoliday");
const exportCheckMarkStar = document.getElementById("exportCheckMarkStar");
const exportCheckMarkHeart = document.getElementById("exportCheckMarkHeart");
const exportCheckMarkCircle = document.getElementById("exportCheckMarkCircle");
const exportCheckMarkTriangle = document.getElementById("exportCheckMarkTriangle");
const exportCheckMarkCross = document.getElementById("exportCheckMarkCross");
const exportQuickChecksEl = document.getElementById("exportQuickChecks");

function closeMenuPanel() {
  // ハンバーガーメニューは廃止済み。各パネルを開く前の後始末として呼ばれるため関数だけ残している。
}

const openHelpBtn = document.getElementById("openHelp");
const helpOverlay = document.getElementById("helpOverlay");
const helpPanel = document.getElementById("helpPanel");
const closeHelpPanelBtn = document.getElementById("closeHelpPanel");

const modeButtons = document.querySelectorAll(".mode-btn");
const modeHintLabel = document.getElementById("modeHintLabel");
const modeHint = document.getElementById("modeHint");
let activeMode = null; // "holiday" | "star" | "heart" | "smile" | "delete" | null (null = オフ)

const deleteActionBar = document.getElementById("deleteActionBar");
const deleteSelectionCount = document.getElementById("deleteSelectionCount");
const deleteSelectedBtn = document.getElementById("deleteSelectedBtn");
const cancelDeleteSelectionBtn = document.getElementById("cancelDeleteSelectionBtn");
const deleteSelection = new Set();

function updateDeleteActionBar() {
  if (activeMode === "delete") {
    deleteActionBar.classList.remove("hidden");
    deleteSelectionCount.textContent = `${deleteSelection.size}件選択中`;
    deleteSelectedBtn.disabled = deleteSelection.size === 0;
  } else {
    deleteActionBar.classList.add("hidden");
  }
}

function toggleDeleteSelection(key) {
  if (deleteSelection.has(key)) {
    deleteSelection.delete(key);
  } else {
    deleteSelection.add(key);
  }
  updateDeleteActionBar();
  updateDayCell(key);
}

deleteSelectedBtn.addEventListener("click", () => {
  if (deleteSelection.size === 0) return;
  const ok = confirm(`選択した${deleteSelection.size}件の日付の記録(印・予定・タスク・メモ)を完全に削除します。元に戻せませんが、よろしいですか?`);
  if (!ok) return;
  const data = loadData();
  deleteSelection.forEach(key => { delete data[key]; });
  saveData(data);
  deleteSelection.clear();
  setActiveMode("off");
  renderCalendar();
});

cancelDeleteSelectionBtn.addEventListener("click", () => {
  deleteSelection.clear();
  updateDeleteActionBar();
  renderCalendar();
});

const MARK_DEFS = [
  { key: "star", emoji: "☆︎", label: "☆︎" },
  { key: "heart", emoji: "♡︎", label: "♡︎" },
  { key: "circle", emoji: "○︎", label: "○︎" },
  { key: "triangle", emoji: "△︎", label: "△︎" },
  { key: "cross", emoji: "×︎", label: "×︎" },
];

const MODE_LABELS = { holiday: "休み" };
MARK_DEFS.forEach(def => { MODE_LABELS[def.key] = def.label; });

markChecks.innerHTML = MARK_DEFS.map(def =>
  `<label><input type="checkbox" data-mark="${def.key}"> <span data-mark-key="${def.key}">${def.emoji}</span></label>`
).join("");

// 予定入力のクイック定型文(空の枠に「バイト」などを登録すると、そのままボタンの表示になる)
const SCHEDULE_QUICK_TEXT_KEY = "scheduleQuickTextData";
const SCHEDULE_QUICK_SLOT_COUNT = 3;
const scheduleQuickMarksEl = document.getElementById("scheduleQuickMarks");
const scheduleQuickEditBtn = document.getElementById("scheduleQuickEditBtn");
let scheduleQuickEditMode = false;

function loadScheduleQuickText() {
  const raw = localStorage.getItem(SCHEDULE_QUICK_TEXT_KEY);
  return safeParse(raw, {});
}
function saveScheduleQuickText(map) {
  localStorage.setItem(SCHEDULE_QUICK_TEXT_KEY, JSON.stringify(map));
}

// 予定の文字列が、クイック登録(A/B/C)のどれかと一致するかを調べる。
// 一致すれば枠番号(0,1,2)を、しなければnullを返す。
function findQuickSlotByText(text) {
  const map = loadScheduleQuickText();
  for (let i = 0; i < SCHEDULE_QUICK_SLOT_COUNT; i++) {
    if (map[String(i)] === text) return i;
  }
  return null;
}

const QUICK_SLOT_LABELS = ["A", "B", "C"];

function renderScheduleQuickMarks() {
  const map = loadScheduleQuickText();
  scheduleQuickMarksEl.innerHTML = "";
  for (let i = 0; i < SCHEDULE_QUICK_SLOT_COUNT; i++) {
    const slot = String(i);
    const existing = map[slot] || "";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "schedule-quick-mark-btn" + (existing ? "" : " empty");
    btn.textContent = existing || QUICK_SLOT_LABELS[i];
    btn.title = existing ? `予定欄に「${existing}」と入力` : `タップして、よく使う予定の文字を登録(${QUICK_SLOT_LABELS[i]})`;
    btn.addEventListener("click", () => {
      const current = loadScheduleQuickText();
      const currentExisting = current[slot] || "";
      if (scheduleQuickEditMode || !currentExisting) {
        const next = prompt("よく使う予定の文字を登録してください(空にすると登録解除)", currentExisting);
        const trimmed = next === null ? null : next.trim();
        if (trimmed !== null) {
          if (trimmed === "") {
            delete current[slot];
          } else {
            current[slot] = trimmed;
          }
          saveScheduleQuickText(current);
        }
        scheduleQuickEditMode = false;
        scheduleQuickEditBtn.classList.remove("active");
        // 登録直後に予定欄へ自動でフォーカスすると、prompt()を閉じたEnterキーが
        // 漏れて予定が誤って追加されることがあるため、あえてフォーカスは移さない。
        if (trimmed) {
          scheduleInput.value = trimmed;
        }
        renderScheduleQuickMarks();
        renderExportQuickChecks();
        return;
      }
      // 予定欄に文字を入れるところまで。時間を選んでからADDで確定してもらう。
      scheduleInput.value = currentExisting;
      scheduleInput.focus();
    });
    scheduleQuickMarksEl.appendChild(btn);
  }
}

scheduleQuickEditBtn.addEventListener("click", () => {
  scheduleQuickEditMode = !scheduleQuickEditMode;
  scheduleQuickEditBtn.classList.toggle("active", scheduleQuickEditMode);
});

renderScheduleQuickMarks();

function renderExportQuickChecks() {
  const map = loadScheduleQuickText();
  exportQuickChecksEl.innerHTML = "";
  for (let i = 0; i < SCHEDULE_QUICK_SLOT_COUNT; i++) {
    const slot = String(i);
    const text = map[slot] || "";
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = `exportCheckQuick${i}`;
    checkbox.dataset.quickSlot = slot;
    if (!text) checkbox.disabled = true;
    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(
      ` ${QUICK_SLOT_LABELS[i]}(${text || "未登録"})`
    ));
    checkbox.addEventListener("change", refreshExportText);
    exportQuickChecksEl.appendChild(label);
  }
}

function loadData() {
  const raw = localStorage.getItem(STORAGE_KEY);
  return safeParse(raw, {});
}

function saveData(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function dateKey(year, month, day) {
  const mm = String(month + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function getDayData(data, key) {
  const raw = data[key] || {};
  const marks = {};
  MARK_DEFS.forEach(def => { marks[def.key] = !!(raw.marks && raw.marks[def.key]); });
  return {
    holiday: !!raw.holiday,
    marks,
    schedule: raw.schedule || [],
    tasks: raw.tasks || [],
    memo: raw.memo !== undefined ? raw.memo : (raw.diary || ""),
  };
}

// 国の祝日の名前を返す(祝日でない日は "")。key は "2026-11-03" の形式。
// holidays.js の計算で求めるので、通信はしません。
// 注意: これは「表示するときだけ」使います。localStorageの保存データには入れません。
function getAutoHolidayName(key) {
  if (typeof getHolidayName !== "function") return ""; // holidays.jsが読み込めなかったときも、カレンダー自体は動かす
  const parts = key.split("-").map(Number);
  return getHolidayName(parts[0], parts[1], parts[2]);
}

// 予定は文字列(旧形式)と{text, time}(新形式)が混在しうるので、常にこの形に揃えて扱う
function normalizeScheduleItem(item) {
  if (typeof item === "string") return { text: item, time: "" };
  return { text: item.text || "", time: item.time || "" };
}

// 時間ありの予定だけを時系列で並べ、時間なしの予定は先頭に元の順番のまま残す。
// 削除・完了などは元の配列のインデックスで行うため、{item, index}のペアで返す。
function sortScheduleEntries(schedule) {
  return schedule
    .map((raw, index) => ({ item: normalizeScheduleItem(raw), index }))
    .sort((a, b) => {
      if (!a.item.time && !b.item.time) return 0;
      if (!a.item.time) return -1;
      if (!b.item.time) return 1;
      return a.item.time < b.item.time ? -1 : a.item.time > b.item.time ? 1 : 0;
    });
}

function loadArchive() {
  const raw = localStorage.getItem(ARCHIVE_KEY);
  return safeParse(raw, []);
}

function saveArchive(list) {
  localStorage.setItem(ARCHIVE_KEY, JSON.stringify(list));
}

// 印(☆♡○△×)を並べた1行を作る(月表示のマスも、一覧表示の行も、これを使う)
function createMarkRow(activeMarks) {
  const markRow = document.createElement("div");
  markRow.className = "mark-row";
  activeMarks.forEach((def, index) => {
    const span = document.createElement("span");
    span.textContent = def.emoji;
    span.dataset.markKey = def.key;
    markRow.appendChild(span);
    if (index < activeMarks.length - 1) markRow.appendChild(document.createTextNode(" "));
  });
  return markRow;
}

// 日付をタップしたときの動き(月表示のマスも、一覧表示の行も、同じ)
function handleDayTap(key) {
  if (activeMode === "delete") {
    toggleDeleteSelection(key);
  } else if (activeMode) {
    applyModeToDay(key, activeMode);
  } else {
    openPanel(key);
  }
}

function buildDayCell(key, day, dayData, todayKey) {
  // 国の祝日なら名前が入る(祝日でない日は "")
  const autoHolidayName = getAutoHolidayName(key);
  // 曜日(0=日曜 … 6=土曜)。日付の数字を日曜=赤系・土曜=青系にするための印に使う
  const weekday = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))).getDay();
  const cell = document.createElement("div");
  cell.className = "day-cell"
    + (weekday === 0 ? " sun" : weekday === 6 ? " sat" : "")
    + (dayData.holiday ? " holiday" : "")
    + (autoHolidayName ? " national" : "")
    + (key === todayKey ? " today" : "");
  cell.dataset.key = key;

  const numberEl = document.createElement("div");
  numberEl.className = "day-number";
  numberEl.textContent = day;
  cell.appendChild(numberEl);

  if (dayData.holiday) {
    const holidayLabel = document.createElement("div");
    holidayLabel.className = "holiday-label";
    holidayLabel.textContent = "休み";
    cell.appendChild(holidayLabel);
  }

  if (autoHolidayName) {
    const nationalLabel = document.createElement("div");
    nationalLabel.className = "national-label";
    // 「成人の日」などの名前(マスが狭いので短い名前)を表示する
    nationalLabel.textContent = getHolidayShortName(autoHolidayName);
    cell.appendChild(nationalLabel);
  }

  const activeMarks = MARK_DEFS.filter(def => dayData.marks[def.key]);
  if (activeMarks.length > 0) cell.appendChild(createMarkRow(activeMarks));

  if (activeMode === "delete" && deleteSelection.has(key)) {
    cell.classList.add("selected-for-delete");
  }

  cell.addEventListener("click", () => handleDayTap(key));

  if (dayData.schedule && dayData.schedule.length > 0) {
    const scheduleEl = document.createElement("div");
    scheduleEl.className = "day-schedule";
    const first = normalizeScheduleItem(dayData.schedule[0]);
    const extra = dayData.schedule.length > 1 ? ` 他${dayData.schedule.length - 1}件` : "";
    const quickSlot = findQuickSlotByText(first.text);
    if (quickSlot !== null) {
      // クイック登録(A/B/C)に登録した予定は、内容を伏せてA/B/Cの文字だけ表示する
      scheduleEl.textContent = QUICK_SLOT_LABELS[quickSlot] + extra;
    } else {
      const truncated = first.text.length > 8 ? first.text.slice(0, 8) + "…" : first.text;
      const prefix = first.time ? `${first.time} ` : "";
      scheduleEl.textContent = prefix + truncated + extra;
    }
    cell.appendChild(scheduleEl);
  }

  const infoParts = [];
  if (dayData.tasks && dayData.tasks.length > 0) {
    infoParts.push(`タスク ${dayData.tasks.length}`);
  }
  if (dayData.memo && dayData.memo.trim() !== "") {
    infoParts.push("メモあり");
  }
  if (infoParts.length > 0) {
    const infoEl = document.createElement("div");
    infoEl.className = "day-info";
    infoEl.textContent = infoParts.join(" / ");
    cell.appendChild(infoEl);
  }

  return cell;
}

const WEEKDAY_NAMES = ["日", "月", "火", "水", "木", "金", "土"];

// 一覧表示: 1日分の「行」を作る。予定とタスクは全件、メモは1行目だけを出す。
function buildDayRow(key, day, dayData, todayKey) {
  const autoHolidayName = getAutoHolidayName(key);
  const weekday = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))).getDay();
  const row = document.createElement("div");
  row.className = "day-row"
    + (weekday === 0 ? " sun" : weekday === 6 ? " sat" : "")
    + (dayData.holiday ? " holiday" : "")
    + (autoHolidayName ? " national" : "")
    + (key === todayKey ? " today" : "");
  row.dataset.key = key;

  // 左: 日にちと曜日
  const dateEl = document.createElement("div");
  dateEl.className = "row-date";
  const dayEl = document.createElement("span");
  dayEl.className = "row-day";
  dayEl.textContent = day;
  const dowEl = document.createElement("span");
  dowEl.className = "row-dow";
  dowEl.textContent = WEEKDAY_NAMES[weekday];
  dateEl.appendChild(dayEl);
  dateEl.appendChild(dowEl);
  row.appendChild(dateEl);

  // 右: 休み・祝日名・印 / 予定 / タスク / メモ
  const body = document.createElement("div");
  body.className = "row-body";

  const activeMarks = MARK_DEFS.filter(def => dayData.marks[def.key]);
  if (dayData.holiday || autoHolidayName || activeMarks.length > 0) {
    const tags = document.createElement("div");
    tags.className = "row-tags";
    if (dayData.holiday) {
      const rest = document.createElement("span");
      rest.className = "row-rest";
      rest.textContent = "休み";
      tags.appendChild(rest);
    }
    if (autoHolidayName) {
      const holiday = document.createElement("span");
      holiday.className = "row-holiday";
      holiday.textContent = autoHolidayName; // 一覧は広いので、短くせず正式な名前を出す
      tags.appendChild(holiday);
    }
    if (activeMarks.length > 0) tags.appendChild(createMarkRow(activeMarks));
    body.appendChild(tags);
  }

  // 予定は時間順に全件。クイック登録(A/B/C)の予定は、月表示のマスと同じく内容を伏せてA/B/Cの文字だけ出す
  sortScheduleEntries(dayData.schedule).forEach(({ item }) => {
    const line = document.createElement("div");
    line.className = "row-sch";
    if (item.time) {
      const time = document.createElement("span");
      time.className = "row-time";
      time.textContent = item.time;
      line.appendChild(time);
    }
    const quickSlot = findQuickSlotByText(item.text);
    line.appendChild(document.createTextNode(quickSlot !== null ? QUICK_SLOT_LABELS[quickSlot] : item.text));
    body.appendChild(line);
  });

  // タスクは未完了のものだけが日ごとに保存されている(完了すると履歴へ移る)ので、全件並べる
  (dayData.tasks || []).forEach(task => {
    const line = document.createElement("div");
    line.className = "row-task";
    line.textContent = "□ " + task.text;
    body.appendChild(line);
  });

  // メモは最初の1行だけ(全文は、行をタップして開く入力画面で読める)
  const memoLine = (dayData.memo || "").split(/\r?\n/).find(l => l.trim() !== "");
  if (memoLine !== undefined) {
    const memo = document.createElement("div");
    memo.className = "row-memo";
    memo.textContent = "メモ: " + memoLine.trim();
    body.appendChild(memo);
  }
  row.appendChild(body);

  if (activeMode === "delete" && deleteSelection.has(key)) {
    row.classList.add("selected-for-delete");
  }
  row.addEventListener("click", () => handleDayTap(key));
  return row;
}

function todayKeyString() {
  const now = new Date();
  return dateKey(now.getFullYear(), now.getMonth(), now.getDate());
}

// 一覧表示: 1日〜月末の行を縦に並べ、一番下に「前の月・次の月」を置く(上までもどらなくていいように)
function renderDayList() {
  dayList.innerHTML = "";
  const data = loadData();
  const todayKey = todayKeyString();
  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  for (let day = 1; day <= daysInMonth; day++) {
    const key = dateKey(currentYear, currentMonth, day);
    dayList.appendChild(buildDayRow(key, day, getDayData(data, key), todayKey));
  }

  const nav = document.createElement("div");
  nav.className = "list-nav";
  [["‹ 前の月", prevMonthBtn], ["次の月 ›", nextMonthBtn]].forEach(([label, target]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "list-tab";
    btn.textContent = label;
    btn.addEventListener("click", () => target.click());
    nav.appendChild(btn);
  });
  dayList.appendChild(nav);
}

// 一覧表示では「今日」の行が見える位置へ。今日がその月になければ、先頭へ
function scrollListToFocus() {
  const todayRow = currentView === "list" ? dayList.querySelector(".day-row.today") : null;
  if (todayRow) {
    todayRow.scrollIntoView({ block: "center" });
  } else {
    window.scrollTo(0, 0);
  }
}

function renderCalendar() {
  monthLabel.innerHTML = `<span class="month-label-year">${currentYear}年</span> <span class="month-label-month">${currentMonth + 1}月</span>`;

  // 表示のしかた(月表示 / 一覧表示)に合わせて、見せる方だけを作る
  document.documentElement.dataset.view = currentView;
  viewButtons.forEach(btn => {
    const active = btn.dataset.view === currentView;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  if (currentView === "list") {
    calendarGrid.innerHTML = "";
    renderDayList();
    return;
  }
  dayList.innerHTML = "";
  calendarGrid.innerHTML = "";

  const data = loadData();
  const firstDayOfWeek = new Date(currentYear, currentMonth, 1).getDay();
  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const todayKey = todayKeyString();

  for (let i = 0; i < firstDayOfWeek; i++) {
    const empty = document.createElement("div");
    empty.className = "day-cell empty";
    calendarGrid.appendChild(empty);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const key = dateKey(currentYear, currentMonth, day);
    const dayData = getDayData(data, key);
    calendarGrid.appendChild(buildDayCell(key, day, dayData, todayKey));
  }
}

// 印つけモード・削除モードでの連続タップ用に、カレンダー全体を作り直さず
// タップされたそのマス1つだけを差し替える(全体再構築より軽く、反応が速い)
function updateDayCell(key) {
  const isList = currentView === "list";
  const oldCell = (isList ? dayList : calendarGrid).querySelector(`[data-key="${key}"]`);
  if (!oldCell) {
    renderCalendar();
    return;
  }
  const day = Number(key.slice(-2));
  const data = loadData();
  const dayData = getDayData(data, key);
  const newCell = (isList ? buildDayRow : buildDayCell)(key, day, dayData, todayKeyString());
  oldCell.replaceWith(newCell);
}

function applyModeToDay(key, mode) {
  const data = loadData();
  const dayData = getDayData(data, key);
  if (mode === "holiday") {
    dayData.holiday = !dayData.holiday;
  } else {
    dayData.marks[mode] = !dayData.marks[mode];
  }
  data[key] = dayData;
  saveData(data);
  updateDayCell(key);
}

function setActiveMode(mode) {
  if (activeMode !== "delete" || mode !== "delete") {
    deleteSelection.clear();
  }
  activeMode = (mode === "off") ? null : mode;
  modeButtons.forEach(btn => {
    const btnIsActive = activeMode === null ? btn.dataset.mode === "off" : btn.dataset.mode === activeMode;
    btn.classList.toggle("active", btnIsActive);
  });
  if (activeMode === "delete") {
    modeHintLabel.textContent = "選択中: 削除 ／ 削除したい日付をタップして選び(複数選択可)、下の「選択した日を削除」ボタンを押してください";
    modeHint.classList.remove("hidden");
  } else if (activeMode) {
    modeHintLabel.textContent = `選択中: ${MODE_LABELS[activeMode]} ／ 日付をタップするとON/OFFが切り替わります`;
    modeHint.classList.remove("hidden");
  } else {
    modeHintLabel.textContent = "";
    modeHint.classList.add("hidden");
  }
  updateDeleteActionBar();
  if (currentYear !== undefined) renderCalendar();
}

modeButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    const clickedMode = btn.dataset.mode;
    // 選択中の印ボタンをもう一度押したら、OFFに戻す
    const isAlreadyActive = clickedMode !== "off" && activeMode === clickedMode;
    setActiveMode(isAlreadyActive ? "off" : clickedMode);
    closeMenuPanel();
  });
});

setActiveMode("off");

function openPanel(key) {
  selectedDateKey = key;
  const data = loadData();
  const dayData = getDayData(data, key);

  panelDate.textContent = key;
  // 確定せずに残っていた入力(未追加の予定・タスク)が別の日に紛れ込まないようクリアする。
  // 時間欄だけは、同じ時間を続けて別の日に入力しやすいようあえて残す。
  scheduleInput.value = "";
  taskInput.value = "";
  holidayCheck.checked = dayData.holiday;
  markChecks.querySelectorAll("input[data-mark]").forEach(input => {
    input.checked = dayData.marks[input.dataset.mark];
  });
  diaryText.value = dayData.memo || "";
  renderScheduleList(dayData.schedule);
  renderTaskList(dayData.tasks);

  overlay.classList.remove("hidden");
  panel.classList.remove("hidden");
  lockBackgroundScroll();
}

function closePanel() {
  overlay.classList.add("hidden");
  panel.classList.add("hidden");
  unlockBackgroundScroll();
  selectedDateKey = null;
  scheduleQuickEditMode = false;
  scheduleQuickEditBtn.classList.remove("active");
  renderCalendar();
}

function renderScheduleList(schedule) {
  scheduleList.innerHTML = "";
  sortScheduleEntries(schedule).forEach(({ item, index }) => {
    const li = document.createElement("li");

    if (item.time) {
      const timeSpan = document.createElement("span");
      timeSpan.className = "schedule-item-time";
      timeSpan.textContent = item.time;
      li.appendChild(timeSpan);
    }

    const span = document.createElement("span");
    span.textContent = item.text;

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-task";
    deleteBtn.textContent = "削除";
    deleteBtn.addEventListener("click", () => deleteSchedule(index));

    li.appendChild(span);
    li.appendChild(deleteBtn);
    scheduleList.appendChild(li);
  });
}

function deleteSchedule(index) {
  const dayData = updateSelectedDay(d => {
    d.schedule.splice(index, 1);
  });
  renderScheduleList(dayData.schedule);
}

function renderTaskList(tasks) {
  taskList.innerHTML = "";
  tasks.forEach((task, index) => {
    const li = document.createElement("li");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = false;
    checkbox.addEventListener("change", () => toggleTask(index));

    const span = document.createElement("span");
    span.textContent = task.text;

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-task";
    deleteBtn.textContent = "削除";
    deleteBtn.addEventListener("click", () => deleteTask(index));

    li.appendChild(checkbox);
    li.appendChild(span);
    li.appendChild(deleteBtn);
    taskList.appendChild(li);
  });
}

function updateSelectedDay(mutator) {
  const data = loadData();
  const dayData = getDayData(data, selectedDateKey);
  mutator(dayData);
  data[selectedDateKey] = dayData;
  saveData(data);
  return dayData;
}

function toggleTask(index) {
  let completedText = null;
  const dayData = updateSelectedDay(d => {
    completedText = d.tasks[index].text;
    d.tasks.splice(index, 1);
  });
  const archive = loadArchive();
  archive.push({ text: completedText, date: selectedDateKey });
  saveArchive(archive);
  renderTaskList(dayData.tasks);
}

function deleteTask(index) {
  const dayData = updateSelectedDay(d => {
    d.tasks.splice(index, 1);
  });
  renderTaskList(dayData.tasks);
}

addTaskBtn.addEventListener("click", () => {
  const text = taskInput.value.trim();
  if (text === "") return;
  const dayData = updateSelectedDay(d => {
    d.tasks.push({ text, done: false });
  });
  renderTaskList(dayData.tasks);
  taskInput.value = "";
});

taskInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addTaskBtn.click();
});

addScheduleBtn.addEventListener("click", () => {
  const text = scheduleInput.value.trim();
  if (text === "") return;
  const time = scheduleTimeInput.value; // 未入力なら ""(時間なしの予定として扱う)
  const dayData = updateSelectedDay(d => {
    d.schedule.push({ text, time });
  });
  renderScheduleList(dayData.schedule);
  scheduleInput.value = "";
  scheduleTimeInput.value = "";
});

scheduleTimeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addScheduleBtn.click();
});

scheduleInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addScheduleBtn.click();
});

holidayCheck.addEventListener("change", () => {
  updateSelectedDay(d => {
    d.holiday = holidayCheck.checked;
  });
});

markChecks.addEventListener("change", (e) => {
  const input = e.target;
  if (!input.dataset.mark) return;
  updateSelectedDay(d => { d.marks[input.dataset.mark] = input.checked; });
});

saveDiaryBtn.addEventListener("click", () => {
  updateSelectedDay(d => {
    d.memo = diaryText.value;
  });
  saveDiaryBtn.textContent = "保存しました";
  setTimeout(() => { saveDiaryBtn.textContent = "メモを保存"; }, 1200);
});

closePanelBtn.addEventListener("click", closePanel);
overlay.addEventListener("click", closePanel);

function completeTaskFromList(dayKey, index) {
  const data = loadData();
  const dayData = getDayData(data, dayKey);
  const task = dayData.tasks[index];
  if (!task) return;
  dayData.tasks.splice(index, 1);
  data[dayKey] = dayData;
  saveData(data);

  const archive = loadArchive();
  archive.push({ text: task.text, date: dayKey });
  saveArchive(archive);

  renderArchiveList();
}

function deleteTaskFromList(dayKey, index) {
  const data = loadData();
  const dayData = getDayData(data, dayKey);
  dayData.tasks.splice(index, 1);
  data[dayKey] = dayData;
  saveData(data);
  renderArchiveList();
}

function renderArchiveList() {
  const data = loadData();
  const archive = loadArchive();
  archiveList.innerHTML = "";

  const pendingEntries = Object.keys(data)
    .filter(key => data[key].tasks && data[key].tasks.length > 0)
    .sort((a, b) => a.localeCompare(b));

  const pendingHeading = document.createElement("li");
  pendingHeading.className = "task-list-heading";
  pendingHeading.textContent = "未完了のタスク";
  archiveList.appendChild(pendingHeading);

  let hasPending = false;
  pendingEntries.forEach(dayKey => {
    data[dayKey].tasks.forEach((task, index) => {
      hasPending = true;
      const li = document.createElement("li");

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = false;
      checkbox.addEventListener("change", () => completeTaskFromList(dayKey, index));

      const dateSpan = document.createElement("span");
      dateSpan.className = "archive-item-date";
      dateSpan.textContent = dayKey;

      const textSpan = document.createElement("span");
      textSpan.textContent = task.text;

      const deleteBtn = document.createElement("button");
      deleteBtn.className = "delete-task";
      deleteBtn.textContent = "削除";
      deleteBtn.addEventListener("click", () => deleteTaskFromList(dayKey, index));

      li.appendChild(checkbox);
      li.appendChild(dateSpan);
      li.appendChild(textSpan);
      li.appendChild(deleteBtn);
      archiveList.appendChild(li);
    });
  });
  if (!hasPending) {
    const li = document.createElement("li");
    li.textContent = "未完了のタスクはありません";
    archiveList.appendChild(li);
  }

  const doneHeading = document.createElement("li");
  doneHeading.className = "task-list-heading";
  doneHeading.textContent = "完了済みのタスク";
  archiveList.appendChild(doneHeading);

  if (archive.length === 0) {
    const li = document.createElement("li");
    li.textContent = "完了したタスクはまだありません";
    archiveList.appendChild(li);
    return;
  }
  archive.forEach((item, index) => {
    const li = document.createElement("li");
    li.classList.add("done");

    const dateSpan = document.createElement("span");
    dateSpan.className = "archive-item-date";
    dateSpan.textContent = item.date;

    const textSpan = document.createElement("span");
    textSpan.textContent = item.text;

    const restoreBtn = document.createElement("button");
    restoreBtn.className = "delete-task";
    restoreBtn.textContent = "未完了に戻す";
    restoreBtn.addEventListener("click", () => {
      const current = loadArchive();
      current.splice(index, 1);
      saveArchive(current);

      const data = loadData();
      const dayData = getDayData(data, item.date);
      dayData.tasks.push({ text: item.text, done: false });
      data[item.date] = dayData;
      saveData(data);

      renderArchiveList();
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-task";
    deleteBtn.textContent = "完全に削除";
    deleteBtn.addEventListener("click", () => {
      const current = loadArchive();
      current.splice(index, 1);
      saveArchive(current);
      renderArchiveList();
    });

    li.appendChild(dateSpan);
    li.appendChild(textSpan);
    li.appendChild(restoreBtn);
    li.appendChild(deleteBtn);
    archiveList.appendChild(li);
  });
}

openTaskArchiveBtn.addEventListener("click", () => {
  closeMenuPanel();
  renderArchiveList();
  archiveOverlay.classList.remove("hidden");
  archivePanel.classList.remove("hidden");
  lockBackgroundScroll();
});

function closeArchivePanel() {
  archiveOverlay.classList.add("hidden");
  archivePanel.classList.add("hidden");
  unlockBackgroundScroll();
}

closeArchivePanelBtn.addEventListener("click", closeArchivePanel);
archiveOverlay.addEventListener("click", closeArchivePanel);

function deleteScheduleFromList(dayKey, index) {
  const data = loadData();
  const dayData = getDayData(data, dayKey);
  dayData.schedule.splice(index, 1);
  data[dayKey] = dayData;
  saveData(data);
  renderScheduleListAll();
}

function appendScheduleItem(dayKey, item, index, todayKey) {
  const li = document.createElement("li");
  if (dayKey === todayKey) li.classList.add("today-item");
  if (dayKey < todayKey) li.classList.add("past-item");

  const dateSpan = document.createElement("span");
  dateSpan.className = "archive-item-date";
  dateSpan.textContent = item.time ? `${dayKey} ${item.time}` : dayKey;

  const textSpan = document.createElement("span");
  textSpan.textContent = item.text;

  const deleteBtn = document.createElement("button");
  deleteBtn.className = "delete-task";
  deleteBtn.textContent = "削除";
  deleteBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    deleteScheduleFromList(dayKey, index);
  });

  li.appendChild(dateSpan);
  li.appendChild(textSpan);
  li.appendChild(deleteBtn);
  li.addEventListener("click", () => {
    closeScheduleListPanel();
    openPanel(dayKey);
  });
  scheduleListAll.appendChild(li);
}

function renderScheduleListAll() {
  const data = loadData();
  const todayKey = dateKey(new Date().getFullYear(), new Date().getMonth(), new Date().getDate());
  const keyword = scheduleSearchInput.value.trim();

  const entries = Object.keys(data)
    .filter(key => {
      const schedule = data[key].schedule;
      if (!schedule || schedule.length === 0) return false;
      if (!keyword) return true;
      return schedule.some(raw => normalizeScheduleItem(raw).text.includes(keyword));
    })
    .sort((a, b) => a.localeCompare(b));

  scheduleListAll.innerHTML = "";

  const upcomingHeading = document.createElement("li");
  upcomingHeading.className = "task-list-heading";
  upcomingHeading.textContent = "これからの予定";
  scheduleListAll.appendChild(upcomingHeading);

  let hasUpcoming = false;
  entries.forEach(dayKey => {
    if (dayKey < todayKey) return;
    sortScheduleEntries(data[dayKey].schedule).forEach(({ item, index }) => {
      if (keyword && !item.text.includes(keyword)) return;
      hasUpcoming = true;
      appendScheduleItem(dayKey, item, index, todayKey);
    });
  });
  if (!hasUpcoming) {
    const li = document.createElement("li");
    li.textContent = "これからの予定はありません";
    scheduleListAll.appendChild(li);
  }

  const pastHeading = document.createElement("li");
  pastHeading.className = "task-list-heading";
  pastHeading.textContent = "過去の予定";
  scheduleListAll.appendChild(pastHeading);

  let hasPast = false;
  entries
    .filter(dayKey => dayKey < todayKey)
    .sort((a, b) => b.localeCompare(a))
    .forEach(dayKey => {
      sortScheduleEntries(data[dayKey].schedule).forEach(({ item, index }) => {
        if (keyword && !item.text.includes(keyword)) return;
        hasPast = true;
        appendScheduleItem(dayKey, item, index, todayKey);
      });
    });
  if (!hasPast) {
    const li = document.createElement("li");
    li.textContent = "過去の予定はありません";
    scheduleListAll.appendChild(li);
  }
}

openScheduleListBtn.addEventListener("click", () => {
  closeMenuPanel();
  scheduleSearchInput.value = "";
  renderScheduleListAll();
  scheduleListOverlay.classList.remove("hidden");
  scheduleListPanel.classList.remove("hidden");
  lockBackgroundScroll();
});

scheduleSearchInput.addEventListener("input", () => {
  renderScheduleListAll();
});

function closeScheduleListPanel() {
  scheduleListOverlay.classList.add("hidden");
  scheduleListPanel.classList.add("hidden");
  unlockBackgroundScroll();
}

closeScheduleListPanelBtn.addEventListener("click", closeScheduleListPanel);
scheduleListOverlay.addEventListener("click", closeScheduleListPanel);

function renderDiaryList() {
  const data = loadData();
  const entries = Object.keys(data)
    .filter(key => data[key].memo && data[key].memo.trim() !== "")
    .sort((a, b) => b.localeCompare(a));

  diaryListEl.innerHTML = "";
  if (entries.length === 0) {
    const li = document.createElement("li");
    li.textContent = "メモはまだありません";
    diaryListEl.appendChild(li);
    return;
  }

  entries.forEach(key => {
    const li = document.createElement("li");
    li.className = "diary-item";

    const dateEl = document.createElement("div");
    dateEl.className = "archive-item-date";
    dateEl.textContent = key;

    const textEl = document.createElement("div");
    textEl.className = "diary-item-text";
    textEl.textContent = data[key].memo;

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-task";
    deleteBtn.textContent = "削除";
    deleteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const current = loadData();
      if (current[key]) {
        current[key].memo = "";
        saveData(current);
      }
      renderDiaryList();
    });

    li.appendChild(dateEl);
    li.appendChild(textEl);
    li.appendChild(deleteBtn);
    li.addEventListener("click", () => {
      closeDiaryPanel();
      openPanel(key);
    });
    diaryListEl.appendChild(li);
  });
}

openDiaryListBtn.addEventListener("click", () => {
  closeMenuPanel();
  renderDiaryList();
  diaryOverlay.classList.remove("hidden");
  diaryPanel.classList.remove("hidden");
  lockBackgroundScroll();
});

function closeDiaryPanel() {
  diaryOverlay.classList.add("hidden");
  diaryPanel.classList.add("hidden");
  unlockBackgroundScroll();
}

closeDiaryPanelBtn.addEventListener("click", closeDiaryPanel);
diaryOverlay.addEventListener("click", closeDiaryPanel);

prevMonthBtn.addEventListener("click", () => {
  currentMonth--;
  if (currentMonth < 0) {
    currentMonth = 11;
    currentYear--;
  }
  renderCalendar();
  if (currentView === "list") scrollListToFocus();
});

nextMonthBtn.addEventListener("click", () => {
  currentMonth++;
  if (currentMonth > 11) {
    currentMonth = 0;
    currentYear++;
  }
  renderCalendar();
  if (currentView === "list") scrollListToFocus();
});

// 「月表示」「一覧表示」の切り替え
viewButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    const next = btn.dataset.view === "list" ? "list" : "calendar";
    if (next === currentView) return;
    currentView = next;
    localStorage.setItem(VIEW_KEY, next);
    renderCalendar();
    scrollListToFocus();
  });
});

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const WEEKDAY_LABELS_JA = ["日", "月", "火", "水", "木", "金", "土"];

function formatExportDate(key) {
  // key: "YYYY-MM-DD"
  const [yearStr, monthStr, dayStr] = key.split("-");
  const month = Number(monthStr);
  const day = Number(dayStr);
  const weekday = WEEKDAY_LABELS_JA[new Date(`${key}T00:00:00`).getDay()];
  return {
    year: yearStr,
    monthDay: `${month}.${day}`,
    weekday,
  };
}

function generateCsv(options) {
  const opts = options || {};
  const includeSchedule = !!opts.schedule;
  const includeMemo = !!opts.memo;
  const includeTask = !!opts.task;
  const includeHoliday = !!opts.holiday;
  const includeMarks = opts.marks || {};
  const from = opts.from || "";
  const to = opts.to || "";
  const quickSlots = opts.quickSlots || [];
  const quickTextMap = loadScheduleQuickText();
  const activeQuickSlots = quickSlots
    .filter(slot => quickTextMap[slot])
    .map(slot => ({ slot, text: quickTextMap[slot] }));

  const data = loadData();
  const archive = includeTask ? loadArchive() : [];

  const archiveByDate = {};
  archive.forEach(item => {
    if (!archiveByDate[item.date]) archiveByDate[item.date] = [];
    archiveByDate[item.date].push(item.text);
  });

  const allKeys = new Set([
    ...Object.keys(data),
    ...Object.keys(archiveByDate),
  ]);

  const activeMarkDefs = MARK_DEFS.filter(def => includeMarks[def.key]);

  const header = ["日付", "曜日"];
  if (includeSchedule) header.push("予定");
  if (includeMemo) header.push("メモ");
  if (includeTask) header.push("タスク(未完了)");
  if (includeTask) header.push("タスク(完了済み)");
  if (includeHoliday) header.push("休み");
  activeMarkDefs.forEach(def => header.push(def.label));
  activeQuickSlots.forEach(({ text }) => header.push(text));
  const rows = [header.join(",")];

  let lastYear = "";
  Array.from(allKeys).sort().forEach(key => {
    if (from && key < from) return;
    if (to && key > to) return;

    const dayData = getDayData(data, key);
    const schedule = includeSchedule
      ? sortScheduleEntries(dayData.schedule || []).map(({ item }) => item.time ? `${item.time} ${item.text}` : item.text).join(" / ")
      : "";
    const memo = includeMemo ? (dayData.memo || "") : "";

    const pendingTasks = includeTask ? (dayData.tasks || []).map(t => t.text).join(" / ") : "";
    const doneTasks = includeTask ? (archiveByDate[key] || []).join(" / ") : "";
    const holidayMark = includeHoliday && dayData.holiday ? "○" : "";
    const markCells = activeMarkDefs.map(def => (dayData.marks[def.key] ? "○" : ""));
    const quickCells = activeQuickSlots.map(({ text }) =>
      (dayData.schedule || [])
        .map(raw => normalizeScheduleItem(raw))
        .filter(item => item.text === text)
        .map(item => item.time || "○")
        .join(" / ")
    );

    const hasAnyContent = schedule || memo.trim() || pendingTasks || doneTasks
      || holidayMark || markCells.some(v => v) || quickCells.some(v => v);
    if (!hasAnyContent) return;

    const { year, monthDay, weekday } = formatExportDate(key);
    if (year !== lastYear) {
      rows.push(csvEscape(year));
      lastYear = year;
    }

    const row = [csvEscape(monthDay), csvEscape(weekday)];
    if (includeSchedule) row.push(csvEscape(schedule));
    if (includeMemo) row.push(csvEscape(memo));
    if (includeTask) row.push(csvEscape(pendingTasks));
    if (includeTask) row.push(csvEscape(doneTasks));
    if (includeHoliday) row.push(csvEscape(holidayMark));
    markCells.forEach(v => row.push(csvEscape(v)));
    quickCells.forEach(v => row.push(csvEscape(v)));
    rows.push(row.join(","));
  });
  return rows.join("\n");
}

function currentExportOptions() {
  return {
    schedule: exportCheckSchedule.checked,
    memo: exportCheckMemo.checked,
    task: exportCheckTask.checked,
    holiday: exportCheckHoliday.checked,
    marks: {
      star: exportCheckMarkStar.checked,
      heart: exportCheckMarkHeart.checked,
      circle: exportCheckMarkCircle.checked,
      triangle: exportCheckMarkTriangle.checked,
      cross: exportCheckMarkCross.checked,
    },
    from: exportRangeFrom.value,
    to: exportRangeTo.value,
    quickSlots: Array.from(
      exportQuickChecksEl.querySelectorAll("input[data-quick-slot]")
    )
      .filter(el => el.checked)
      .map(el => el.dataset.quickSlot),
  };
}

function refreshExportText() {
  exportText.value = generateCsv(currentExportOptions());
}

[
  exportCheckSchedule, exportCheckMemo, exportCheckTask,
  exportCheckHoliday,
  exportCheckMarkStar, exportCheckMarkHeart, exportCheckMarkCircle, exportCheckMarkTriangle, exportCheckMarkCross,
  exportRangeFrom, exportRangeTo,
].forEach(el => {
  el.addEventListener("change", refreshExportText);
});

openExportBtn.addEventListener("click", () => {
  closeMenuPanel();
  renderExportQuickChecks();
  refreshExportText();
  exportOverlay.classList.remove("hidden");
  exportPanel.classList.remove("hidden");
  lockBackgroundScroll();
});

function closeExportPanel() {
  exportOverlay.classList.add("hidden");
  exportPanel.classList.add("hidden");
  unlockBackgroundScroll();
}

closeExportPanelBtn.addEventListener("click", closeExportPanel);
exportOverlay.addEventListener("click", closeExportPanel);

copyExportBtn.addEventListener("click", async () => {
  exportText.select();
  try {
    await navigator.clipboard.writeText(exportText.value);
  } catch (e) {
    document.execCommand("copy");
  }
  copyExportBtn.textContent = "コピーしました";
  setTimeout(() => { copyExportBtn.textContent = "コピーする"; }, 1200);
});

bulkDeleteBtn.addEventListener("click", () => {
  const from = bulkDeleteFrom.value;
  const to = bulkDeleteTo.value;
  if (!from || !to) {
    alert("削除する期間の開始日と終了日を両方入力してください");
    return;
  }
  if (from > to) {
    alert("開始日は終了日より前の日付にしてください");
    return;
  }

  const data = loadData();
  const archive = loadArchive();

  const inRange = key => key >= from && key <= to;

  const scheduleMemoKeys = Object.keys(data).filter(key => {
    if (!inRange(key)) return false;
    const d = data[key];
    return (d.schedule && d.schedule.length > 0) || (d.memo && d.memo.trim() !== "");
  });
  const archiveEntries = archive.filter(item => inRange(item.date));

  const totalCount = scheduleMemoKeys.length + archiveEntries.length;

  if (totalCount === 0) {
    alert("指定した期間には削除できる記録がありませんでした");
    return;
  }

  const ok = confirm(`${from}〜${to}の予定・メモ・完了済みタスクの記録をまとめて削除します。元に戻せませんが、よろしいですか?`);
  if (!ok) return;

  scheduleMemoKeys.forEach(key => {
    data[key].schedule = [];
    data[key].memo = "";
  });
  saveData(data);

  saveArchive(archive.filter(item => !inRange(item.date)));

  bulkDeleteFrom.value = "";
  bulkDeleteTo.value = "";
  refreshExportText();
  renderCalendar();
  alert("削除しました");
});

const resetAllBtn = document.getElementById("resetAllBtn");

resetAllBtn.addEventListener("click", () => {
  const ok1 = confirm("休み・マーク・予定・タスク・メモ・メモ帳・家計簿など、このアプリのデータをすべて削除して初期状態に戻します。元に戻せませんが、よろしいですか?");
  if (!ok1) return;
  const ok2 = confirm("本当によろしいですか?この操作は取り消せません。");
  if (!ok2) return;

  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(ARCHIVE_KEY);
  localStorage.removeItem(FREE_MEMO_KEY);
  localStorage.removeItem(MEMO_SHEETS_KEY);
  localStorage.removeItem(HABIT_LIST_KEY);
  localStorage.removeItem(HABIT_LOG_KEY);
  localStorage.removeItem(LIST_KEY);
  localStorage.removeItem(SCHEDULE_QUICK_TEXT_KEY);
  localStorage.removeItem(VIEW_KEY);
  localStorage.removeItem(MONEY_KEY);

  alert("すべてのデータを削除しました");
  location.reload();
});

openHelpBtn.addEventListener("click", () => {
  closeMenuPanel();
  helpOverlay.classList.remove("hidden");
  helpPanel.classList.remove("hidden");
  lockBackgroundScroll();
});

function closeHelpPanel() {
  helpOverlay.classList.add("hidden");
  helpPanel.classList.add("hidden");
  unlockBackgroundScroll();
}

closeHelpPanelBtn.addEventListener("click", closeHelpPanel);
helpOverlay.addEventListener("click", closeHelpPanel);

function init() {
  const today = new Date();
  currentYear = today.getFullYear();
  currentMonth = today.getMonth();
  renderCalendar();
  if (currentView === "list") scrollListToFocus();
}

init();
