(() => {
  if (globalThis.__bdoInstalled) return;
  globalThis.__bdoInstalled = true;

  const AREA_LABEL = new Map([[1, "全高"], [0.5, "半高"], [0.25, "1/4"]]);
  let port = null;
  let engine = null;
  let video = null;
  let layerHost = null;
  let dockHost = null;
  let followId = 0;
  let mode = "vod";
  let offset = 0;
  let trim = 0;
  let opacity = 1;
  let area = 1;
  let enabled = true;

  connect();
  document.addEventListener("fullscreenchange", () => {
    promoteVideoFullscreen();
    mount();
  }, true);

  function connect() {
    if (!chrome.runtime?.id) return;
    port = chrome.runtime.connect({ name: "overlay" });
    port.onMessage.addListener(onPort);
    port.onDisconnect.addListener(() => {
      port = null;
      if (chrome.runtime?.id) setTimeout(connect, 400);
    });
  }

  function onPort(message) {
    if (message.type === "CONFIG") setup(message);
    if (message.type === "LIVE" && engine) engine.pushLive(message.comments || []);
    if (message.type === "DELAY" && engine) {
      engine.setLinkedDelay(message);
      renderDock({ active: message.active, delay: message.delaySec, linked: message.linked });
    }
    if (message.type === "OPTIONS") applyOptions(message);
    if (message.type === "STOP") teardown();
  }

  function setup(config) {
    teardown();
    mode = config.mode === "live" ? "live" : "vod";
    offset = Number(config.offset) || 0;
    trim = Number(config.trim) || 0;
    opacity = Number(config.opacity) || 1;
    area = config.area === 0.5 || config.area === 0.25 ? config.area : 1;
    enabled = true;
    video = findVideo();
    if (!video) {
      port?.postMessage({ type: "ERROR", error: "这个画面里没有找到 video。" });
      watchForVideo(config);
      return;
    }
    build(config);
  }

  function watchForVideo(config) {
    const observer = new MutationObserver(() => {
      if (!findVideo()) return;
      observer.disconnect();
      setup(config);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15000);
  }

  function build(config) {
    layerHost = host("none");
    dockHost = host("auto");
    const layerShadow = layerHost.attachShadow({ mode: "open" });
    const dockShadow = dockHost.attachShadow({ mode: "open" });
    layerShadow.append(stylesheet(), el("div", "bdo-layer"));
    dockShadow.append(stylesheet(), dock());
    const layer = layerShadow.querySelector(".bdo-layer");
    engine = globalThis.BiliDanmaku.createEngine(layer);
    engine.setOpacity(opacity);
    engine.setArea(area);
    engine.attachVideo(video);
    if (mode === "vod") {
      engine.setComments(config.comments || []);
      engine.setOffset(offset);
    } else {
      engine.setTrim(trim);
      engine.setLinkedDelay({
        active: !!config.delay?.active,
        delaySec: Number(config.delay?.delay) || 0,
        stopped: false,
      });
    }
    mount();
    followId = requestAnimationFrame(follow);
    renderDock(config.delay || {});
    dockShadow.querySelector(".bdo-dock").addEventListener("click", onDockClick);
    dockShadow.querySelector("input").addEventListener("input", onOpacity);
  }

  function host(pointer) {
    const node = document.createElement("div");
    node.dataset.bdoHost = pointer;
    node.style.setProperty("position", "fixed", "important");
    node.style.setProperty("margin", "0", "important");
    node.style.setProperty("padding", "0", "important");
    node.style.setProperty("border", "none", "important");
    node.style.setProperty("background", "transparent", "important");
    node.style.setProperty("z-index", "2147483646", "important");
    node.style.setProperty("pointer-events", pointer, "important");
    return node;
  }

  function stylesheet() {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = chrome.runtime.getURL("content.css");
    return link;
  }

  function el(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function dock() {
    const bar = el("div", "bdo-dock");
    bar.innerHTML = `<div class="bdo-row"><button type="button" data-act="toggle" aria-pressed="true">弹幕</button><button type="button" data-act="minus">−</button><span class="bdo-value">0.0</span><button type="button" data-act="plus">+</button><button type="button" data-act="area">全高</button><span class="bdo-delay"></span></div><label class="bdo-opacity">透明度<input type="range" min="20" max="100" step="5" value="100" aria-label="透明度"><span class="bdo-percent">100%</span></label>`;
    return bar;
  }

  function onDockClick(event) {
    const act = event.target?.dataset?.act;
    if (!act || !engine) return;
    event.preventDefault();
    event.stopPropagation();
    if (act === "toggle") {
      enabled = !enabled;
      engine.setEnabled(enabled);
    } else if (act === "area") {
      area = area === 1 ? 0.5 : area === 0.5 ? 0.25 : 1;
      engine.setArea(area);
    } else if (act === "minus" || act === "plus") {
      const delta = act === "plus" ? 0.5 : -0.5;
      if (mode === "live") {
        trim = Math.round(Math.min(30, Math.max(-30, trim + delta)) * 10) / 10;
        engine.setTrim(trim);
      } else {
        offset = Math.round(Math.min(600, Math.max(-600, offset + delta)) * 10) / 10;
        engine.setOffset(offset);
      }
    }
    renderDock();
    postUi();
  }

  function onOpacity(event) {
    opacity = Number(event.target.value) / 100;
    engine?.setOpacity(opacity);
    const percent = dockHost?.shadowRoot?.querySelector(".bdo-percent");
    if (percent) percent.textContent = `${Math.round(opacity * 100)}%`;
    postUi();
  }

  function renderDock(delay = null) {
    const root = dockHost?.shadowRoot;
    if (!root) return;
    const toggle = root.querySelector("[data-act=toggle]");
    toggle.setAttribute("aria-pressed", String(enabled));
    root.querySelector(".bdo-value").textContent = (mode === "live" ? trim : offset).toFixed(1);
    root.querySelector("[data-act=area]").textContent = AREA_LABEL.get(area) || "全高";
    const input = root.querySelector("input");
    const percent = Math.round(opacity * 100);
    if (root.activeElement !== input) input.value = String(percent);
    root.querySelector(".bdo-percent").textContent = `${percent}%`;
    if (delay) {
      const label = root.querySelector(".bdo-delay");
      if (mode !== "live") label.textContent = "";
      else if (!delay.linked && delay.linked !== undefined) label.textContent = "未连接";
      else if (delay.active) label.textContent = `跟随 ${Number(delay.delay).toFixed(1)}秒`;
      else label.textContent = "未跟随";
    }
  }

  function applyOptions(message) {
    if (!engine) return;
    if (message.offset != null && Number(message.offset) !== offset) {
      offset = Number(message.offset) || 0;
      if (mode === "vod") engine.setOffset(offset);
    }
    if (message.trim != null && Number(message.trim) !== trim) {
      trim = Number(message.trim) || 0;
      if (mode === "live") engine.setTrim(trim);
    }
    if (message.opacity != null && Number(message.opacity) !== opacity) {
      opacity = Number(message.opacity);
      engine.setOpacity(opacity);
    }
    if (message.area != null && message.area !== area) {
      area = message.area === 0.5 || message.area === 0.25 ? message.area : 1;
      engine.setArea(area);
    }
    renderDock();
  }

  function postUi() {
    port?.postMessage({ type: "UI", offset, trim, opacity, area, enabled });
  }

  function follow() {
    if (!layerHost) return;
    if (video && !video.isConnected) {
      const next = findVideo();
      if (next && next !== video) {
        video = next;
        engine?.attachVideo(video);
      }
    }
    mount();
    followId = requestAnimationFrame(follow);
  }

  function mount() {
    if (!layerHost || !video) return;
    const parent = globalThis.BiliDanmaku.overlayParent(video);
    if (layerHost.parentElement !== parent) parent.append(layerHost, dockHost);
    const rect = video.getBoundingClientRect();
    let left = rect.left;
    let top = rect.top;
    if (parent !== document.documentElement && parent !== document.body) {
      const base = parent.getBoundingClientRect();
      left -= base.left;
      top -= base.top;
    }
    box(layerHost, left, top, rect.width, rect.height);
    const dockWidth = Math.min(420, Math.max(220, rect.width - 12));
    const dockHeight = 64;
    box(dockHost, left + Math.max(0, rect.width - dockWidth - 8), top + Math.max(0, rect.height - dockHeight - 8), dockWidth, dockHeight);
  }

  function box(node, left, top, width, height) {
    node.style.setProperty("left", `${left}px`, "important");
    node.style.setProperty("top", `${top}px`, "important");
    node.style.setProperty("width", `${width}px`, "important");
    node.style.setProperty("height", `${height}px`, "important");
  }

  function promoteVideoFullscreen() {
    if (document.fullscreenElement !== video || !video?.parentElement) return;
    const box = video.parentElement;
    if (box === document.body || box === document.documentElement) return;
    const parentRect = box.getBoundingClientRect();
    const videoRect = video.getBoundingClientRect();
    if (Math.abs(parentRect.width - videoRect.width) > 48 || Math.abs(parentRect.height - videoRect.height) > 96) return;
    box.requestFullscreen?.().catch(() => {});
  }

  function teardown() {
    cancelAnimationFrame(followId);
    engine?.destroy();
    engine = null;
    layerHost?.remove();
    dockHost?.remove();
    layerHost = null;
    dockHost = null;
    video = null;
  }

  function findVideo() {
    let best = null;
    let bestArea = 0;
    const visit = root => {
      if (!root?.querySelectorAll) return;
      for (const candidate of root.querySelectorAll("video")) {
        const rect = candidate.getBoundingClientRect();
        if (rect.width < 80 || rect.height < 45) continue;
        const style = getComputedStyle(candidate);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
        const area = rect.width * rect.height;
        if (area > bestArea) {
          best = candidate;
          bestArea = area;
        }
      }
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(document);
    return best;
  }
})();
