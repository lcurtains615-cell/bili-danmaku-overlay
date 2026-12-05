const log = document.getElementById("log");
const video = document.getElementById("video");
const stage = document.getElementById("stage");
const layer = document.getElementById("layer");
const lines = [];

document.getElementById("run").addEventListener("click", () => {
  video.play().catch(() => {});
  void run();
});
document.getElementById("full").addEventListener("click", () => stage.requestFullscreen());

function note(ok, text) {
  lines.push(`${ok ? "通过" : "失败"} ${text}`);
  log.innerHTML = lines.map(line => `<span class="${line.startsWith("通过") ? "pass" : "fail"}">${line}</span>`).join("\n");
  return ok;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function seek(media, time) {
  media.pause();
  const target = Math.min(Math.max(time, 0), Math.max(0, (media.duration || time) - 0.05));
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done || Math.abs(media.currentTime - target) > 0.15) return;
      done = true;
      media.removeEventListener("seeked", finish);
      resolve();
    };
    media.addEventListener("seeked", finish);
    media.currentTime = target;
    finish();
  });
}

function texts(root) {
  return [...root.querySelectorAll("[data-bdo-text]")].map(node => node.dataset.bdoText);
}

async function run() {
  lines.length = 0;
  document.body.dataset.bdo = "running";
  const api = globalThis.BiliDanmaku;
  const failures = [];
  const check = (ok, text) => {
    note(ok, text);
    if (!ok) failures.push(text);
  };

  const fake = { currentTime: 0, paused: true };
  const vod = api.createEngine(layer);
  vod.attachVideo(fake);
  vod.setComments([
    { time: 0, mode: "scroll", size: 25, color: 0xffffff, text: "起点" },
    { time: 1, mode: "scroll", size: 25, color: 0xffffff, text: "一秒" },
    { time: 2, mode: "top", size: 25, color: 0xffcc00, text: "两秒" },
    { time: 20, mode: "bottom", size: 25, color: 0x66ccff, text: "二十秒" },
    { time: 21, mode: "scroll", size: 25, color: 0xffffff, text: "二十一秒" },
  ]);
  vod.tick();
  check(texts(layer).includes("起点"), "0 秒出现起点弹幕");
  const frozen = layer.querySelector('[data-bdo-text="起点"]')?.style.transform;
  vod.tick();
  check(layer.querySelector('[data-bdo-text="起点"]')?.style.transform === frozen, "暂停时弹幕位置不变");
  fake.currentTime = 20;
  vod.tick();
  const atTwenty = texts(layer);
  check(atTwenty.includes("二十秒") && !atTwenty.includes("一秒") && !atTwenty.includes("起点"), "跳转后不补画中间弹幕");
  vod.setOffset(2);
  fake.currentTime = 0;
  vod.tick();
  check(texts(layer).includes("两秒") && !texts(layer).includes("起点"), "正偏移让较晚的弹幕提前出现");
  vod.destroy();
  layer.replaceChildren();

  const liveHost = document.createElement("div");
  liveHost.className = "layer";
  liveHost.style.position = "relative";
  stage.append(liveHost);
  let clock = 1_000_000;
  const live = api.createEngine(liveHost, { now: () => clock });
  live.setLinkedDelay({ active: true, delaySec: 30 });
  live.pushLive([{ text: "晚到", mode: "scroll", size: 25, color: 0xffffff, receivedAt: clock }]);
  live.tick();
  check(!texts(liveHost).includes("晚到"), "延迟 30 秒时刚收到的弹幕不出现");
  clock += 29000;
  live.tick();
  check(!texts(liveHost).includes("晚到"), "29 秒时弹幕仍在排队");
  clock += 1000;
  live.tick();
  check(texts(liveHost).includes("晚到"), "满 30 秒后弹幕出现");

  live.pushLive([{ text: "再等", mode: "scroll", size: 25, color: 0xffffff, receivedAt: clock }]);
  live.setLinkedDelay({ active: true, delaySec: 35 });
  clock += 30000;
  live.tick();
  check(!texts(liveHost).includes("再等"), "延迟加到 35 秒后，原来的 30 秒点还不出现");
  clock += 5000;
  live.tick();
  check(texts(liveHost).includes("再等"), "多等的 5 秒结束后出现");

  const mark = clock;
  live.pushLive([{ text: "会被跳过", mode: "scroll", size: 25, color: 0xffffff, receivedAt: mark - 28000 }]);
  live.setLinkedDelay({ active: true, delaySec: 25 });
  check(live.queued() === 0, "延迟减小后，被跳过的弹幕离开队列");
  clock = mark + 8000;
  live.tick();
  check(!texts(liveHost).includes("会被跳过"), "被跳过的弹幕不会补画出来");

  live.pushLive([{ text: "停止前", mode: "scroll", size: 25, color: 0xffffff, receivedAt: clock }]);
  check(live.queued() === 1, "停止前队列里有一条未显示弹幕");
  live.setLinkedDelay({ active: false, stopped: true });
  check(live.queued() === 0, "停止延迟后清空队列");
  clock += 26000;
  live.tick();
  check(!texts(liveHost).includes("停止前"), "清空的弹幕不会在原来的延迟点出现");
  live.pushLive([{ text: "回到实时", mode: "top", size: 25, color: 0xffffff, receivedAt: clock }]);
  live.tick();
  check(texts(liveHost).includes("回到实时"), "停止后新弹幕按实时显示");
  live.destroy();
  liveHost.remove();

  const parentBefore = api.overlayParent(video);
  check(parentBefore === document.documentElement, "未全屏时叠层挂在页面上");
  try {
    await stage.requestFullscreen();
    check(document.fullscreenElement === stage && api.overlayParent(video) === stage, "全屏时叠层改挂到播放器");
    fake.currentTime = 0;
    const overlay = api.createEngine(layer);
    overlay.attachVideo(fake);
    overlay.setComments([{ time: 0, mode: "scroll", size: 36, color: 0xffffff, text: "全屏弹幕" }]);
    overlay.tick();
    const shown = layer.querySelector('[data-bdo-text="全屏弹幕"]');
    check(!!shown && shown.getClientRects().length > 0, "全屏时弹幕仍然可见");
    overlay.destroy();
    if (document.fullscreenElement) await document.exitFullscreen();
  } catch (error) {
    check(false, `全屏检查没有执行：${error.message}`);
  }

  await new Promise((resolve, reject) => {
    if (video.readyState >= 1) return resolve();
    const timer = setTimeout(() => reject(new Error("样片没有载入")), 8000);
    video.addEventListener("loadedmetadata", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
  const real = api.createEngine(layer);
  real.attachVideo(video);
  real.setComments([
    { time: 0.2, mode: "scroll", size: 28, color: 0xffffff, text: "样片弹幕" },
    { time: 2, mode: "scroll", size: 28, color: 0xffee88, text: "两秒样片" },
  ]);
  await seek(video, 0.2);
  real.tick();
  check(texts(layer).includes("样片弹幕"), "样片画面上出现弹幕");
  const beforePlay = layer.querySelector('[data-bdo-text="样片弹幕"]')?.style.transform;
  if (video.paused) await video.play();
  await wait(450);
  video.pause();
  real.tick();
  const afterPlay = layer.querySelector('[data-bdo-text="样片弹幕"]')?.style.transform;
  check(!!afterPlay && afterPlay !== beforePlay, "播放时弹幕跟着画面移动");
  await wait(250);
  real.tick();
  check(layer.querySelector('[data-bdo-text="样片弹幕"]')?.style.transform === afterPlay, "样片暂停后弹幕停住");
  await seek(video, 2);
  real.tick();
  const landed = texts(layer);
  check(landed.includes("两秒样片") && !landed.includes("样片弹幕"), "样片拖动后不补画前面的弹幕");
  await seek(video, 0.3);
  real.tick();

  const passed = failures.length === 0;
  document.body.dataset.bdo = passed ? "pass" : "fail";
  note(passed, passed ? "全部检查通过" : `${failures.length} 项未通过`);
}
