const $ = id => document.getElementById(id);
let tabId = null;
let currentHost = "";

chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "PUSH") $("status").textContent = message.text || "";
});

$("start").addEventListener("click", () => void start());
$("stop").addEventListener("click", () => void send("STOP"));
$("part").addEventListener("change", () => void send("PAGE", { page: Number($("part").value) }));
for (const id of ["offset", "trim", "area"]) {
  $(id).addEventListener("change", () => void send("UPDATE", fields()));
}
$("opacity").addEventListener("input", () => {
  $("opacity-label").textContent = `${$("opacity").value}%`;
  void send("UPDATE", fields());
});

init();
setInterval(() => void refreshDelay(), 500);

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id ?? null;
  $("page").textContent = tab?.title || "没有活动标签页";
  try { currentHost = new URL(tab?.url || "").host; } catch { currentHost = ""; }
  if (currentHost) {
    const stored = await chrome.storage.local.get("hosts");
    const saved = stored.hosts?.[currentHost];
    if (saved) {
      $("input").value = saved.input || "";
      $("offset").value = saved.offset ?? 0;
      $("trim").value = saved.trim ?? 0;
      setOpacityField(saved.opacity ?? 1);
      $("area").value = String(saved.area ?? 1);
      $("part").dataset.page = String(saved.page ?? 0);
    }
  }
  await refreshDelay();
}

async function start() {
  $("start").disabled = true;
  $("status").textContent = "正在准备…";
  const result = await send("START", { input: $("input").value, ...fields() });
  $("start").disabled = false;
  if (result?.cancelled) return;
  if (!result?.ok) {
    $("status").textContent = result?.error || "没有开始。";
    return;
  }
  show(result);
}

async function send(type, extra = {}) {
  if (tabId == null) return { ok: false, error: "没有活动标签页。" };
  const result = await chrome.runtime.sendMessage({ type, tabId, ...extra });
  if (type !== "START") show(result);
  return result;
}

function show(result) {
  if (!result || result.cancelled) return;
  if (!result.ok) {
    $("status").textContent = result.error || "";
    return;
  }
  fillParts(result.pages || [], result.page || 0);
  if (result.running) {
    $("offset").value = result.offset;
    $("trim").value = result.trim;
    setOpacityField(result.opacity);
    $("area").value = String(result.area);
    if (result.input) $("input").value = result.input;
  }
  const count = result.mode === "live" ? `已收 ${result.count} 条` : result.running ? `${result.count} 条` : "";
  $("status").textContent = [result.title, count, result.status].filter(Boolean).join(" · ");
  renderDelay(result.delay);
}

function fillParts(pages, selected) {
  const select = $("part");
  select.replaceChildren();
  if (!pages.length) {
    select.disabled = true;
    const option = document.createElement("option");
    option.textContent = "点播分 P 会显示在这里";
    select.append(option);
    return;
  }
  pages.forEach((page, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = page.part || `P${index + 1}`;
    select.append(option);
  });
  select.value = String(selected);
  select.disabled = false;
}

async function refreshDelay() {
  const result = await chrome.runtime.sendMessage({ type: "STATUS" });
  if (!result?.ok) return;
  renderDelay(result.delay);
  if (result.running && result.tabId === tabId) {
    const count = result.mode === "live" ? `已收 ${result.count} 条` : `${result.count} 条`;
    $("status").textContent = [result.title, count, result.status].filter(Boolean).join(" · ");
  }
}

function renderDelay(delay) {
  if (!delay?.linked) {
    $("delay").textContent = "延迟插件未连接。给 Live Audio Sync 加只读口并重新加载后，直播弹幕才会跟着它的秒数。";
    return;
  }
  $("delay").textContent = delay.active
    ? `正在跟随 ${Number(delay.delay).toFixed(1)} 秒`
    : "延迟插件未在运行";
}

function setOpacityField(value) {
  const number = Number(value);
  const unit = Number.isFinite(number) ? (number > 1 ? number / 100 : number) : 1;
  const percent = Math.round(Math.min(1, Math.max(0.2, unit)) * 100);
  $("opacity").value = String(percent);
  $("opacity-label").textContent = `${percent}%`;
}

function fields() {
  return {
    page: Number($("part").value || $("part").dataset.page || 0),
    offset: Number($("offset").value),
    trim: Number($("trim").value),
    opacity: Number($("opacity").value) / 100,
    area: Number($("area").value),
  };
}
