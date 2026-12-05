// Reads the fields the player needs from DmSegMobileReply. Unknown fields are skipped.
export function parseDanmakuSegment(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const comments = [];
  let offset = 0;
  while (offset < bytes.length) {
    const key = readVarint(bytes, offset);
    offset = key.offset;
    const field = key.value >> 3;
    const wire = key.value & 7;
    if (wire === 2) {
      const length = readVarint(bytes, offset);
      offset = length.offset;
      const end = offset + length.value;
      if (end > bytes.length) break;
      if (field === 1) {
        const comment = parseElement(bytes.subarray(offset, end));
        if (comment) comments.push(comment);
      }
      offset = end;
    } else {
      const next = skipField(bytes, offset, wire);
      if (next <= offset) break;
      offset = next;
    }
  }
  return comments;
}

function parseElement(bytes) {
  let offset = 0;
  let progress = 0;
  let mode = 1;
  let size = 25;
  let color = 0xffffff;
  let text = "";
  while (offset < bytes.length) {
    const key = readVarint(bytes, offset);
    offset = key.offset;
    const field = key.value >> 3;
    const wire = key.value & 7;
    if (wire === 0) {
      const value = readVarint(bytes, offset);
      offset = value.offset;
      if (field === 2) progress = value.value;
      else if (field === 3) mode = value.value;
      else if (field === 4) size = value.value;
      else if (field === 5) color = value.value;
    } else if (wire === 2) {
      const length = readVarint(bytes, offset);
      offset = length.offset;
      const end = offset + length.value;
      if (end > bytes.length) break;
      if (field === 7) text = new TextDecoder().decode(bytes.subarray(offset, end));
      offset = end;
    } else {
      const next = skipField(bytes, offset, wire);
      if (next <= offset) break;
      offset = next;
    }
  }
  const style = scrollMode(mode);
  const content = cleanText(text);
  if (!style || !content) return null;
  return {
    time: progress / 1000,
    mode: style,
    size: size || 25,
    color: color >>> 0,
    text: content.slice(0, 80),
  };
}

function cleanText(text) {
  return text.replace(/<br\s*\/?>/gi, " ").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, 80);
}

export function scrollMode(mode) {
  if (mode === 4) return "bottom";
  if (mode === 5) return "top";
  if (mode === 6) return "reverse";
  if (mode === 1 || mode === 2 || mode === 3) return "scroll";
  return null;
}

function readVarint(bytes, offset) {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < bytes.length && shift <= 28) {
    const byte = bytes[index++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset: index };
    shift += 7;
  }
  while (index < bytes.length && shift <= 70) {
    const byte = bytes[index++];
    if ((byte & 0x80) === 0) return { value, offset: index };
    shift += 7;
  }
  return { value, offset: index };
}

function skipField(bytes, offset, wire) {
  if (wire === 0) return readVarint(bytes, offset).offset;
  if (wire === 1) return offset + 8;
  if (wire === 5) return offset + 4;
  if (wire === 2) {
    const length = readVarint(bytes, offset);
    return length.offset + length.value;
  }
  return offset;
}
