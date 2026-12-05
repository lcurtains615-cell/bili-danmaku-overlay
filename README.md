# B站弹幕叠层（bili-danmaku-overlay）

Chrome 扩展（Manifest V3）：把 B 站的点播或直播弹幕，叠到其他网站正在播放的视频上。直播弹幕的延迟可以跟随 [Live Audio Sync](https://chromewebstore.google.com/detail/live-audio-sync/olobgpcgpgnmjkoojiphoddihnofmefa)。

## 功能

- 支持 BV 号、稿件链接，以及直播间链接或房间号（含 `b23.tv` 短链）
- 点播弹幕按视频进度滚动；多分 P 时可在弹窗里切换
- 直播弹幕实时接入；若已安装并授权 Live Audio Sync，会跟随它当前使用的延迟秒数
- 可调点播偏移、直播微调、显示高度（全高 / 半高 / 四分之一）和透明度
- 按网站记住上次填写的稿件或房间号及参数
- 开始、停止均可在弹窗中操作

## 安装（开发者模式）

1. 打开 `chrome://extensions`
2. 右上角开启「开发者模式」
3. 点击「加载已解压的扩展程序」，选择本仓库文件夹
4. 建议将「B站弹幕叠层」固定到工具栏，在视频页打开弹窗后粘贴 BV 号或直播间并点「开始」

加载后扩展 ID 为 `glekealbhjdlndbnenhhakjeigljpdfp`（清单中的公钥用于保持该 ID 稳定，以便请求 B 站接口时带上正确来源头）。

## 使用说明

1. 打开一个带有较大视频元素的普通网页（`http` / `https`）。
2. 点击工具栏图标，粘贴 BV 号、稿件链接，或直播间链接 / 房间号，点「开始」。
3. 点播：可用「分 P」切换；「点播偏移」正数让弹幕提前，负数让弹幕延后。
4. 直播：「直播微调」加在 Live Audio Sync 正在使用的延迟上。若未连接延迟插件，弹窗会提示需要给它加只读口并重新加载。
5. 「显示高度」和「透明度」可在播放中调整；点「停止」结束叠层。

## 项目结构

```text
bili-danmaku-overlay/
├── manifest.json        # MV3 清单
├── background.js        # Service Worker：解析链接、拉取弹幕、协调叠层
├── content.js           # 注入播放页，把弹幕画到 video 上
├── content.css
├── danmaku-engine.js    # 弹幕运动与排版
├── popup.html / popup.css / popup.js
├── rules.json           # 访问 B 站 API 时补充 Referer / Origin
├── lib/                 # B 站接口、直播协议、WBI 签名等
├── icons/               # 16 / 32 / 48 / 128 图标
├── test/                # 逻辑测试
└── demo/                # 本地试播页（需自行放入 flower.webm）
```

`demo/` 里的测试页会引用 `flower.webm`。该样片视频体积较大，不包含在本仓库中；若要本地试效果，把视频放到 `demo/flower.webm` 后，用浏览器打开对应 HTML 即可。

## 权限说明

- `storage`：按网站保存上次的输入和参数
- `scripting`：向播放页注入叠层脚本
- `declarativeNetRequest`：为 B 站 API 请求补充必要的 Referer / Origin
- 主机权限：请求 `api.bilibili.com`、`api.live.bilibili.com`、`b23.tv` 和弹幕 websocket；叠层需要在当前打开的网页上运行

## 开发

仓库根目录的 `package.json` 将项目标为 ES module。逻辑测试在 `test/logic.test.mjs`。
