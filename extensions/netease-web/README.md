# 侧耳 · 网易云网页随播扩展

这是一个 **MV3 浏览器扩展**，只读读取网易云网页播放器的 `songId`、标题、歌手、进度，发送给本机侧耳服务。

它解决两件事：

- 不再用歌名/歌手猜 songId；
- 网页切歌时不再依赖 SMTC 的滞后元数据。

不读取 Cookie，不注入页面脚本，不控制播放，不上传任何数据到远端。

## 安装

1. 启动本地侧耳：

   ```bash
   npm run web
   ```

2. 在 Edge 打开 `edge://extensions`（Chrome 用 `chrome://extensions`）；
3. 打开「开发人员模式」；
4. 点「加载解压缩的扩展」，选择本目录 `extensions/netease-web`；
5. 打开 <https://music.163.com/> 并播放一首歌。

扩展会自动探测本机的 `127.0.0.1:4317`（网页端）和 `127.0.0.1:4318`（桌面端），
拿到一个**只能上报当前播放**的 connector token，并把播放信息**同时**发给所有在跑的服务。
所以桌面端、网页端单独开或同时开都能识别网页播放。

扩展选项里手动填的端口优先级最高（同时也作为首选探测端口）；保存后会清空多端口登记表，按新端口重新探测。

## 没生效时先看这里

1. **确认加载的是本目录**：`extensions/netease-web`，不是旧的 `apps/extension` 骨架。
2. **不要依赖命令行 `--load-extension`**：新版 Chrome/Edge 正式版会忽略这个参数。必须在 `edge://extensions` / `chrome://extensions` 里手动「加载解压缩的扩展」。
3. **加载/重载扩展后刷新网易云页面**：content script 不会注入已经打开的旧标签页。
4. **确认在网页端播放**：桌面客户端不会被这个扩展读取；网页播放栏没有开始播放时没有 songId。
5. 点扩展图标看状态：
   - 「未配对」→ 先 `npm run web`，再点设置里的「保存并配对」；
   - 「已配对」但没有最近上报 → 播放一首网页歌曲，或刷新页面；
   - 错误信息会显示在弹窗里。
6. 侧耳顶部来源应显示 **浏览器扩展**；如果显示 **网页播放**，说明还在用 SMTC 兜底，扩展没有上报。
7. 如果播放栏改版导致取不到 songId，扩展弹窗会显示未上报；此时仍可手动指定 songId。

## 封面

扩展会从播放栏 `.m-playbar .head img` 或 `navigator.mediaSession.metadata.artwork` 取 `coverUrl`。
侧耳拿到后显示圆形封面，播放时旋转；取不到时退回首字封面。

## 工作原理

```text
music.163.com 页面
  │ content.js 读取：
  │  - 播放栏 song?id=...
  │  - navigator.mediaSession.metadata
  │  - <audio> 的 currentTime/duration/paused
  ▼
background.js
  │ X-EarSide-Connector-Token
  ▼
127.0.0.1:4317 /api/v1/nowplaying/report
  ▼
BrowserConnectorSource（优先）
  └─ 30 秒无上报 → 自动回退 SMTC（后台 15s 心跳保活）
```

## 为什么不用页面内注入

扩展使用 content script 的隔离环境读取公开 DOM 和 `navigator.mediaSession`，不向页面注入脚本，也不读 Cookie/登录态。

## 已知限制

- 只支持网易云网页播放器，不处理 QQ 音乐网页；
- 网易云 Web 的播放栏 DOM 可能随版本变化，若识别不到 songId，先确认播放栏存在 `song?id=...` 链接；
- 私有/广告/版权受限内容可能没有 songId；
- 扩展只上报，不提供评论；评论仍由侧耳服务抓取。

## 手动兜底

如果扩展未安装或页面结构变化，仍可在侧耳里点「手动指定」，粘贴：

```text
https://music.163.com/#/song?id=186016
```

或直接输入 `186016`。
