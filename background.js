import { expandInput, fetchComments, fetchDanmuEndpoint, fetchView, parseInput, resolveRoom } from "./lib/bilibili.js";
import { openLiveSocket } from "./lib/live-protocol.js";

const LIVE_DELAY_ID = "olobgpcgpgnmjkoojiphoddihnofmefa";
const ports = new Map();
let session = null;
let run = 0;

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "overlay" || !port.sender?.tab) return;
  const key = `${port.sender.tab.id}:${port.sender.frameId}`;
  ports.set(key, port);
  port.onDisconnect.addListener(() => {
    if (ports.get(key) === port) ports.delete(key);
    if (session?.key === key && session.port === port) void stopRuntime("播放页已关闭。");
  });
  port.onMessage.addListener(message => handlePort(key, message));
  if (session?.key === key) {
    session.port = port;
    deliver(port, session);
  }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || message.channel === "live-audio-sync" || sender.id !== chrome.runtime.id) return;
  const task = route(message).then(result => respond(result), error => respond({ ok: false, error: error.message || "出错了。" }));
  void task;
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  if (session?.tabId === tabId) void stopRuntime("播放页已关闭。");
});

async function route(message) {
  if (message.type === "STATUS") return status();
  if (message.type === "START") return start(message);
  if (message.type === "STOP") {
    await stopRuntime("已停止。");
    return status();
  }
  if (message.type === "UPDATE") return update(message);
  if (message.type === "PAGE") return changePage(message);
  return { ok: false, error: "未知指令。" };
}

async function start(message) {
  const token = ++run;
  const tab = await chrome.tabs.get(message.tabId);
  if (!/^https?:/i.test(tab.url || "")) throw new Error("请在普通网页的播放页上使用。");
  await stopRuntime("", false);
  if (token !== run) return { ok: true, cancelled: true };
  publish("正在识别链接…");
  const parsed = parseInput(await expandInput(message.input));
  if (!parsed) throw new Error("请粘贴 BV 号、稿件链接，或直播间链接 / 房间号。");
  const settings = readSettings(message);
  const delay = await queryDelay();
  const frame = await pickFrame(message.tabId);
  if (!frame) throw new Error("这个页面里没有找到足够大的 video。");
  const config = {
    mode: parsed.kind,
    offset: settings.offset,
    trim: settings.trim,
    opacity: settings.opacity,
    area: settings.area,
    delay,
    comments: [],
    pages: [],
    page: 0,
    title: "",
    input: message.input,
  };
  if (parsed.kind === "vod") {
    const view = await fetchView(parsed);
    config.title = view.title;
    config.pages = view.pages;
    config.aid = view.aid;
    const page = view.pages[Math.min(settings.page, view.pages.length - 1)] || view.pages[0];
    config.page = view.pages.indexOf(page);
    config.comments = await fetchComments(page.cid, view.aid, page.duration, progress => {
      publish(`正在获取弹幕 ${progress.index}/${progress.count}`);
    });
  } else {
    const room = await resolveRoom(parsed.roomId);
    config.title = room.title;
    config.roomId = room.roomId;
    config.liveStatus = room.liveStatus;
  }
  if (token !== run) return { ok: true, cancelled: true };
  session = {
    token,
    tabId: message.tabId,
    frameId: frame.frameId,
    key: `${message.tabId}:${frame.frameId}`,
    config,
    settings,
    port: null,
    socket: null,
    poll: null,
    delayKey: delaySignature(delay),
    statusText: parsed.kind === "live" && config.liveStatus !== 1 ? "直播间当前未开播，仍会接收弹幕。" : "正在挂上弹幕层…",
    liveCount: 0,
  };
  try {
    await chrome.scripting.executeScript({
      target: { tabId: message.tabId, frameIds: [frame.frameId] },
      files: ["danmaku-engine.js", "content.js"],
    });
    if (token !== run || session?.token !== token) return { ok: true, cancelled: true };
    session.port = await waitPort(session.key);
    deliver(session.port, session);
    if (parsed.kind === "live") session.socket = startSocket(session);
    session.poll = setInterval(() => void pollDelay(), 500);
    session.statusText = config.mode === "vod"
      ? `已加载 ${config.comments.length} 条`
      : (config.liveStatus === 1 ? "直播弹幕已开始" : session.statusText);
    await remember(tab.url);
    await paintBadge();
    publish(session.statusText);
    return status();
  } catch (error) {
    if (session?.token === token) await stopRuntime(error.message, false);
    throw error;
  }
}

function startSocket(current) {
  let batch = [];
  let timer = null;
  const flush = () => {
    timer = null;
    if (!batch.length || session !== current) return;
    const comments = batch;
    batch = [];
    current.liveCount += comments.length;
    current.port?.postMessage({ type: "LIVE", comments });
  };
  return openLiveSocket({
    getEndpoint: () => fetchDanmuEndpoint(current.config.roomId),
    onComments: comments => {
      if (session !== current) return;
      const receivedAt = Date.now();
      batch.push(...comments.map(comment => ({ ...comment, receivedAt })));
      if (!timer) timer = setTimeout(flush, 80);
    },
    onStatus: text => {
      if (session !== current) return;
      current.statusText = text;
      publish(text);
    },
  });
}

async function changePage(message) {
  if (!session || session.config.mode !== "vod") throw new Error("当前不是点播弹幕。");
  const page = session.config.pages[message.page];
  if (!page) throw new Error("没有这个分 P。");
  publish(`正在获取 ${page.part} 的弹幕…`);
  session.config.page = message.page;
  session.config.comments = await fetchComments(page.cid, session.config.aid, page.duration, progress => {
    publish(`正在获取弹幕 ${progress.index}/${progress.count}`);
  });
  session.statusText = `已加载 ${session.config.comments.length} 条`;
  if (session.port) deliver(session.port, session);
  const tab = await chrome.tabs.get(session.tabId);
  await remember(tab.url);
  publish(session.statusText);
  return status();
}

async function update(message) {
  if (!session) return status();
  session.settings = { ...session.settings, ...readSettings({ ...session.settings, ...message }) };
  session.config.offset = session.settings.offset;
  session.config.trim = session.settings.trim;
  session.config.opacity = session.settings.opacity;
  session.config.area = session.settings.area;
  session.port?.postMessage({
    type: "OPTIONS",
    offset: session.settings.offset,
    trim: session.settings.trim,
    opacity: session.settings.opacity,
    area: session.settings.area,
  });
  const tab = await chrome.tabs.get(session.tabId);
  await remember(tab.url);
  return status();
}

function handlePort(key, message) {
  if (!session || session.key !== key) return;
  if (message.type === "UI") {
    session.settings.offset = clamp(message.offset, -600, 600, session.settings.offset);
    session.settings.trim = clamp(message.trim, -30, 30, session.settings.trim);
    session.settings.opacity = clamp(message.opacity, 0.2, 1, session.settings.opacity);
    session.settings.area = message.area === 0.5 || message.area === 0.25 ? message.area : 1;
    session.config.offset = session.settings.offset;
    session.config.trim = session.settings.trim;
    session.config.opacity = session.settings.opacity;
    session.config.area = session.settings.area;
    chrome.tabs.get(session.tabId).then(tab => remember(tab.url)).catch(() => {});
  }
  if (message.type === "ERROR") {
    session.statusText = message.error;
    publish(message.error);
  }
}

async function pollDelay() {
  if (!session?.port) return;
  const delay = await queryDelay();
  const signature = delaySignature(delay);
  const stopped = session.config.delay.active && !delay.active;
  if (signature === session.delayKey && !stopped) return;
  session.delayKey = signature;
  session.config.delay = delay;
  session.port.postMessage({
    type: "DELAY",
    active: delay.active,
    delaySec: delay.delay,
    linked: delay.linked,
    stopped,
  });
  await paintBadge();
}

async function stopRuntime(text, bump = true) {
  if (bump) run += 1;
  const current = session;
  session = null;
  clearInterval(current?.poll);
  current?.socket?.close();
  current?.port?.postMessage({ type: "STOP" });
  if (text) publish(text);
  await paintBadge();
}

function deliver(port, current) {
  port.postMessage({
    type: "CONFIG",
    mode: current.config.mode,
    title: current.config.title,
    comments: current.config.comments,
    offset: current.config.offset,
    trim: current.config.trim,
    opacity: current.config.opacity,
    area: current.config.area,
    delay: current.config.delay,
  });
}

async function pickFrame(tabId) {
  let results = [];
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        let best = 0;
        const visit = root => {
          if (!root?.querySelectorAll) return;
          for (const video of root.querySelectorAll("video")) {
            const rect = video.getBoundingClientRect();
            if (rect.width < 80 || rect.height < 45) continue;
            const style = getComputedStyle(video);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
            best = Math.max(best, rect.width * rect.height);
          }
          for (const element of root.querySelectorAll("*")) {
            if (element.shadowRoot) visit(element.shadowRoot);
          }
        };
        visit(document);
        return best;
      },
    });
  } catch {
    throw new Error("无法读取这个页面。请换到普通网页的播放页后再试。");
  }
  let winner = null;
  for (const result of results) {
    if (result.result > (winner?.area || 0)) winner = { frameId: result.frameId, area: result.result };
  }
  return winner;
}

function waitPort(key) {
  const existing = ports.get(key);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const port = ports.get(key);
      if (port) {
        clearInterval(timer);
        resolve(port);
      } else if (Date.now() - started > 2000) {
        clearInterval(timer);
        reject(new Error("播放页没有接上弹幕层。请刷新后再试。"));
      }
    }, 50);
  });
}

function queryDelay() {
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish({ linked: false, active: false, delay: 0, phase: "missing" }), 800);
    chrome.runtime.sendMessage(LIVE_DELAY_ID, { channel: "live-audio-sync", type: "DELAY_STATE" }, response => {
      const error = chrome.runtime.lastError?.message;
      if (error || !response?.ok) finish({ linked: false, active: false, delay: 0, phase: "missing" });
      else finish({
        linked: true,
        active: !!response.active,
        delay: Math.round(Number(response.delay) * 10) / 10 || 0,
        phase: response.phase || "",
        mode: response.mode || "",
      });
    });
  });
}

async function status() {
  const delay = session?.config.delay || await queryDelay();
  return {
    ok: true,
    running: !!session,
    mode: session?.config.mode || null,
    title: session?.config.title || "",
    count: session?.config.mode === "live" ? session.liveCount : (session?.config.comments.length || 0),
    page: session?.config.page || 0,
    pages: session?.config.pages || [],
    input: session?.config.input || "",
    offset: session?.settings.offset ?? 0,
    trim: session?.settings.trim ?? 0,
    opacity: session?.settings.opacity ?? 1,
    area: session?.settings.area ?? 1,
    delay,
    status: session?.statusText || "",
    tabId: session?.tabId || null,
  };
}

async function remember(url) {
  if (!session) return;
  let host = "";
  try { host = new URL(url).host; } catch { return; }
  if (!host) return;
  const stored = await chrome.storage.local.get("hosts");
  const hosts = stored.hosts || {};
  hosts[host] = {
    input: session.config.input,
    page: session.config.page || 0,
    offset: session.settings.offset,
    trim: session.settings.trim,
    opacity: session.settings.opacity,
    area: session.settings.area,
  };
  await chrome.storage.local.set({ hosts });
}

function readSettings(message) {
  return {
    page: Math.max(0, Math.floor(Number(message.page) || 0)),
    offset: clamp(message.offset, -600, 600, 0),
    trim: clamp(message.trim, -30, 30, 0),
    opacity: clamp(message.opacity, 0.2, 1, 1),
    area: message.area === 0.5 || message.area === 0.25 ? message.area : 1,
  };
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function delaySignature(delay) {
  return `${delay.linked}:${delay.active}:${delay.delay}`;
}

function publish(text) {
  chrome.runtime.sendMessage({ type: "PUSH", text }).catch(() => {});
}

async function paintBadge() {
  const text = !session ? "" : session.config.mode === "live" && session.config.delay.active
    ? String(Math.round(session.config.delay.delay))
    : "播";
  await chrome.action.setBadgeBackgroundColor({ color: "#2769d3" });
  await chrome.action.setBadgeText({ text });
}
