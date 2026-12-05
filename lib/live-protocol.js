import { scrollMode } from "./protobuf.js";

export function encodePacket(operation, bodyText = "") {
  const body = new TextEncoder().encode(bodyText);
  const buffer = new ArrayBuffer(16 + body.length);
  const view = new DataView(buffer);
  view.setUint32(0, buffer.byteLength);
  view.setUint16(4, 16);
  view.setUint16(6, 1);
  view.setUint32(8, operation);
  view.setUint32(12, 1);
  new Uint8Array(buffer).set(body, 16);
  return buffer;
}

export async function decodePackets(buffer, inflate = inflateZlib, depth = 0) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const packets = [];
  let offset = 0;
  while (offset + 16 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.length - offset);
    const total = view.getUint32(0);
    const header = view.getUint16(4);
    const version = view.getUint16(6);
    const operation = view.getUint32(8);
    if (total < 16 || offset + total > bytes.length) break;
    const body = bytes.subarray(offset + header, offset + total);
    offset += total;
    if (version === 2 && depth < 4) {
      packets.push(...await decodePackets(await inflate(body), inflate, depth + 1));
    } else if (version === 0 || version === 1) {
      packets.push({ operation, body });
    }
  }
  return packets;
}

export function parseDanmuBody(body) {
  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return [];
  }
  const command = String(data?.cmd || "");
  if (!command.startsWith("DANMU_MSG") || command.startsWith("RECALL_")) return [];
  const meta = data.info?.[0] || [];
  const text = typeof data.info?.[1] === "string"
    ? data.info[1].replace(/<br\s*\/?>/gi, " ").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim()
    : "";
  const mode = scrollMode(Number(meta[1]) || 1);
  if (!text || !mode) return [];
  return [{
    text: text.slice(0, 80),
    mode,
    size: Number(meta[2]) || 25,
    color: Number(meta[3]) >>> 0,
  }];
}

export async function inflateZlib(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function openLiveSocket({ getEndpoint, onComments, onStatus }) {
  let closed = false;
  let socket = null;
  let heartbeat = null;
  let retry = null;
  let attempt = 0;

  const connect = async () => {
    if (closed) return;
    let endpoint;
    try {
      endpoint = await getEndpoint();
    } catch (error) {
      if (closed) return;
      onStatus?.(`弹幕连接失败：${error.message}`);
      retry = setTimeout(connect, Math.min(15000, 1000 * 2 ** attempt));
      attempt += 1;
      return;
    }
    onStatus?.("正在连接直播弹幕…");
    socket = new WebSocket(endpoint.url);
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      attempt = 0;
      // protover 1 asks the server for zlib packets. protover 3 is brotli, which this extension does not decode.
      socket.send(encodePacket(7, JSON.stringify({
        uid: 0,
        roomid: endpoint.roomId,
        protover: 1,
        platform: "web",
        type: 2,
        key: endpoint.token,
      })));
      heartbeat = setInterval(() => {
        if (socket?.readyState === WebSocket.OPEN) socket.send(encodePacket(2, ""));
      }, 30000);
      onStatus?.("直播弹幕已连接");
    };
    socket.onmessage = async event => {
      let packets = [];
      try {
        packets = await decodePackets(event.data);
      } catch {
        return;
      }
      const comments = [];
      for (const packet of packets) {
        if (packet.operation === 8) {
          try {
            const reply = JSON.parse(new TextDecoder().decode(packet.body));
            if (reply.code !== 0) onStatus?.("直播弹幕认证失败。");
          } catch { /* ignore malformed auth reply */ }
        }
        if (packet.operation === 5) comments.push(...parseDanmuBody(packet.body));
      }
      if (comments.length) onComments(comments);
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      clearInterval(heartbeat);
      if (closed) return;
      const wait = Math.min(15000, 1000 * 2 ** attempt);
      attempt += 1;
      onStatus?.("弹幕连接断开，正在重连…");
      retry = setTimeout(connect, wait);
    };
  };

  void connect();
  return {
    close() {
      closed = true;
      clearTimeout(retry);
      clearInterval(heartbeat);
      socket?.close();
    },
  };
}
