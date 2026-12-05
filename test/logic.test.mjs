import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { md5 } from "../lib/md5.js";
import { parseDanmakuSegment } from "../lib/protobuf.js";
import { decodePackets, encodePacket, parseDanmuBody } from "../lib/live-protocol.js";
import { fetchDanmuEndpoint, fetchView, parseInput } from "../lib/bilibili.js";

const engineSource = fs.readFileSync(new URL("../danmaku-engine.js", import.meta.url), "utf8");
const sandbox = { console, performance: { now: () => 0 } };
vm.createContext(sandbox);
vm.runInContext(engineSource, sandbox);
const api = sandbox.BiliDanmaku;

test("md5 matches node crypto", () => {
  for (const sample of ["", "abc", "The quick brown fox jumps over the lazy dog"]) {
    assert.equal(md5(sample), crypto.createHash("md5").update(sample).digest("hex"));
  }
});

test("extension id is derived from the manifest key", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const der = Buffer.from(manifest.key, "base64");
  const hex = crypto.createHash("sha256").update(der).digest("hex").slice(0, 32);
  const id = hex.replace(/[0-9a-f]/g, char => "abcdefghijklmnop"["0123456789abcdef".indexOf(char)]);
  assert.equal(id, "glekealbhjdlndbnenhhakjeigljpdfp");
});

test("input classification", () => {
  assert.deepEqual(parseInput("https://www.bilibili.com/video/BV1xx411c7mD"), { kind: "vod", bvid: "BV1xx411c7mD" });
  assert.deepEqual(parseInput("av2"), { kind: "vod", aid: "2" });
  assert.deepEqual(parseInput("https://live.bilibili.com/blanc/6"), { kind: "live", roomId: "6" });
  assert.deepEqual(parseInput("6"), { kind: "live", roomId: "6" });
  assert.equal(parseInput("你好"), null);
});

test("protobuf keeps normal comments and drops code comments", () => {
  const hi = [0x10, 0xdc, 0x0b, 0x18, 0x01, 0x20, 0x19, 0x28, 0xff, 0xff, 0xff, 0x07, 0x3a, 0x02, 0x68, 0x69];
  const code = [0x18, 0x08, 0x3a, 0x02, 0x6e, 0x6f];
  const bytes = new Uint8Array([0x0a, hi.length, ...hi, 0x0a, code.length, ...code]);
  const comments = parseDanmakuSegment(bytes);
  assert.deepEqual(comments, [{ time: 1.5, mode: "scroll", size: 25, color: 16777215, text: "hi" }]);
});

test("vod seek emits only the landing window", () => {
  const comments = [0, 1, 5, 20].map(time => ({ time }));
  let cursor = 0;
  let last = null;
  let step = api.advanceVod(comments, cursor, last, 0);
  cursor = step.cursor;
  last = step.lastTime;
  assert.equal(JSON.stringify(step.spawn.map(item => item.time)), JSON.stringify([0]));
  step = api.advanceVod(comments, cursor, last, 0.2);
  cursor = step.cursor;
  last = step.lastTime;
  assert.equal(step.reset, false);
  assert.equal(JSON.stringify(step.spawn.map(item => item.time)), "[]");
  step = api.advanceVod(comments, cursor, last, 20);
  assert.equal(step.reset, true);
  assert.equal(JSON.stringify(step.spawn.map(item => item.time)), JSON.stringify([20]));
});

test("live delay shifts, drops the skipped window, and stop clears", () => {
  const queued = [{ showAt: 30000, text: "a" }, { showAt: 40000, text: "b" }];
  const later = api.applyDelayChange(queued, 0, 30000, 35000);
  assert.equal(JSON.stringify(later.map(item => item.showAt)), JSON.stringify([35000, 45000]));
  const skipped = api.applyDelayChange([{ showAt: 32000 }, { showAt: 40000 }], 29000, 35000, 25000);
  assert.equal(JSON.stringify(skipped.map(item => item.showAt)), JSON.stringify([30000]));
  assert.equal(JSON.stringify(api.nextLiveQueue(queued, 0, 30000, 0, true)), "[]");
});

test("live packet roundtrip reads DANMU_MSG", async () => {
  const packet = encodePacket(5, JSON.stringify({ cmd: "DANMU_MSG", info: [[0, 1, 25, 16777215], "你好"] }));
  const packets = await decodePackets(packet);
  assert.equal(packets.length, 1);
  assert.deepEqual(parseDanmuBody(packets[0].body), [{ text: "你好", mode: "scroll", size: 25, color: 16777215 }]);
});

test("public bilibili endpoints return a view and a live token", async () => {
  const view = await fetchView({ bvid: "BV1xx411c7mD" });
  assert.equal(view.aid, 2);
  assert.ok(view.pages[0].cid);
  const room = await fetchDanmuEndpoint(545068);
  assert.match(room.url, /^wss:\/\//);
  assert.ok(room.token.length > 10);
});
