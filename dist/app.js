// 访谈工作台：可操作本地原型 + 只读回放
// 所有订单与会次历史均为虚构；回放只读，不落盘、不改动原型订单。
//
// 关键约束：
//  * 原型动作按本地 reducer 解释，记录到独立会次（动作 + 另记的主持/本人说明）。
//  * 回放加载的是紧凑索引（动作日志 + 每 10 步检查点），不再下载整场重复界面数据。
//  * 回放由“最近检查点 + 逐个动作”还原；日志记录画面、取得字节、实际应用动作数。
//  * 回放中的写入按钮必须二次确认，且确认后仍被只读拦截，不改变订单与会次。

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ reducer
// 与 tools/build-data.py 保持一致：动作 -> 状态（纯函数）。
const INIT = () => ({ model: "", pref: "上午", view: "目录" });

function applyAction(state, action) {
  const [kind, arg] = action;
  const s = { ...state };
  switch (kind) {
    case "enter": s.view = "目录"; break;
    case "error": s.view = "配件"; break;
    case "back": s.view = "目录"; break;
    case "model": s.model = arg; s.pref = "上午"; s.view = "目录"; break;
    case "order": s.pref = arg; s.view = "订单"; break;
    case "done": s.view = "完成"; break;
    case "exit": break; // 记录采集结束标记，不再改变画面
    default: throw new Error("unknown action: " + kind);
  }
  return s;
}

function stateLabel(st) {
  const { model, pref, view } = st;
  if (view === "完成") return `完成 · ${model} · ${pref}`;
  if (view === "订单") return `订单 · ${model} · ${pref}`;
  if (view === "配件") return `配件 · 保护套 · ${pref}`;
  if (model === "M17") return `目录 · ${model} · ${pref}`;
  if (model) return `浏览 · ${model} · ${pref}`;
  return "目录 · 上午";
}

const triplet = (st) => [st.model, st.pref, st.view];
const fromTriplet = ([model, pref, view]) => ({ model, pref, view });

function describeAction([kind, arg]) {
  switch (kind) {
    case "enter": return "进入产品目录";
    case "error": return "误入配件页";
    case "back": return "返回目录";
    case "model": return `选择 ${arg}`;
    case "order": return `订单改为${arg}`;
    case "done": return "确认完成";
    case "exit": return "退出采集";
    default: return kind;
  }
}

// ------------------------------------------------------------------ 画面
function sceneLines(st, prototype) {
  if (st.view === "配件") {
    return ["配件商品", "保护套 · 此处没有 M17", prototype ? "（误入的页面）" : "（误入配件页）"];
  }
  if (st.view === "订单") {
    return ["虚构订单", `${st.model} · 送达偏好：${st.pref}`];
  }
  if (st.view === "完成") {
    return ["订单已完成", `${st.model} · 送达偏好：${st.pref}`];
  }
  if (st.model === "M17") {
    return ["产品目录 · 已选择 M17", `当前偏好：${st.pref}`];
  }
  if (st.model) {
    return ["产品目录", `正在浏览 ${st.model} · 偏好：${st.pref}`];
  }
  return ["产品目录", "M17 可选"];
}

function paintScene(panel, st, prototype) {
  const title = document.createElement("h3");
  title.textContent = stateLabel(st);
  const lines = sceneLines(st, prototype).map((text, i) => {
    const p = document.createElement("p");
    p.className = "line" + (i === 0 ? "" : " mut");
    p.textContent = text;
    return p;
  });
  panel.replaceChildren(title, ...lines);
}

// ------------------------------------------------------------------ 会话存储
const store = {
  seeded: [], // sessions.json
  cache: new Map(), // id -> {data, bytes}
  runtime: new Map(), // id -> data (本地新会次，字节 0)
  fetchedBytes: 0,
  fetches: [],
};

async function loadSeededList() {
  const data = await fetchJson("/sessions.json", "sessions");
  store.seeded = data.json || [];
  store.fetchedBytes += data.bytes;
  store.fetches.push({ url: "/sessions.json", bytes: data.bytes, source: data.source });
}

// 真实传输字节：优先 PerformanceResourceTiming 的 transferSize（压缩后），
// 回退到 encodedBodySize，最后回退到解码后的字节数。
function transferBytes(url) {
  try {
    const entries = performance.getEntriesByName(url, "resource");
    if (entries.length) {
      const e = entries[entries.length - 1];
      if (e.transferSize > 0) return { bytes: e.transferSize, source: "transferSize" };
      if (e.encodedBodySize > 0) return { bytes: e.encodedBodySize, source: "encodedBodySize" };
    }
  } catch (_) {
    /* ignore */
  }
  return null;
}

async function fetchJson(url, tag) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const decoded = buf.byteLength;
  // 让 resource timing 落定
  await new Promise((r) => setTimeout(r, 0));
  const t = transferBytes(new URL(url, location.href).href);
  const bytes = t ? t.bytes : decoded;
  return { json: JSON.parse(new TextDecoder().decode(buf)), bytes, decoded, source: t ? t.source : "arrayBuffer", tag };
}

async function sessionData(id) {
  if (store.runtime.has(id)) return { data: store.runtime.get(id), bytes: 0, source: "local" };
  if (store.cache.has(id)) return { data: store.cache.get(id), bytes: 0, source: "cache" };
  const meta = store.seeded.find((s) => s.id === id);
  if (!meta) throw new Error("unknown session: " + id);
  const got = await fetchJson("/" + meta.data, "session:" + id);
  store.cache.set(id, got.json);
  store.fetchedBytes += got.bytes;
  store.fetches.push({ url: meta.data, bytes: got.bytes, source: got.source });
  return { data: got.json, bytes: got.bytes, source: got.source };
}

// 最近检查点还原：返回 {state, applied}
function restoreAt(data, n) {
  const total = data.total;
  const target = Math.max(0, Math.min(n, total));
  const every = data.checkpointEvery || 10;
  let cp = Math.floor(target / every) * every;
  let base = data.checkpoints && data.checkpoints[String(cp)];
  while (!base && cp > 0) {
    cp -= every;
    base = data.checkpoints && data.checkpoints[String(cp)];
  }
  let state = fromTriplet(base || data.initial);
  let applied = 0;
  for (let i = cp + 1; i <= target; i++) {
    state = applyAction(state, data.actions[i - 1]);
    applied++;
  }
  return { state, applied, checkpoint: cp, target };
}

// ------------------------------------------------------------------ 原型
const proto = {
  state: INIT(),
  actions: [],
  notes: [],
  recording: true,
  savedId: null,
  round: 0,
};

function protoRender() {
  paintScene($("proto-view"), proto.state, true);
  $("sess-state").textContent = proto.recording ? "采集中" : "已退出采集";
  $("sess-state").className = "pill" + (proto.recording ? "" : " off");
  $("proto-order").textContent =
    proto.state.model
      ? `原订单（虚构）：${proto.state.model} · ${proto.state.pref}`
      : "原订单（虚构）：未选择型号";
  $("proto-count").textContent =
    `已记录 ${proto.actions.length} 个动作` +
    (proto.recording ? "（退出后停止新增）" : "（采集已停止）");
  const list = $("proto-journal");
  list.replaceChildren();
  proto.actions.forEach((a, i) => {
    const li = document.createElement("li");
    li.textContent = `#${i + 1} ${describeAction(a)} → ${labelFor(proto.actions, i)}`;
    li.dataset.kind = a[0];
    list.append(li);
  });
  const notes = $("proto-notes");
  notes.replaceChildren();
  proto.notes.forEach((nt) => {
    const li = document.createElement("li");
    li.textContent = `[动作 ${nt.atAction}] ${nt.role} · ${nt.text}`;
    notes.append(li);
  });
  $("proto-sess-info").textContent = proto.savedId
    ? `已保存为本轮会次：${proto.savedId}（${proto.actions.length} 动作），可在回放页选择。`
    : "尚未保存。退出采集时自动保存。";
  const lock = !proto.recording;
  ["act-entry", "act-accessory", "act-back", "act-m17", "act-morning", "act-evening", "act-done", "act-exit", "note-add"]
    .forEach((id) => ($(id).disabled = lock));
  syncSessionSelect();
}

function labelFor(actions, index) {
  let st = INIT();
  for (let i = 0; i <= index; i++) st = applyAction(st, actions[i]);
  return stateLabel(st);
}

function protoAct(action) {
  if (!proto.recording) return;
  proto.actions.push(action);
  proto.state = applyAction(proto.state, action);
  protoRender();
}

function saveRound() {
  if (!proto.actions.length) return null;
  const id = proto.savedId || `round-${++proto.round}`;
  const st0 = INIT();
  const checkpoints = { "0": triplet(st0) };
  let st = st0;
  proto.actions.forEach((a, i) => {
    st = applyAction(st, a);
    if ((i + 1) % 10 === 0) checkpoints[String(i + 1)] = triplet(st);
  });
  const data = {
    version: 1,
    id,
    title: `本轮新会次（${proto.actions.length} 动作）`,
    total: proto.actions.length,
    checkpointEvery: 10,
    initial: triplet(st0),
    actions: proto.actions.map((a) => [a[0], a[1]]),
    checkpoints,
    notes: proto.notes.map((n) => ({ ...n })),
    ended: !proto.recording,
    integrity: null,
  };
  store.runtime.set(id, data);
  proto.savedId = id;
  syncSessionSelect();
  return id;
}

// ------------------------------------------------------------------ 回放
const replay = {
  id: null,
  data: null,
  index: 0,
  totalBytes: 0,
  confirm: null, // 待确认的写动作
  log: [],
};

function syncSessionSelect() {
  const sel = $("rp-session");
  const prev = sel.value;
  sel.replaceChildren();
  const options = [
    ...store.seeded.map((s) => ({ id: s.id, title: s.title })),
    ...[...store.runtime.keys()].map((id) => {
      const d = store.runtime.get(id);
      return { id, title: d.title };
    }),
  ];
  options.forEach(({ id, title }) => {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = title;
    sel.append(opt);
  });
  if (prev && options.some((o) => o.id === prev)) sel.value = prev;
  else if (options.length) sel.value = options[0].id;
}

function replayLogRow(entry) {
  const li = document.createElement("li");
  li.textContent = entry.text;
  $("rp-log").append(li);
  const tr = document.createElement("tr");
  [entry.scene, entry.bytes, entry.cumulative, entry.applied].forEach((v, i) => {
    const td = document.createElement("td");
    td.className = i ? "kv" : "";
    td.textContent = v;
    tr.append(td);
  });
  $("rp-budget").append(tr);
}

function renderReplayMeta(entry) {
  $("rp-meta").textContent =
    `${replay.id} · 动作 ${entry.n}/${replay.data.total} · 检查点 ${entry.checkpoint} · ` +
    `本次应用 ${entry.applied} 个动作 · 本次取得 ${entry.bytes} 字节 · ` +
    `累计取得 ${replay.totalBytes} 字节`;
}

function renderReplayNotes(n) {
  const list = $("rp-notes");
  list.replaceChildren();
  (replay.data.notes || []).forEach((nt) => {
    const li = document.createElement("li");
    li.textContent = `[动作 ${nt.atAction}] ${nt.role} · ${nt.text}`;
    if (nt.atAction > n) li.style.opacity = ".5";
    list.append(li);
  });
}

async function replayJump(n, { record = true } = {}) {
  const id = $("rp-session").value;
  if (!id) return;
  const got = await sessionData(id);
  replay.id = id;
  replay.data = got.data;
  const info = restoreAt(got.data, n);
  replay.index = info.target;
  paintScene($("rp-view"), info.state, false);
  $("rp-step").value = info.target;
  // 每次跳转单独计量“这一次取得的新资料字节”。索引/会次数据已缓存时
  // 不再重复计数，符合“实际取得”的口径；本地新会次为 0 字节。
  const newBytes = got.bytes;
  const entry = {
    n: info.target,
    scene: stateLabel(info.state),
    checkpoint: info.checkpoint,
    applied: info.applied,
    bytes: newBytes,
    cumulative: (replay.totalBytes += newBytes),
    byteSource: got.source,
  };
  const last = replay.data.actions[info.target - 1];
  const text =
    `#${info.target} ${last ? describeAction(last) : "（开场）"} → ${entry.scene}` +
    `（检查点 ${info.checkpoint} 起应用 ${info.applied} 个动作，取得 ${got.bytes} B，累计 ${entry.cumulative} B）`;
  replay.log.push({ ...entry, text });
  if (record) replayLogRow({ ...entry, text });
  renderReplayMeta(entry);
  renderReplayNotes(info.target);
  clearConfirm();
}

function clearConfirm() {
  replay.confirm = null;
  $("rp-confirm").hidden = true;
}

function requestReplayWrite(kind, arg) {
  replay.confirm = [kind, arg];
  $("rp-confirm-text").textContent =
    `只读回放：确认尝试“${describeAction(replay.confirm)}”？该动作不会写入，原订单与会次历史保持不变。`;
  $("rp-confirm").hidden = false;
}

function settleReplayWrite(apply) {
  const action = replay.confirm;
  clearConfirm();
  if (!action) return;
  const text = apply
    ? `只读拦截：${describeAction(action)} 未施加（订单与会次未改变）`
    : `取消：${describeAction(action)} 未施加`;
  const li = document.createElement("li");
  li.textContent = text;
  li.dataset.blocked = apply ? "yes" : "no";
  $("rp-log").append(li);
  // 明确复核：画面与原型订单均保持原样
  $("rp-meta").textContent =
    `${replay.id} · 动作 ${replay.index}/${replay.data.total} · 只读回放：订单保持 ` +
    `${stateLabel(replay.data ? restoreAt(replay.data, replay.index).state : INIT())}，未发生写入`;
}

function setMode(mode) {
  const protoMode = mode === "prototype";
  $("tab-prototype").setAttribute("aria-selected", String(protoMode));
  $("tab-replay").setAttribute("aria-selected", String(!protoMode));
  $("panel-prototype").hidden = !protoMode;
  $("panel-replay").hidden = protoMode;
  if (!protoMode) syncSessionSelect();
}

// ------------------------------------------------------------------ 绑定
function wire() {
  const map = {
    "act-entry": ["enter"],
    "act-accessory": ["error"],
    "act-back": ["back"],
    "act-m17": ["model", "M17"],
    "act-morning": ["order", "上午"],
    "act-evening": ["order", "晚间"],
    "act-done": ["done"],
  };
  Object.entries(map).forEach(([id, action]) => {
    $(id).addEventListener("click", () => protoAct(action));
  });
  $("act-exit").addEventListener("click", () => {
    if (!proto.recording) return;
    proto.actions.push(["exit"]);
    proto.state = applyAction(proto.state, ["exit"]);
    proto.recording = false;
    const id = saveRound();
    protoRender();
    if (id) syncSessionSelect();
  });
  $("note-add").addEventListener("click", () => {
    if (!proto.recording) return;
    const hint = $("note-hint").value.trim();
    const explanation = $("note-explanation").value.trim();
    if (!hint && !explanation) return;
    if (hint) proto.notes.push({ atAction: proto.actions.length, role: "主持", text: hint });
    if (explanation) proto.notes.push({ atAction: proto.actions.length, role: "本人", text: explanation });
    $("note-hint").value = "";
    $("note-explanation").value = "";
    protoRender();
  });
  $("proto-summary").addEventListener("click", () => {
    const id = saveRound();
    protoRender();
    if (id) syncSessionSelect();
  });

  $("tab-prototype").addEventListener("click", () => setMode("prototype"));
  $("tab-replay").addEventListener("click", () => setMode("replay"));
  $("rp-jump").addEventListener("click", () => {
    const n = Number($("rp-step").value);
    if (Number.isFinite(n)) replayJump(Math.trunc(n));
  });
  $("rp-prev").addEventListener("click", () => replayJump(Math.max(0, replay.index - 1)));
  $("rp-next").addEventListener("click", () => {
    const n = Math.min(replay.data ? replay.data.total : 0, replay.index + 1);
    replayJump(n);
  });
  $("rp-random").addEventListener("click", () => {
    const total = replay.data ? replay.data.total : 0;
    if (!total) return;
    const floor = Math.ceil(total * 0.7);
    const n = floor + Math.floor(Math.random() * (total - floor + 1));
    replayJump(n);
  });
  $("rp-session").addEventListener("change", () => {
    replay.totalBytes = 0;
    replay.log = [];
    $("rp-log").replaceChildren();
    $("rp-budget").replaceChildren();
    replayJump(0);
  });
  $("rp-act-morning").addEventListener("click", () => requestReplayWrite("order", "上午"));
  $("rp-act-evening").addEventListener("click", () => requestReplayWrite("order", "晚间"));
  $("rp-act-done").addEventListener("click", () => requestReplayWrite("done"));
  $("rp-act-back").addEventListener("click", () => {
    const li = document.createElement("li");
    li.textContent = "返回原型复核：仅切换视图，不施加任何动作";
    $("rp-log").append(li);
    setMode("prototype");
    protoRender();
  });
  $("rp-confirm-yes").addEventListener("click", () => settleReplayWrite(true));
  $("rp-confirm-no").addEventListener("click", () => settleReplayWrite(false));
}

// ------------------------------------------------------------------ 启动
async function boot() {
  wire();
  protoRender();
  await loadSeededList();
  syncSessionSelect();
  const params = new URLSearchParams(location.search);
  const wantSession = params.get("session");
  const wantStep = params.get("step");
  if (wantSession) {
    $("rp-session").value = wantSession;
  }
  if (params.get("mode") === "replay" || wantStep !== null) setMode("replay");
  if (wantStep !== null) {
    await replayJump(Number(wantStep));
  }
  // 供实测脚本读取的只读快照
  window.workbench = {
    modes: { setMode },
    prototype: {
      state: () => ({ ...proto.state }),
      actions: () => proto.actions.map((a) => [...a]),
      notes: () => proto.notes.map((n) => ({ ...n })),
      recording: () => proto.recording,
      savedId: () => proto.savedId,
      summary: saveRound,
    },
    replay: {
      jump: (n) => replayJump(n),
      position: () => replay.index,
      state: () => (replay.data ? restoreAt(replay.data, replay.index).state : INIT()),
      totalBytes: () => replay.totalBytes,
      log: () => replay.log.map((e) => ({ ...e })),
      sessionId: () => replay.id,
      fetches: () => store.fetches.map((f) => ({ ...f })),
    },
    bytes: () => store.fetchedBytes,
  };
}

boot();
