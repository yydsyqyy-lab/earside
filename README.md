# 侧耳 EarSide

> 在听歌的瞬间，知道 TA 是否在这首歌下面说过话。

侧耳是一个 **Windows 本地评论检索工具**：

- 读取当前正在播放的歌（Windows SMTC）；
- 抓取这首歌的网易云公开评论，建立本地 SQLite 索引；
- 按昵称检索「TA 是否在这首歌下面评论过」；
- 以 Electron 桌面挂件或浏览器页面的形式使用；
- 评论、用户、锁定关系只存在本机，不上传云端。

它解决的是平台没有提供的能力：**按昵称查当前歌曲的评论**。
让你知道某个人在哪首歌下面发过什么评论。目前只实现了获取网易云音乐歌曲的评论数据，其他平台能够识别，但没有评论数据。

---

## 目录

- [功能](#功能)
- [运行形态](#运行形态)
- [快速开始](#快速开始)
- [使用方式](#使用方式)
- [工作原理](#工作原理)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [配置](#配置)
- [常用命令](#常用命令)
- [数据与隐私](#数据与隐私)
- [已知限制](#已知限制)
- [开发](#开发)
- [Contributing](#contributing)
- [文档](#文档)
- [License](#license)

---

## 功能

| 功能                | 说明                                                       |
| ------------------- | ---------------------------------------------------------- |
| 随播识别            | 从 Windows SMTC 读取歌名、歌手、专辑、进度、播放状态、封面 |
| 浏览器播放识别      | 可选 MV3 扩展上报 `platform + songId`，不读取 Cookie       |
| 评论索引            | 当前歌曲的网易云公开评论写入本地 SQLite，可断点续抓        |
| 自动预热            | 从断点继续获取评论数据                                     |
| 获取更多 / 刷新最新 | 按设置继续抓取，或重新读取最新 3 页                        |
| 昵称检索            | 精确、前缀、模糊匹配；同名用户不自动合并                   |
| 锁定用户            | 按平台 userId 锁定 7 天，改名也能命中                      |
| 全部评论 / 精彩评论 | 直接浏览平台最新评论页和热评                               |
| 播放控制            | 对当前 SMTC 会话执行播放/暂停、上一首、下一首              |
| 桌面挂件            | 无边框面板 + 悬浮球 + 托盘 + 全局热键                      |
| 浏览器访问          | 桌面端启动后，浏览器打开 `localhost:4318` 使用同一套 UI    |
| 离线 demo           | `npm run web-demo` 使用本地虚构曲库，无需播放器/网络       |

> 侧耳**不播放音频**，也不提供在线播放地址；播放控制只是把命令转发给当前播放器，是否支持取决于播放器暴露的 SMTC 能力。

---

## 运行形态

| 形态       | 启动                               | 默认端口 | 默认数据库                           |
| ---------- | ---------------------------------- | -------: | ------------------------------------ |
| 实时网页端 | `npm run web`                      |     4317 | `.data/earside-live.db`              |
| 离线 demo  | `npm run web-demo`                 |     4317 | `.data/earside.db`                   |
| 桌面挂件   | `npm run desktop`                  |     4318 | `.data/earside-desktop.db`           |
| 打包版     | `dist/EarSide-win-x64/EarSide.exe` |     4318 | `<exe 同级>/data/earside-desktop.db` |

浏览器打开 `http://127.0.0.1:4318` 时，访问的是桌面端内嵌服务，和桌面窗口共享同一个数据库。

---

## 快速开始

### 直接使用

如果不想安装 Node，可从 Releases 下载 `EarSide-<version>-win-x64.zip`，解压后双击 `EarSide.exe`。目标机器不需要 Node、不需要源码。

### 环境要求

- Windows 10 / 11；
- Node.js **≥ 22.5**（使用内置 `node:sqlite`）；
- 实时模式需要能访问 `music.163.com` 公开接口；
- 桌面端需要下载 Electron 运行时。

### 安装

```bash
git clone <repository-url>
cd music-comments-search
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" --下载electron设置镜像地址
npm install
```

> 不要使用 `npm install --ignore-scripts`。Electron 的 `postinstall` 会下载桌面端二进制，跳过脚本会留下不完整的 `node_modules`。

### 桌面端

```bash
npm run desktop        # 构建 + 启动
npm run desktop:build  # 只构建
```

首次启动后：

- 屏幕边缘出现悬浮球；
- 单击展开面板；
- 托盘和 `Ctrl+Alt+F` 可显示/隐藏；
- 右上角提供收起/退出。

![alt text](image.png)

### 网页端

```bash
npm run web
```

打开：

```text
http://127.0.0.1:4317
```

![alt text](image-1.png)

### 离线 demo

```bash
npm run web-demo
```

使用本地虚构曲库，不访问真实平台，适合看界面和索引流程。

### 打包

```bash
npm run dist
```

产物在 `dist/`：

```text
EarSide-win-x64/                 免安装目录
EarSide-<version>-win-x64.zip   压缩包
EarSide-extension-<version>.zip 浏览器扩展
```

---

## 使用方式

1. 播放一首歌（网易云、QQ 音乐、酷狗或浏览器）；
2. 侧耳读取当前播放，自动对齐歌曲；
3. 等待索引，或点「获取更多 / 自动预热」；
4. 输入昵称，查 TA 是否在这首歌下面评论过；
5. 同名用户会列出候选，选择后可以锁定 TA 的平台 userId；
6. 锁定后即使改名，也能按 userId 命中已索引评论。

如果识别不到当前播放，可以点「手动指定」，粘贴：

```text
https://music.163.com/#/song?id=186016
```

或直接输入 songId。

---

## 工作原理

```text
Windows SMTC / 浏览器扩展
        │
        ▼
scripts/smtc-sidecar.ps1
        │  写 nowplaying-<db>.json
        ▼
本地 Node 服务
        │
        ├─ Resolver        歌曲对齐
        ├─ Warmer/Scheduler 预算、限速、断点
        ├─ Adapter         网易云公开评论
        ├─ IndexWriter     SQLite 写入
        └─ Matcher         昵称检索
        │
        ▼
SQLite + FTS5
        │
        ▼
React UI（Electron / 浏览器共用）
```

- 服务端只监听本机，使用随机 token 鉴权；
- 评论以 0.6 req/s 的速率抓取，避免触发平台风控；
- 桌面端和浏览器使用同一份前端，只是桌面端额外注入 `desktop.css` 和窗口控制。

---

## 技术栈

| 层         | 技术                                          |
| ---------- | --------------------------------------------- |
| 语言       | TypeScript、Node.js ≥ 22.5、ESM               |
| 服务端     | Node `http`、SSE、SQLite（WAL + FTS5）、Zod   |
| 前端       | React 18、手写 CSS、esbuild                   |
| 桌面       | Electron 38、preload、IPC                     |
| 播放识别   | PowerShell 5.1 + Windows SMTC + C# `Add-Type` |
| 浏览器扩展 | Manifest V3                                   |
| 打包       | esbuild + 便携 Electron 目录 + zip            |

---

## 项目结构

```text
apps/
├─ desktop/      Electron 主进程、preload、桌面样式、悬浮球
├─ web/          React UI、手写 CSS、esbuild 构建
├─ server/       HTTP/SSE、索引、调度、SQLite
└─ cli/          P0 手动验证 CLI

extensions/
└─ netease-web/  浏览器扩展（可选）

packages/
├─ protocol/     协议类型 + Zod schema
├─ core-models/  昵称归一化、匹配、覆盖率、页数
├─ adapters/     网易云/QQ/酷狗适配器 + demo 数据
└─ env/          环境变量唯一清单

scripts/         web 启动器、SMTC sidecar、打包、DB 工具
fixtures/        合成契约样本
docs/            接口说明、数据库设计、项目说明
```

---

## 配置

环境变量的唯一清单在：

```text
packages/env/src/env.ts
```

查看和校验：

```bash
npm run env:list
npm run env:check
```

项目**不会自动读取 `.env`**，在启动命令前设置进程环境变量即可：

```powershell
$env:EARSIDE_PORT = '4319'
$env:EARSIDE_DB = 'E:\tmp\earside.db'
npm run web
```

常用变量：

| 变量                             | 作用                 |
| -------------------------------- | -------------------- |
| `EARSIDE_PORT` / `EARSIDE_HOST`  | 端口 / 地址          |
| `EARSIDE_DB` / `EARSIDE_LOG_DIR` | 数据库 / 日志目录    |
| `EARSIDE_TOKEN`                  | 固定 API token       |
| `EARSIDE_LIVE` / `EARSIDE_SMTC`  | 实时模式 / SMTC 开关 |
| `EARSIDE_DEMO_SPEED`             | 离线 demo 倍速       |

抓取参数（每次请求条数、获取更多次数、抓取方向）存在 SQLite 的设置表里，通过「设置与诊断」修改。

---

## 常用命令

| 命令                    | 作用                        |
| ----------------------- | --------------------------- |
| `npm run web`           | 实时网页端（4317）          |
| `npm run web-demo`      | 离线 demo 网页端（4317）    |
| `npm run desktop`       | 构建 + 启动桌面挂件（4318） |
| `npm run desktop:build` | 只构建桌面端                |
| `npm run dist`          | 打包免安装目录 + 扩展 zip   |
| `npm run build`         | 编译服务端与 CLI            |
| `npm run build:web`     | 打包前端                    |
| `npm run typecheck`     | 服务端构建 + 前端类型检查   |
| `npm run env:check`     | 校验环境变量清单            |
| `npm run p0`            | P0 手动验证 CLI             |
| `npm run db -- stats`   | 查看数据库统计              |
| `npm run db -- backup`  | 备份数据库                  |
| `npm run reset`         | 重置离线 demo 库            |

当前项目**不包含自动化测试**；改动后请执行 `npm run typecheck`、`npm run env:check` 和手动回归。

---

## 数据与隐私

- 只读取公开评论，不登录、不保存 Cookie；
- 评论、用户、锁定关系只存在本机 SQLite；
- 服务默认只监听 `127.0.0.1`；
- 浏览器访问使用本地 token，不经过远端；
- 不提供云同步、导出他人身份或跨平台关联。

---

## 已知限制

- 仅支持 Windows；SMTC 和 sidecar 都是 Windows 实现；
- 网易云接口是非官方 Web 接口，字段和风控可能变化；
- QQ 音乐 / 酷狗目前只有占位适配器；
- 不播放音频，只控制当前 SMTC 会话；
- 评论抓取限速 0.6 req/s，全量索引可能很慢；
- 昵称改名后，已索引评论的昵称索引需要刷新/重建；
- 无数据库迁移，schema 版本不匹配会清库重建；
- 无自动化测试；
- 浏览器和桌面端的 localStorage 不共享。

---

## 开发

```bash
npm install
npm run web-demo        # 不依赖真实平台
npm run typecheck
npm run env:check
npm run p0
```

修改 UI 后：

```bash
npm run build:web
npm run desktop
```

`npm run desktop` 只在 `apps/web/dist` 缺失时构建前端；改过 UI 后必须显式 `build:web`。

## Contributing

欢迎 Issue 和 PR，但请先确认：

- 目标平台是 Windows；
- 不引入登录态、Cookie 或平台私有写接口；
- 不提交数据库、日志、打包产物；
- 提交前执行：

```bash
npm run typecheck
npm run env:check
npm run p0
```

当前没有自动化测试，涉及数据库/索引/检索的改动请附手动验证步骤。

---

## 文档

- [项目说明](docs/项目说明.md)：项目全貌、架构、模块、源码阅读与二次开发
- [接口说明](docs/接口说明.md)：HTTP / SSE 端点、鉴权、请求与响应
- [数据库设计](docs/数据库设计.md)：表结构、索引、事务、清理与迁移

---

## License

本项目暂未附带 `LICENSE` 文件。在补充许可证前，默认保留所有权利。

如果你计划公开发布，建议先选择并添加许可证（例如 MIT 或 Apache-2.0），再上传仓库。
