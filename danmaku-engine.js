(function (root, factory) {
  root.BiliDanmaku = factory();
})(globalThis, function () {
  const WINDOW_SEC = 0.4;
  const JUMP_SEC = 0.5;
  const TRAVEL_SEC = 8;
  const HOLD_SEC = 4;
  const MAX_ON_SCREEN = 70;

  function lowerBound(comments, time) {
    let low = 0;
    let high = comments.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (comments[mid].time < time) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  // After a jump, only comments inside the short window are emitted.
  function advanceVod(comments, cursor, lastTime, time, windowSec = WINDOW_SEC, jumpSec = JUMP_SEC) {
    let reset = false;
    let index = cursor;
    if (lastTime != null && Math.abs(time - lastTime) > jumpSec) {
      reset = true;
      index = lowerBound(comments, time - windowSec);
    }
    const spawn = [];
    while (index < comments.length && comments[index].time <= time + 0.0001) {
      if (time - comments[index].time <= windowSec) spawn.push(comments[index]);
      index += 1;
    }
    return { cursor: index, lastTime: time, spawn, reset };
  }

  function applyDelayChange(queue, now, oldWait, newWait) {
    const delta = newWait - oldWait;
    if (!delta) return queue.slice();
    const next = [];
    for (const item of queue) {
      const showAt = item.showAt + delta;
      if (delta < 0 && showAt <= now) continue;
      next.push({ ...item, showAt });
    }
    return next;
  }

  function nextLiveQueue(queue, now, oldWait, newWait, stopped) {
    if (stopped) return [];
    return applyDelayChange(queue, now, oldWait, newWait);
  }

  function colorHex(value) {
    return `#${(Number(value) >>> 0 & 0xffffff).toString(16).padStart(6, "0")}`;
  }

  function overlayParent(video) {
    const fullscreen = document.fullscreenElement;
    if (fullscreen && video && fullscreen !== video && fullscreen.contains(video)) return fullscreen;
    return document.documentElement;
  }

  function createEngine(layer, options = {}) {
    const now = options.now || (() => Date.now());
    const state = {
      comments: [],
      cursor: 0,
      lastTime: null,
      primed: false,
      offset: 0,
      video: null,
      enabled: true,
      area: 1,
      queue: [],
      nodes: [],
      lanes: {
        vod: { scroll: [], top: [], bottom: [], reverse: [] },
        live: { scroll: [], top: [], bottom: [], reverse: [] },
      },
      waitMs: 0,
      trimMs: 0,
      linkedMs: 0,
      delayActive: false,
      frame: 0,
    };
    const measure = document.createElement("span");
    measure.className = "bdo-measure";
    measure.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;font-weight:700;font-family:Segoe UI,Microsoft YaHei,sans-serif;left:0;top:0;pointer-events:none;";
    layer.append(measure);

    function clearScreen() {
      for (const node of state.nodes) node.el.remove();
      state.nodes = [];
      state.lanes = {
        vod: { scroll: [], top: [], bottom: [], reverse: [] },
        live: { scroll: [], top: [], bottom: [], reverse: [] },
      };
    }

    function fontPx(size) {
      const base = size >= 36 ? 28 : size <= 18 ? 16 : 22;
      const width = layer.clientWidth || 640;
      return Math.max(14, Math.round(base * Math.min(1.35, Math.max(0.75, width / 960))));
    }

    function step() {
      const stamp = now();
      const vodTime = state.video ? state.video.currentTime + state.offset : 0;
      if (state.enabled && state.video && state.comments.length && Number.isFinite(vodTime)) {
        if (!state.primed) {
          state.primed = true;
          state.lastTime = vodTime - WINDOW_SEC;
          state.cursor = lowerBound(state.comments, state.lastTime);
        }
        const advanced = advanceVod(state.comments, state.cursor, state.lastTime, vodTime);
        if (advanced.reset) clearScreen();
        state.cursor = advanced.cursor;
        state.lastTime = advanced.lastTime;
        for (const comment of advanced.spawn) spawn(comment, comment.time, false);
      }
      if (state.enabled) {
        let due = 0;
        while (due < state.queue.length && state.queue[due].showAt <= stamp) due += 1;
        const ready = state.queue.splice(0, due);
        for (const item of ready) {
          if (stamp - item.showAt > 500) continue;
          spawn(item, stamp, true);
        }
      }
      layout(vodTime, stamp);
    }

    function loop() {
      step();
      state.frame = requestAnimationFrame(loop);
    }

    function spawn(comment, start, live) {
      if (!state.enabled || state.nodes.length >= MAX_ON_SCREEN) return;
      const width = layer.clientWidth;
      const height = layer.clientHeight * state.area;
      if (width < 40 || height < 20) return;
      const row = Math.max(22, fontPx(25) + 8);
      const font = Math.min(fontPx(comment.size), row - 6);
      measure.style.fontSize = `${font}px`;
      measure.textContent = comment.text;
      const textWidth = Math.max(1, measure.offsetWidth);
      const laneHeight = row;
      const laneCount = Math.max(1, Math.floor(height / laneHeight));
      const mode = comment.mode === "top" || comment.mode === "bottom" || comment.mode === "reverse" ? comment.mode : "scroll";
      const hold = mode === "top" || mode === "bottom";
      const duration = hold ? HOLD_SEC : TRAVEL_SEC;
      const table = state.lanes[live ? "live" : "vod"][mode];
      while (table.length < laneCount) table.push(0);
      let lane = -1;
      for (let index = 0; index < laneCount; index += 1) {
        if (table[index] <= start) {
          lane = index;
          break;
        }
      }
      if (lane < 0) return;
      const gap = hold ? duration : duration * textWidth / (width + textWidth) + 0.35;
      table[lane] = start + (live ? gap * 1000 : gap);
      const el = document.createElement("span");
      el.className = "bdo-item";
      el.dataset.bdoText = comment.text;
      el.textContent = comment.text;
      el.style.position = "absolute";
      el.style.left = "0";
      el.style.whiteSpace = "nowrap";
      el.style.lineHeight = "1.25";
      el.style.fontFamily = '"Segoe UI","Microsoft YaHei",sans-serif';
      el.style.fontWeight = "700";
      el.style.fontSize = `${font}px`;
      el.style.color = colorHex(comment.color);
      el.style.textShadow = "1px 0 0 #000,-1px 0 0 #000,0 1px 0 #000,0 -1px 0 #000";
      el.style.top = `${(mode === "bottom" ? height - (lane + 1) * laneHeight : lane * laneHeight)}px`;
      layer.append(el);
      state.nodes.push({ el, mode, start, textWidth, duration, live, lane, font, laneHeight });
    }

    function layout(vodTime, liveNow) {
      const width = layer.clientWidth;
      const height = layer.clientHeight * state.area;
      for (const node of [...state.nodes]) {
        const age = node.live ? (liveNow - node.start) / 1000 : vodTime - node.start;
        if (age >= node.duration) {
          node.el.remove();
          state.nodes = state.nodes.filter(item => item !== node);
          continue;
        }
        const top = node.mode === "bottom"
          ? height - (node.lane + 1) * node.laneHeight
          : node.lane * node.laneHeight;
        node.el.style.top = `${top}px`;
        if (node.mode === "top" || node.mode === "bottom") {
          node.el.style.transform = `translateX(${Math.max(0, (width - node.textWidth) / 2)}px)`;
        } else {
          const progress = Math.max(0, age / node.duration);
          const x = node.mode === "reverse"
            ? -node.textWidth + progress * (width + node.textWidth)
            : width - progress * (width + node.textWidth);
          node.el.style.transform = `translateX(${x}px)`;
        }
      }
    }

    function setLinkedDelay(update) {
      const wasActive = state.delayActive;
      const active = !!update.active;
      const stopped = !!update.stopped || (wasActive && !active);
      state.delayActive = stopped ? false : active;
      state.linkedMs = state.delayActive ? Math.max(0, update.delaySec * 1000) : 0;
      if (stopped) {
        state.queue = [];
        state.waitMs = Math.max(0, state.trimMs);
        return { active: state.delayActive, waitMs: state.waitMs, queued: 0 };
      }
      const next = Math.max(0, state.linkedMs + state.trimMs);
      state.queue = applyDelayChange(state.queue, now(), state.waitMs, next);
      state.waitMs = next;
      return { active: state.delayActive, waitMs: state.waitMs, queued: state.queue.length };
    }

    function setTrim(seconds) {
      state.trimMs = seconds * 1000;
      const next = Math.max(0, state.linkedMs + state.trimMs);
      state.queue = applyDelayChange(state.queue, now(), state.waitMs, next);
      state.waitMs = next;
    }

    state.frame = requestAnimationFrame(loop);
    return {
      setComments(comments) {
        state.comments = comments.slice().sort((a, b) => a.time - b.time);
        state.cursor = 0;
        state.lastTime = null;
        state.primed = false;
        clearScreen();
      },
      setOffset(seconds) {
        state.offset = Number(seconds) || 0;
        state.primed = false;
        state.lastTime = null;
        clearScreen();
      },
      attachVideo(video) {
        state.video = video;
        state.primed = false;
        state.lastTime = null;
        clearScreen();
      },
      pushLive(comments) {
        const stamp = now();
        for (const comment of comments) {
          const receivedAt = Number.isFinite(comment.receivedAt) ? comment.receivedAt : stamp;
          state.queue.push({ ...comment, showAt: receivedAt + state.waitMs });
        }
        state.queue.sort((a, b) => a.showAt - b.showAt);
        if (state.queue.length > 2000) state.queue.splice(0, state.queue.length - 2000);
      },
      setLinkedDelay,
      setTrim,
      setOpacity(value) {
        const next = Number(value);
        const opacity = Number.isFinite(next) ? Math.min(1, Math.max(0.2, next)) : 1;
        layer.style.setProperty("opacity", String(opacity), "important");
      },
      setArea(value) {
        state.area = value === 0.25 || value === 0.5 ? value : 1;
        clearScreen();
        state.primed = false;
      },
      setEnabled(enabled) {
        state.enabled = !!enabled;
        if (!state.enabled) {
          clearScreen();
          state.primed = false;
        }
      },
      tick: step,
      queued() {
        return state.queue.length;
      },
      destroy() {
        cancelAnimationFrame(state.frame);
        clearScreen();
        measure.remove();
      },
    };
  }

  return {
    WINDOW_SEC,
    JUMP_SEC,
    lowerBound,
    advanceVod,
    applyDelayChange,
    nextLiveQueue,
    colorHex,
    overlayParent,
    createEngine,
  };
});
