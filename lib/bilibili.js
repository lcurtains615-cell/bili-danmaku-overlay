import { parseDanmakuSegment } from "./protobuf.js";
import { keyFromUrl, signQuery } from "./wbi.js";

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const JSON_HEADERS = {
  Accept: "application/json",
  Referer: "https://www.bilibili.com/",
  "User-Agent": BROWSER,
};

let wbiCache = null;

export function parseInput(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const liveUrl = text.match(/live\.bilibili\.com\/(?:blanc\/|h5\/)?(\d+)/i);
  if (liveUrl) return { kind: "live", roomId: liveUrl[1] };
  const livePrefix = text.match(/^live[:：\s]+(\d+)$/i);
  if (livePrefix) return { kind: "live", roomId: livePrefix[1] };
  if (/^\d{1,12}$/.test(text)) return { kind: "live", roomId: text };
  const bvid = text.match(/BV[0-9A-Za-z]{10}/);
  if (bvid) return { kind: "vod", bvid: bvid[0] };
  const aid = text.match(/(?:^|\/)av(\d+)/i) || text.match(/[?&]aid=(\d+)/i);
  if (aid) return { kind: "vod", aid: aid[1] };
  return null;
}

export async function expandInput(raw) {
  const text = String(raw || "").trim();
  if (!/b23\.tv/i.test(text)) return text;
  const response = await fetch(text, { redirect: "follow", credentials: "omit" });
  return response.url || text;
}

export async function fetchView(target) {
  const query = target.bvid ? `bvid=${encodeURIComponent(target.bvid)}` : `aid=${encodeURIComponent(target.aid)}`;
  const data = await getJson(`https://api.bilibili.com/x/web-interface/view?${query}`);
  const pages = (data.pages?.length ? data.pages : [{ cid: data.cid, part: data.title, duration: data.duration, page: 1 }])
    .map((page, index) => ({
      cid: page.cid,
      part: page.part || `P${index + 1}`,
      duration: page.duration || data.duration || 0,
      page: page.page || index + 1,
    }))
    .filter(page => page.cid);
  if (!pages.length) throw new Error("这个稿件没有可用的分 P。");
  return { title: data.title || "未命名稿件", aid: data.aid, bvid: data.bvid, pages };
}

export async function fetchComments(cid, aid, duration, onProgress) {
  const count = Math.max(1, Math.ceil((duration || 360) / 360));
  const comments = [];
  for (let index = 1; index <= count; index += 1) {
    onProgress?.({ index, count });
    const bytes = await fetchSegment(cid, aid, index);
    comments.push(...parseDanmakuSegment(bytes));
  }
  comments.sort((a, b) => a.time - b.time);
  return comments;
}

export async function resolveRoom(roomId) {
  const data = await getJson(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${encodeURIComponent(roomId)}`, liveHeaders(roomId));
  return {
    roomId: data.room_id || Number(roomId),
    title: data.title || `房间 ${roomId}`,
    liveStatus: data.live_status,
  };
}

export async function fetchDanmuEndpoint(roomId) {
  const keys = await wbiKeys();
  const query = signQuery({ id: roomId, type: 0, web_location: "444.8" }, keys.img, keys.sub);
  const data = await getJson(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${query}`, liveHeaders(roomId));
  const host = data.host_list?.[0];
  if (!host?.host || !data.token) throw new Error("直播弹幕服务器没有返回连接信息。");
  const port = host.wss_port || 443;
  return {
    roomId,
    token: data.token,
    url: `wss://${host.host}:${port}/sub`,
  };
}

async function fetchSegment(cid, aid, index) {
  const plain = new URL("https://api.bilibili.com/x/v2/dm/web/seg.so");
  plain.searchParams.set("type", "1");
  plain.searchParams.set("oid", String(cid));
  plain.searchParams.set("segment_index", String(index));
  if (aid) plain.searchParams.set("pid", String(aid));
  const first = await fetch(plain, { credentials: "omit", headers: JSON_HEADERS });
  if (first.ok && !String(first.headers.get("content-type") || "").includes("json")) return new Uint8Array(await first.arrayBuffer());
  const keys = await wbiKeys();
  const params = { type: 1, oid: cid, segment_index: index };
  if (aid) params.pid = aid;
  const signed = await fetch(`https://api.bilibili.com/x/v2/dm/web/seg.so?${signQuery(params, keys.img, keys.sub)}`, {
    credentials: "omit",
    headers: JSON_HEADERS,
  });
  if (!signed.ok) throw new Error(`弹幕分段 ${index} 获取失败（${signed.status}）。`);
  if (String(signed.headers.get("content-type") || "").includes("json")) {
    const body = await signed.json();
    throw new Error(body.message || `弹幕分段 ${index} 被拒绝。`);
  }
  return new Uint8Array(await signed.arrayBuffer());
}

async function wbiKeys() {
  if (wbiCache && Date.now() - wbiCache.at < 10 * 60 * 1000) return wbiCache;
  const response = await fetch("https://api.bilibili.com/x/web-interface/nav", { credentials: "omit", headers: JSON_HEADERS });
  const body = await response.json();
  const image = body?.data?.wbi_img;
  if (!image?.img_url || !image?.sub_url) throw new Error("拿不到弹幕签名密钥。");
  wbiCache = { img: keyFromUrl(image.img_url), sub: keyFromUrl(image.sub_url), at: Date.now() };
  return wbiCache;
}

async function getJson(url, headers = JSON_HEADERS) {
  const response = await fetch(url, { credentials: "omit", headers });
  if (!response.ok) throw new Error(`请求失败（${response.status}）。`);
  const body = await response.json();
  if (body.code !== 0) throw new Error(body.message || `接口返回 ${body.code}。`);
  return body.data;
}

function liveHeaders(roomId) {
  return {
    Accept: "application/json",
    Referer: `https://live.bilibili.com/${roomId}`,
    Origin: "https://live.bilibili.com",
    "User-Agent": BROWSER,
  };
}
