# 侧耳桌面挂件（Electron）

`apps/desktop` 是侧耳在 Windows 上的**桌面形态**：平时是贴在屏幕边缘的一个小球，点开就是完整面板
（昵称检索 / 全部评论 / 精彩评论 / 自动预热 / 获取更多 / 手动指定），**不是**打开网页端的快捷方式——
窗口里跑的就是同一套 React 应用和同一个本地服务。

![桌面挂件面板](../../docs/assets/screenshot-desktop.png)

> 历史说明：这里原本是 Tauri 2 的占位方案（`87ca705`）。这台机器没有 Rust/cargo，
> 无法编译 Tauri，因此改为 Electron 实现；旧 Tauri 计划已作废。

## 运行

```bash
npm install            # 首次需要；electron 二进制走 npm 镜像（见下）
npm run desktop        # 构建 + 启动挂件
npm run desktop:build  # 只构建（tsc -b → esbuild 打包内嵌服务端）
npm run dist           # 打包：免安装目录 + 扩展压缩包（产物在 dist/）
```

首次安装 Electron 若卡在下载（GitHub 不通），先设置镜像再装：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm install
```

### 打包（给别人用）

```powershell
npm run dist
```

产出：

| 产物 | 用途 |
|---|---|
| `dist/EarSide-win-x64/` | 免安装目录，直接双击 `EarSide.exe` |
| `dist/EarSide-<version>-win-x64.zip` | 上面目录的压缩包（约 130 MB） |
| `dist/EarSide-extension-<version>.zip` | 浏览器扩展（解压后「加载解压缩的扩展」） |

打包态不需要 Node：主进程自己拉起 SMTC sidecar、数据库放在 exe 同级 `data/`，
重复启动会先探 `/health` 直接附着已有服务。详见 [docs/打包方案.md](../../docs/打包方案.md)。

## 交互

| 操作 | 结果 |
|---|---|
| 启动 | 屏幕右侧中部出现 72px 小球，面板不显示 |
| 单击小球 | 展开面板（从球所在那一侧弹出）；再点一次收起 |
| 拖动小球 | 跟手移动，松手吸附到最近的左右边缘，垂直方向不越界 |
| 拖动面板 | 面板被拖出屏幕（可见面积 < 55%）自动收起成小球，并贴到对应边缘 |
| 托盘左键 / 热键 `Ctrl+Alt+F` | 展开 ⇄ 收起（热键被占用时自动退到 `Ctrl+Alt+E` / `Ctrl+Shift+F` / `Ctrl+Alt+D`） |
| 右上角两个圆钮 | 收起为小球 / 退出侧耳（由 preload 注入，不进 `apps/web`） |
| 面板进入紧凑态 | 窗口高度自动缩到内容高度，展开后还原成原来的展开高度 |
| 托盘右键 | 展开/收起、隐藏挂件、置顶、失焦半透明、不透明度、重新加载、开发者工具、打开数据库/日志、退出 |
| 关闭窗口 | 只隐藏，托盘「退出侧耳」才真正退出（退出时会关服务、flush SQLite） |

小球位置、面板位置/尺寸、置顶、透明度都会记在 `settings.json` 里。

**小球的两种形态**：

- 没有歌曲信息 → 渐变球 + 波形图标（和最初一样）；
- 有歌且有封面 → 圆形封面；**播放时旋转（14 秒一圈），暂停时停在当前角度**，
  恢复播放继续转；封面加载失败自动回到默认球。
- 数据由主进程每秒轮询 `/api/v1/now-playing` 推给小球窗口（值没变不重复发）。

![小球](../../docs/assets/screenshot-orb.png)

## 识别链路

```text
浏览器扩展（music.163.com，精确 songId + 封面）
        │ 30 秒内上报；扩展「在播」时独占
        ▼
SMTC 会话（所有播放器，按 PlaybackStatus 仲裁）
        ├─ 网易云 PC 客户端：有会话（标题/歌手/播放状态/封面，没有时长/进度）
        ├─ QQ 音乐 / 酷狗：按 appId 认平台
        └─ 浏览器：可能是任何网站 → 先过「音乐门槛」
        ▼
封面：Thumbnail → SHA256 → LRU(5) → WPF 解码 ≤256px → /cover/<sha256>.jpg
```

**多会话仲裁**（`scripts/smtc-sidecar.ps1`）：

1. 只让 `PlaybackStatus == Playing` 的会话参与竞争；
2. 多条在播时取「最近一次内容变化」的那条（Windows 的 `GetCurrentSession()` 在播时优先）；
3. 2 秒粘性窗口，避免两条会话来回抢；
4. 全部暂停时保留最后一条，`playing=false`（封面停转，不闪空）。

**归属规则**（`apps/server/src/nowplaying/browser_connector.ts`）：

1. 扩展 30 秒内上报且**在播放** → 扩展独占（保住精确 songId）；
2. 桌面播放器正在播 → **直接否决扩展**（扩展只在音乐网页注入，不可能覆盖客户端），
   所以切歌立刻生效，不用等 30 秒；
3. 扩展在报但**暂停** → 只有兜底源正在播放**另一首**歌时才让位；
4. 扩展停止上报 → 兜底源接管。

**浏览器音乐门槛**：浏览器会话的 `Artist` 为空（抖音/ B 站等）→ 判非音乐，整条会话丢弃，
侧耳不显示。浏览器播放器一律把 `PlaybackType` 报成 `Music`，所以不能靠它判断。

**平台标记**：桌面端按 appId（`cloudmusic` → 网易云、`QQMusic` → QQ 音乐、`KuGou` → 酷狗），
浏览器按窗口标题关键词推断，推断不出时按网易云解析并在 UI 标注「（推测）」。

**单一元数据来源**：歌名/歌手/专辑/时长/进度/播放状态/封面**只从 SMTC 取**；
扩展只补「平台 + songId」（它能看到网页域名），不再覆盖展示用的元数据。
只有 SMTC 完全没有曲目时（关闭、非 Windows、没有会话），才退回扩展上报的内容。

> 客户端没有 songId，QQ/酷狗桌面端也没有，所以这些来源仍要经过「搜索对齐」拿 songId；
> 对齐会自动选定：歌名与歌手精确相等、或**输入歌手是候选歌手的子集**（客户端常只给主歌手）、
> 或分数明显领先时直接选，只有真分不出来才会让你手动选。

## 它是怎么跑起来的

```text
Electron 主进程
 ├─ 内嵌 @earside/server（esbuild 打包成 dist/server.mjs，跑在主进程里，Node 22.22）
 ├─ 窗口 A：小球（orb.html，72×72，拖动/点击走 IPC）
 ├─ 窗口 B：面板（loadURL http://127.0.0.1:4317/，与网页端同一份前端）
 ├─ 托盘 / 全局热键 / 设置持久化
 └─ 播放识别仍由服务端负责：
      smtc-sidecar.ps1（SMTC 会话 + 网易云客户端窗口标题）→ nowplaying.json → 服务端搜索对齐
```

**没有第二份前端代码，也没有第二套 API。** 桌面形态只做窗口与服务生命周期。

## 与已有服务的关系

- 启动时先探测 `http://127.0.0.1:4317/health`：
  - 已经是侧耳（例如你正跑着 `npm run web`）→ **附着**，不重复启动服务；
  - 端口被别的程序占用 → 自动顺延到 4318+（此时浏览器扩展要改配对端口）；
  - 空闲 → 内嵌启动服务。
- 同一个 SQLite 只允许一个写进程，所以「附着」是硬规则，不要同时跑 `web` 和独立服务。

**桌面端和网页端是两套独立的服务：**

| 形态 | 端口 | 数据库 | 说明 |
|---|---|---|---|
| 桌面挂件 `npm run desktop` | `4318` | `.data/earside-desktop.db` | 自己的服务 + 自己的库 |
| 网页端 `npm run web` | `4317` | `.data/earside-live.db` | 网页端自己的服务 + 自己的库 |

- 两者可以同时跑，互不写入对方的库，也不会互相附着/关闭；
- 浏览器扩展会自动尝试 `4317` 和 `4318`，不用手动改端口；
- 想共用一座索引，就把 `EARSIDE_DB` 指到同一个文件（不推荐：SQLite 只允许一个写进程）。

**为什么 sidecar 不在 Electron 里拉起：** 这台机器上 Electron 必须带 `--no-sandbox` 才能启动，
而 Chromium 在禁用沙箱时会把整个进程降到 Low 完整性级别——那时子进程既枚举不到 `cloudmusic.exe`、
也读不到它的窗口标题。所以 `launch.mjs`（普通权限）负责启动 sidecar，服务端只读 `nowplaying-*.json`。

## 数据与配置目录

| 用途 | 路径 |
|---|---|
| 数据库（开发态） | `<repo>/.data/earside-live.db` |
| 日志 | `<repo>/.data/logs/` |
| Chromium/偏好/小球位置 | `<repo>/.data/desktop/userdata/`（打包态为 exe 同级 `userdata/`） |
| sidecar 状态 | `<数据库目录>/nowplaying.json` |

> 这里刻意**不用系统 AppData**：本机实测 `%APPDATA%`/`%LOCALAPPDATA%` 下的 Chromium profile
> 会让 Electron 在窗口创建前崩溃（0xC0000005），放在仓库/程序目录下则正常。

## 环境变量

唯一清单在仓库根目录的 [`packages/env/src/env.ts`](../../packages/env/src/env.ts)，用 `npm run env:list` 查看、`npm run env:check` 校验。

桌面端常用覆盖项：`EARSIDE_PORT`（默认 4318）、`EARSIDE_DB`、`EARSIDE_LOG_DIR`、`EARSIDE_WEB_DIR`、`EARSIDE_ROOT`、`EARSIDE_USER_DATA`；验证钩子：`EARSIDE_EXPANDED`、`EARSIDE_EXIT_AFTER_MS`、`EARSIDE_SHOT*`、`EARSIDE_TEST`。桌面端会固定 `LIVE / SMTC / 版本号`，这三项不要指望用环境变量改。

## 文件

```text
apps/desktop/
├─ build.mjs             # tsc -b → esbuild 打包服务端 → dist/server.mjs
├─ launch.mjs            # 启动 electron；处理 ELECTRON_RUN_AS_NODE 与沙箱崩溃重试
├─ src/main.mjs          # 主进程：小球 + 面板 + 托盘 + 热键 + 持久化
├─ src/orb.html          # 小球窗口（自绘 UI，拖动/点击走 IPC）
├─ src/server.mjs        # 内嵌服务：端口探测、附着或启动
├─ src/settings.mjs      # userData/settings.json
├─ src/preload.cjs       # contextBridge
├─ src/desktop.css       # 只注入面板窗口的样式（圆角、拖动区、面板撑满）
├─ assets/               # icon.png / icon.ico / tray.png
└─ dist/                 # 构建产物（git 忽略）
```

## 已知限制

- **低完整性级别（Low IL）下识别会失效**：Chromium 在禁用沙箱（`--no-sandbox`）时会把整个进程降到
  Low IL，此时 PowerShell 子进程既枚举不到 `cloudmusic.exe`，UIA 也读不到它的窗口标题。
  正常双击启动（沙箱可用）是 Medium IL，不受影响；`launch.mjs` 只在启动崩溃时才追加 `--no-sandbox`。
- 桌面客户端没有 songId，也没有时长/进度（SMTC 会话里是 0），识别结果需要搜索对齐。
- 浏览器里的平台只能靠窗口标题猜：SMTC 不给 URL，猜不出时按网易云处理并标「（推测）」。
- 客户端改版可能改窗口标题格式或窗口类名（仅在它没有 SMTC 会话时才会用到）。
- 「精彩评论」= 平台策展热评（约 15 条）+ 本地已索引评论按点赞排序（最多 500 条）；
  索引还没开始时只有平台那 15 条，跑过自动预热后会明显变多。
- 面板收起（网页端自带的紧凑模式）时窗口会自动缩高，但小球的位置不受影响。

## 下一步

- 打包成 exe（`@electron/packager`）与开机自启；
- 内置网易云网页播放器窗口（不装扩展也能拿精确 songId）；
- 面板紧凑态时自动缩小窗口；小球拖到屏幕上下边缘时的吸附。
