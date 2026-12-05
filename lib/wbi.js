import { md5 } from "./md5.js";

const MIXIN_TABLE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

export function mixinKey(imgKey, subKey) {
  const raw = `${imgKey}${subKey}`;
  return MIXIN_TABLE.map(index => raw[index]).join("").slice(0, 32);
}

export function keyFromUrl(url) {
  const file = String(url).slice(String(url).lastIndexOf("/") + 1);
  return file.split(".")[0];
}

export function signQuery(params, imgKey, subKey) {
  const signed = { ...params, wts: Math.round(Date.now() / 1000) };
  const search = Object.keys(signed).sort().map(key => {
    const value = String(signed[key]).replace(/[!'()*]/g, "");
    return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  }).join("&");
  return `${search}&w_rid=${md5(search + mixinKey(imgKey, subKey))}`;
}
