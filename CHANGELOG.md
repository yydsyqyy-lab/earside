# Changelog

本项目采用 [Semantic Versioning](https://semver.org/lang/zh-CN/) 的轻量变体；demo 阶段用 `-demo` 后缀标记，例如 `v0.3.1-demo`。

## [1.5.3-desktop] - 2026-12-08

顶部信息架构去重：删掉重复的页面级品牌、“LIVE”模式标签与“实时索引已连接”长文案，把桌面窗口控制并入面板 chrome。

### Added

- **SMTC 播放控制**：面板新增播放/暂停、上一首、下一首；sidecar 按当前 winner 的 `Controls`
  调用 `TryPlayAsync` / `TryPauseAsync` / `TrySkipNextAsync` / `TrySkipPreviousAsync`，
  不支持的能力自动禁用。控制命令走 `control-<db>.json`，不新增进程、端口或依赖。
- **播放控制 API**：`POST /api/v1/nowplaying/control`，`action` 为 `play` / `pause` / `toggle` / `next` / `previous`；
  `NowPlaying.controls` 暴露 `canPlay` / `canPause` / `canNext` / `canPrevious`。
- **环境变量清单收敛**：新增 `packages/env/src/env.ts`，集中声明全部 `EARSIDE_*` 的名称、默认值、
  读取位置、作用域与生效状态（active / unused / dead / doc-only）；服务端 `config.ts` 改为从清单读取。
  新增 `npm run env:list` / `npm run env:check`，后者会扫描源码，阻止清单之外的环境变量混入。
  新增当前播放歌曲的songId显示。连接器直出的 songId 优先；否则回填已解析曲目的平台 ID，供诊断页查看。

### Changed

- **单一品牌**：移除页面级 `.page-head`（第二处「侧耳」）及其品牌、`LIVE / DEMO` 胶囊、隐私说明；
  品牌只保留在面板 chrome。桌面端同时隐藏页脚，版本 / 模式在「设置与诊断」中查看。
- **单一连接状态**：面板 chrome 的健康状态改为只显示 6px 薄荷点（带 tooltip / aria-label）；
  连接中断时显示 `重连中…`（琥珀色呼吸），首次连接显示 `连接中…`。诊断页新增「事件流」一行。
- **模式不再常驻主界面**：真实 / 演示模式通过曲目行的平台标签、演示曲目栏和诊断页表达。
- **曲目状态去噪**：`已对齐` 默认隐藏，只显示 `手动指定 / 对齐中 / 未对齐`。
- **桌面窗口**：窗口收起 / 退出按钮并入面板 chrome 右侧（预留 58px）；面板 chrome 支持拖动
  （preload 通过 IPC 移动窗口，避免 `-webkit-app-region` 在 no-drag 父级下失效）；
  桌面端 `stage` 留白收到 8px，面板占满窗口。
- **页脚文案**：浏览器端「她/他说...」改为「只读公开评论 · 数据只留本机」。

### Removed

- **测试集**：删除 `apps/server/test/`、`apps/server/tsconfig.test.json` 与 `npm test`；不再维护单元/集成测试。
- **旧 Web 启动命令**：`scripts/demo.mjs` 重命名为 `scripts/web.mjs`，`npm run demo` / `demo:live` 改为
  `npm run web-demo`（离线）/ `npm run web`（实时）；`dist-test/` 从 `.gitignore` 移除。

### Fixed

- **检索建议区溢出与误导**：空输入时只保留最多 4 个「最近」记录，不再展示「已索引」昵称列表；
  输入时「匹配」胶囊支持换行，不再被横向裁切；已检索到结果时不再显示
  「没有以该前缀开头的已索引昵称」。
- **浏览器 localhost 不显示封面**：SMTC 封面改为 `/cover/<sha256>.jpg` 相对路径，由页面按当前 origin 解析，
  不再因 `localhost` 与 `127.0.0.1` 不同源被 CSP `img-src 'self'` 拦截；
  桌面悬浮球（`file://`）在主进程里把相对路径补成绝对地址。
- **桌面端版本号硬编码**：`apps/desktop/src/main.mjs` 原本写死 `1.5.1-desktop`，导致内嵌服务页脚与托盘版本落后；
  改为 `app.getVersion()`，跟随 `apps/desktop/package.json`。
- **覆盖率总数矛盾**：当平台总数小于本地已索引（如 851 / 833）时，胶囊改用 `max(total, indexed)`，
  不再出现 851/833 却 100% 的割裂。

## [1.5.2-desktop] - 2026-12-08

UI / UX 迭代：解决中文微字号疲劳、压缩搜索视图顶部空间、补齐检索 / 锁定 / 复制 / 诊断的桌面交互闭环。

### Added

- **昵称检索键盘流**：`SearchBar` 支持 ↑ / ↓ 在建议胶囊间移动、Enter 填入检索，符合 combobox 语义；
  空查询时也展示「已索引」昵称，并新增本机「最近检索」（最多 8 条、30 天过期、可清除）。
- **评论快捷操作**：`Results` 与 `AllComments` 共用 `CommentCard`，每条评论可复制正文、
  以昵称检索、锁定 / 解除锁定；「全部 / 精彩评论」里锁定用户会直接切回检索查看此人。
- **诊断抓取预设**：低调（30×2）/ 均衡（100×3）/ 深度（100×10），点击即保存并高亮当前档；
  新增「清除检索历史」。
- **手动指定防呆**：名称输入 600ms 防抖联想候选，点候选直接选歌；多个候选时不再盲选第一条。
- **黑胶细节**：封面外圈高光、中心孔与播放光环；面板环境光随平台色（混金）变化。

### Changed

- **字号阶梯**：全站移除 8–10px 中文文本，可见微标签最低 11px；评论正文 12.5px（宽屏 13px）/ 1.62，
  主按钮 12px；`--muted-2` 提亮到 `#7f8899`，小字对比度从 3.56–3.80 提升到 4.88–5.20。
- **覆盖率单行化**：三行 ~100px 卡片改为 32–34px 胶囊，页数 / 时间范围 / 暂停原因点击展开；
  「最后更新」改用真实相对时间，不再恒显示「刚刚」。
- **扫描进度并入 footer**：取消独立 `.scan-strip`，改为 footer 顶部 2px 流光；扫描期间主按钮原位变取消键，
  消除列表高度跳动。
- **诊断抽屉 Modal 化**：新增毛玻璃遮罩、点击外部关闭、`aria-modal`、焦点陷阱与关闭后焦点归还。
- **Esc 分级**：诊断 → 手动指定 → 清空搜索（仅搜索框聚焦时）→ 收起面板；并加中文输入法 `isComposing` 防护。
- **视图切换回顶**：切换全部 / 精彩 / 检索或改查询后列表回到顶部。
- **按钮文案**：`更新最新评论` → `刷新最新`，为扫描取消键留出宽度。

### Fixed

- **锁定未入库用户失败**：`lockUser` 在 `platform_user` 缺失时先 upsert，从「精彩评论」锁定任意用户不再报错；
  文案明确“仅匹配已索引评论”。
- **手动选 QQ 音乐歌曲 accent 恒为网易云红**：改为按平台取 `#31c27c` / `#e05a5a`。
- **操作区触屏不可见**：去掉 `opacity: 0`，改为常驻低饱和色 + hover / focus 提亮，不再用透明度压对比度。
- **失效样式**：删除 `.panel--main` 死高度规则、未定义的 `--muted-3` 引用与旧 `.scan-strip`。
- **键盘焦点**：新增全局 `:focus-visible` 金色焦点环。

### 验证

- `npm run typecheck`、`npm run build:web`、`npm test`（54 项）通过；
- 新增服务端用例：锁定一个从未索引过的用户 → 成功，解除锁定 → 成功。

## [1.5.1-desktop] - 2026-12-07

修复网易云歌曲搜索返回加密响应导致一直提示「平台搜索无结果，可能已下架」、只能手动指定歌曲的问题。

### Fixed

- **网易云搜索主接口切换与降级**：`NeteaseAdapter.searchTracks` 改用 `/api/cloudsearch/pc` 作为主接口，
  仅当主接口发生降级（`ADAPTER_DEGRADED`）时再回退 `/api/search/get/web`；`live.ts` 的 1.5s 搜索节流
  同时覆盖 `/api/cloudsearch/`。
- **拦截搜索密文响应**：`parseNeteaseSearch` 遇到 `{ code: 200, abroad: true, result: "<hex>" }`
  等字符串密文时显式抛出 `ADAPTER_DEGRADED`，避免被当成空数组进而误报「歌曲已下架」。
- **错误提示与诊断日志**：`Resolver.resolveInner` 保留接口异常原始原因，`EarSideApp.handleTrackChange`
  在 `not_found` / `candidates` 时记录 `track.unresolved` 精简日志以便排查。
- Chrome/视频会话抢占仲裁 winner，导致真正在播的音乐不显示。
- 手动指定歌曲的随播信息没有封面。
- 手动输入只接受链接/songId，无法按歌手、歌名找到歌曲。
- 手动指定时把歌名/歌手填在下方两个输入框会被当成空输入，直接提示「请粘贴链接 / ID」。
  现在顶部输入框为空时，会用这两个框拼成查询词去搜索。

### Changed

- **运行 UI 版本号联动**：页脚与「设置与诊断」抽屉标题改为读取 `/api/v1/bootstrap` 返回的
  `version`（`1.5.1-desktop`），不再写死旧版本号。
- **SMTC 判定顺序前移**：sidecar 采集时逐条判定音乐（Chrome / 浏览器 Artist 为空 /
  桌面 `PlaybackType=Video` 都算非音乐），只有音乐会话参与仲裁；winner 必然是音乐。
- **浏览器识别补齐**：360 安全/极速、QQ、搜狗、UC、猎豹、2345、百度、傲游、世界之窗、
  华为、夸克、Chromium、Arc；Chrome 只认精确 basename，不误伤 `360chrome.exe`。
- **非音乐帧静默忽略**：不 emit `track/progress`，不改变随播区显示；只有完全无会话才显示
  「未检测到正在播放」。

### Added

- **手动指定支持歌手/歌名搜索**：`GET /api/v1/tracks/search`；弹窗里点「开始索引」先搜索，
  命中后展示歌曲信息并直接开始抓评论；链接 / songId 路径保持不变。
- **手动指定封面**：解析网易云 `al.picUrl`，通过 `TrackCandidate.coverUrl` /
  `SelectTrackSchema.coverUrl` 写入 `nowPlaying.coverUrl` 与 `track.cover_url`；
  外链方案，不写 `covers/`，与 SMTC 本地封面互不干扰。
- **同名同歌手按评论总数选择**：共享 `orderDuplicatesByCommentTotal`，手动搜索与 SMTC
  自动识别都生效；新增 `CommentAdapter.commentTotal()`（网易云复用评论总数缓存）。
- 新增测试：Chrome/视频/IGNORED_SOURCE 静默忽略、浏览器精确匹配、同名去重、
  搜索接口、封面透传；共 54 个测试。

## [1.5.0-desktop] - 2026-12-05

评论获取模型收敛：把「抓取进度」和「本次动作」拆开，并让抓取跟随播放生命周期。

### Changed

- **断点迁到 `track_progress`**：一首歌一行，`newest_before` / `oldest_offset` 两个方向各一个游标。
  切换方向不再新建任务，两个断点互不覆盖。
- **「任务」改为内存 Action**：`scan_job` 表删除；取消/切歌/退出不会再留下"旧任务"，也不需要启动复活逻辑。
- **预算改为请求次数**：`获取更多` 就是追加 N 次请求；不再有 `target_comments × pageSize` 换算。
- **oldest 续跑用显式 offset**：中途调大/调小 `fetchPageSize` 不再跳段或重复。
- **评论与游标同一事务**：`IndexWriter.writePage` 内同时写评论与 `track_progress`，断点 == 已完整入库的最后一页。
- **`/api/v1/scans` 移除 `hot` 模式**（精彩评论不入库，hot 任务在实时模式从未触发）。
- **首抓改为全量**：识别到歌后直接抓到底（与「自动预热」同一个动作），可随时取消；不再固定 10 次请求。
- **切回自动续抓**：切回一首没抓完的歌时自动继续，不需要用户手点「自动预热」。

### Added

- **INDEX COVERAGE 显示评论时间范围**：`track_progress.posted_from/posted_to` 存"已入库评论"的
  `posted_at` MIN/MAX，在动作终态 / 刷新结束 / 启动恢复 / prune 后重算；抓取进行中不变化，
  首次抓取完成后才出现。
- **播放结束联动**：sidecar 透出 `PlaybackStatus`；`Stopped`/`Closed` 或"暂停且已到末尾"时，
  自动取消当前歌曲剩余抓取（断点已落库）。
- **切歌联动**：切歌 / 会话消失时取消上一首的所有抓取动作，不再阻塞新歌。
- `ScanJobView.trigger`（`auto` / `user`）：自动抓取完成时不弹「扫描完成」toast。
- 新增测试：方向切换保留双断点、oldest 改 pageSize 续跑、取消整首歌、schema 重置、
  评论时间范围快照、自动全量续抓。

### Breaking

- **升级会重置本地数据库**：`PRAGMA user_version` 不是 3（或 `track_progress` 缺列）时清空所有表并重建
  （评论、曲目、别名、设置全部丢失）。升级前请 `npm run db -- backup`；回滚到 1.4.9 需要同时还原备份库。
- `GET /api/v1/scans/{id}` 的 id 改为进程内自增；重启后旧 id 返回 404（前端只在动作进行中使用）。

## [1.4.9-desktop] - 2026-12-04

修复「已经显示抓完，但更早的评论没入库、昵称检索搜不到」。

### Fixed

- **不再按平台 `total` 提前判饱和**：`total` 是「客户端可见评论数」，公开分页接口实际能翻到的
  范围可能更宽（会返回已删/审核中/客户端不计数条目）。旧逻辑在 `indexed >= total` 时就停任务，
  导致更早的评论永远抓不到（实测《备胎日记》停在 15,545 条，2019 年的评论全部缺失）。
  现在只有 feed 的 `hasMore=false` 才算抓完。
- **删除按 total 截断写入**：不再用 `remaining = total - indexed` 截断新评论。
- **末尾空页不再误判限流**：接口在评论区末尾返回「0 条 + hasMore=false」，
  旧逻辑把它当反爬并冷却平台 5 分钟；现在直接判定 `feedEnd`。
  时间洞（0 条 + hasMore=true）会把 `cursorBefore` 往前挪 1 天再试，连续 2 次才暂停平台。
- **全量/自动预热不受预算限制**：deep 任务一直翻到 feed 末尾；quick 仍按预算停。
- **`scan_job.feed_end` 持久化**：重启后按它还原 `saturated`，不再用 `indexed >= total` 推导；
  旧任务默认 0，会被允许继续补抓。

### Verified

《备胎日记》songId 1358765446：已抓 15,545 → **18,095** 条；2019-04-14 的热评
（昵称 `翠花卜太脆`）已入库，昵称检索 **34 命中**；任务以 `feedEnd=true` 正常结束，重启后状态保持。

## [1.4.8-desktop] - 2026-12-04

修复「取消后不能再获取评论」「请求次数不生效」「进度页数不随条数变」。

### Fixed

- **取消后任务卡在 queued（p0）**：两处叠加导致任务永远不执行——
  `runtime()` 复用运行时对象时没清 `cancelRequested`，`runJob()` 收尾又会把刚重新入队的任务
  从队列里删掉。现在复用运行时对象会重置取消标记，收尾只在任务没被重新入队时才从队列移除。
- **取消后预算不回收**：取消时把 `targetComments` 收回到已抓条数，目标不再虚高；
  下次点「获取更多」按新预算重新累加。
- **「获取更多 · 请求次数」不生效**：诊断抽屉直接调 `api.settings`，没回写 `useEarSide` 的全局设置，
  App 按钮/toast 仍用旧值。现在抽屉保存统一走 `updateSettings`，全局只有一份设置。
- **自动预热进度页数不随每页条数变**：UI 之前混用 `pagesDone`（请求次数）和 `maxPages`（按条数算的页数）。
  现在 `ScanJobView` 暴露 `targetComments`，进度统一用 `pageCount(scanned, pageSize)` 派生，
  改条数后立即重算，与诊断页口径一致。

### Added

- `pageCount(comments, pageSize)` 工具函数（`@earside/core-models`）。
- 调度器回归测试：取消后再次「获取更多」必须能继续抓取；取消后预算收回。
- 页数换算单测：1500 条在 100/50/20 条每页下分别为 15/30/75 页。

## [1.4.7-desktop] - 2026-12-04

评论抓取改用时间游标，页数按当前每页条数实时换算。

### Changed

- **newest 方向改用 `beforeTime` 时间游标**：第一页从当前时间往回，之后用上一页最旧一条的 `time`
  继续翻，翻页不再依赖 offset，消除"空洞页"与页间重叠；oldest 方向仍用 offset 尾部（`beforeTime=0`）。
- **抓取预算改为"评论条数"**（`scan_job.target_comments`）：调度按条数停，不再按页数停；
  每页条数随时可用设置里的值，改条数不影响已抓进度。
- **页数只作展示**：`IndexStatus.pagesDone / pagesPlanned` 按"已抓条数 / 当前每页条数"实时计算，
  改条数后立即重算（例如 1500 条：100 条/页显示 15 页，50 条/页显示 30 页）。
- **删除 `Settings.morePageSize`**：所有抓取统一用 `fetchPageSize`；
  「获取更多」= 请求次数（`moreRequests`）× `fetchPageSize` 条。
- 修复"已获取前 N 页（最多 N × 100 条）"里写死 100 的问题，改为按实际条数与当前每页条数展示。

### Notes

- 旧任务启动时一次性迁移：用旧 `page_size` 把剩余页数折成 `target_comments`（`migrated.target_comments` 标记）。
- 任务断点新增 `cursor_before`（newest 的时间游标）。

## [1.4.6-desktop] - 2026-12-04

修复「抓取任务全部失败、昵称检索查不到评论」。

### Fixed

- **写库失败（`unable to open database file`）**：SQLite 的临时表/排序/FTS 合并默认落在系统临时目录，
  受限账户（低完整性级别、沙箱、只读 `%TEMP%`）下会打不开临时文件，整个事务失败。
  连接增加 `PRAGMA temp_store = MEMORY`，临时数据全部放内存。
- **退出时的落库竞争**：`app.stop()` 现在会 `await scheduler.stop()`，等正在写的那一页收尾再关数据库；
  `Store` 增加 `closed` 标记和 `StoreClosedError`，关闭后的写不再表现为 SQLite 的 CANTOPEN。
- **失败任务变死状态**：数据库关闭导致的写失败现在把任务标成 `paused`（不是 `failed`）；
  启动时自动把 `failed + INTERNAL + pages_done=0` 的任务复活为 `paused`；
  `warmer.onTrack` 在「一条都没抓到」时也会自动重试，不再因为一个失败任务永远不索引。

## [1.4.5-desktop] - 2026-12-04

修复面板高度错位，设置页标题固定，抓取方向真正生效。

### Added

- 抓取方向落地：调度器把方向传给适配器，`oldest` 时 `offset = max(0, total - page × pageSize)`，
  从最旧的评论开始往回收；平台返回空洞（旧评论区常见）时自动退一页重试，连续 3 次才暂停任务。
- `scan_job` 增加 `direction` 列（老库自动补列）；方向切换且已有进度时另开新任务，避免 cursor 混用。

### Fixed

- 面板收起后再展开，出现"内容紧凑、窗口却是展开高度"：面板显示后主动请求渲染层重报高度，
  不可见时收到的测量值先缓存、显示后补应用；页面重新可见/获得焦点时也会补报。
- 「设置与诊断」抽屉标题不再随内容滚动：抽屉改为「头部固定 + 内容区滚动」两段式。

## [1.4.4-desktop] - 2026-12-04

底部抓取按钮改为按设置抓取，抽屉改名并新增参数。

### Added

- 「+10 页」→ **「获取更多」**：按设置抓取（每次请求条数 × 请求次数，默认 50 × 1，
  范围 20–100 × 1–20），提示语会算出本次大约抓多少条。
- 设置与诊断抽屉新增：获取更多 · 每次请求条数、请求次数、抓取方向（最新优先/最早优先，
  **目前只保存设置，抓取逻辑后续接入**，界面标注「暂未生效」）。
- 抓取任务支持按任务覆盖每页条数（`scan_job.page_size`），任务运行中再点「获取更多」
  也能接上新的条数与页数（调度器每页重新读一次任务）。

### Changed

- 抽屉标题「诊断与性能」→ **「设置与诊断」**（按钮提示、aria-label、标题一致）。

## [1.4.3-desktop] - 2026-12-04

打包分发：一条命令产出免安装包和浏览器扩展压缩包。

### Added

- `npm run dist`：构建服务端 / 前端 / 内嵌服务端 → 复制 Electron 运行时 → 组装 resources →
  压缩扩展 → 压缩免安装目录。产物在 `dist/`：
  - `EarSide-<version>-win-x64.zip`（免安装目录，解压即用）
  - `EarSide-extension-<version>.zip`（扩展，解压后「加载解压缩的扩展」）
- 打包态主进程分支（`app.isPackaged`）：资源根目录取 `resourcesPath`，
  数据库放 exe 同级 `data/`，sidecar 由主进程自己拉起（没有 Node 也没有 launch.mjs），
  重复启动时先探 `/health` 直接附着。
- 扩展压缩包附带 `安装说明.txt`。

### Notes

- 产物统一用 ASCII 文件名：`fs.cpSync` 在目标路径含中文时会崩溃，中文 exe 名也易乱码。
- 用 robocopy 复制 Electron 运行时、手写 zip 条目（正斜杠），绕开 `cpSync`/`Compress-Archive` 的坑。

## [1.4.2-desktop] - 2026-12-04

悬浮球显示当前歌曲封面。

### Added

- 小球两态：没有歌曲信息时保持原来的渐变球 + 波形；有歌时显示圆形封面。
- 播放时封面旋转（14 秒一圈），暂停时停在当前角度，恢复播放继续转。
- 主进程每秒轮询 `/api/v1/now-playing`（带 token），只把 `title / artist / playing / coverUrl`
  推给小球窗口（值没变不重复发）；封面加载失败自动回到默认球。

## [1.4.1-desktop] - 2026-12-04

收敛播放信息的来源：**元数据只认 SMTC，扩展只补平台与 songId**。

### Changed

- `CompositeNowPlayingSource` 不再整条采用扩展上报：歌名/歌手/专辑/时长/进度/播放状态/封面
  全部来自 SMTC，扩展只提供 `platform + platformTrackId`；
  只有 SMTC 完全没有曲目时，才退回扩展上报的内容。
- 扩展 `content.js` 上报瘦身：不再发送 `album / durationMs / positionMs / coverUrl`，
  只保留 `platform / platformTrackId / title / artist / playing`（后两者仅作兜底）。
- 自动选定放宽：标题精确相等、且**输入歌手是候选歌手的子集**时也直接选定
  （优先取歌手最少的候选）。例如客户端给 `SawanoHiroyuki[nZk]`，
  网易云候选是 `SawanoHiroyuki[nZk] / 瑞葵(mizuki)`，不再弹候选列表。

### Fixed

- 浏览器播放时封面不旋转：原因是扩展上报的 `playing` 覆盖了 SMTC 的播放状态，
  页面一暂停/切后台/上报间隔变大，UI 就变成暂停态。现在播放状态统一取 SMTC。

## [1.4.0-desktop] - 2026-12-04

播放信息以「此刻真正在播的那条会话」为准，并补上封面与来源平台。

### Added

- **多会话仲裁**：按 `PlaybackStatus` + 最近内容变化选出赢家，2 秒粘性防抖；
  全部暂停时保留最后一条并标 `playing=false`。
- **封面**：sidecar 读 SMTC `Thumbnail` → 内容 SHA256 → LRU(5) → WPF 解码 ≤256px →
  `.data/covers/<sha256>.jpg`，服务端新增 `GET /cover/<sha256>.jpg`（强缓存 + 目录穿越防护）。
- **平台标记**：`netease / qqmusic / kugou`，桌面端按 appId 判定，浏览器按窗口标题推断，
  推断不出时按网易云解析并在 UI 标注「（推测）」。
- **酷狗占位适配器**：`PLATFORMS` 增加 `kugou`，未实现平台调用时给出「暂不支持」而不是崩掉。

### Changed

- **网易云客户端改为读 SMTC 会话**（实测客户端会注册会话，含标题/歌手/播放状态/封面），
  窗口标题降为兜底（没有会话或标题为空时）。
- **浏览器音乐门槛**：浏览器会话 `Artist` 为空（抖音/ B 站等）→ 判非音乐，整条会话丢弃。
- **非浏览器来源短路扩展**：桌面播放器在播时不再等连接器 30 秒 TTL，切歌立刻生效；
  桌面来源只是暂停时仍让位给正在播放的网页端。

### Notes

- QQ 音乐 / 酷狗只保留架构位置，本版不实现评论接口。

## [1.3.1-desktop] - 2026-12-04

修复网页端识别回归；搜索对齐不再强迫用户手动选版本。

### Added

- 曲目自动选定（`apps/server/src/resolver/match.ts`）：
  - A 档「歌名 + 歌手都精确相等」直接选中，**桌面端没有时长也能命中**；
  - B 档「分数 ≥ 0.72 且领先第二名 ≥ 0.12」直接选中；
  - 只有真分不出来（C 档）才把候选交回给用户；
  - 新增版本标记（Live / Remaster / Original Version / 伴奏 / 翻唱 …）与歌手不匹配的降权规则，
    同名多版本时优先原版。
- 弱 alias（只按歌名 + 歌手）：用户手动选过一次后，下次同一首歌直接命中，不再重复搜索/选择。

### Changed

- 识别优先级改回「**正在播放的浏览器会话 > 网易云客户端窗口标题 > 其它会话**」：
  客户端标题没有播放状态，优先它会压掉正在播放的网页端（上一轮的回归原因）。
- 浏览器扩展改为**多端口广播**：定期探测 4317 / 4318，把播放信息同时上报给所有在跑的服务；
  某个端口 401 只重配该端口，网络失败只摘除该端口。

### Notes

- 网页端（4317）与桌面端（4318）继续使用各自的数据库与状态文件，互不覆盖。

## [1.3.0-desktop] - 2026-12-03

桌面端与网页端彻底拆开；修复桌面客户端识别；评论抓取加反爬保护；诊断页精简并新增抓取参数。

### Changed

- **桌面端独立端口与数据库**：桌面端固定 `4318` + `.data/earside-desktop.db`，网页端保持 `4317` + `.data/earside-live.db`，
  两者可同时运行、互不写入对方的库，也不会互相附着或关闭。
- **SMTC sidecar 交给启动器拉起**：Electron 在禁用沙箱时会把自己降成 Low 完整性级别，子进程读不到网易云客户端的
  窗口；改由 `launch.mjs`（普通权限）启动 sidecar，服务端只读状态文件。桌面客户端识别恢复正常。
- 识别优先级调整为「网易云客户端窗口标题 > 正在播放的浏览器会话 > 其它会话」，
  浏览器里的音乐网页仍由扩展连接器优先接管。
- 浏览器扩展配对时自动尝试 `4317` 与 `4318`，不用再手动改端口。
- 诊断抽屉去掉「性能埋点 P50/P95」整块面板，以及前端的 metrics 轮询/上报代码。
- 新增「每次请求评论条数」设置（20–100，默认 100），在诊断抽屉里修改，立即影响抓取调度。

### Removed

- 面板底部的「在平台打开」入口（连同 `platformSearchUrl`）。

### Fixed

- 评论抓取遇到「还有 total 但这一页返回 0 条」时不再直接判定结束：
  第一次空页跳页探测，连续两页空则暂停平台 5 分钟并给出 `RATE_LIMITED`，避免越抓越空、把 IP 拉黑。

## [1.2.2-desktop] - 2026-12-03

挂件体验补齐：紧凑态窗口自动缩高、桌面端窗口操作按钮；精彩评论不再是固定 15 条。

### Added

- 桌面端窗口操作按钮（右上角，preload 注入，不动 `apps/web`）：收起为小球、退出侧耳。
- 面板进入网页端自带的紧凑态时，窗口高度自动缩到内容高度；展开时还原成用户设置的展开高度。
  紧凑态高度不会写进 `settings.json`，不会覆盖展开尺寸。

### Changed

- 「精彩评论」改为聚合视图：平台策展热评（网易云固定约 15 条）+ 本地已索引评论按点赞排序补齐（最多 500 条），
  支持「加载更多」，结果缓存 3 分钟；平台接口失败（限流/风控）时只用本地部分，不再整个标签报错。

## [1.2.1-desktop] - 2026-12-03

挂件改成「小球 + 面板」两态；补上一直缺的**网易云桌面客户端识别**。

### Added

- 挂件默认以 72px 小球贴在屏幕左右边缘（默认右侧居中），拖动后自动吸边；
- 单击小球展开面板，再次单击收起；面板从球所在的那一侧展开，位置会被记住；
- 面板被拖出屏幕（可见面积 < 55%）时自动收起成小球，并把小球放到对应边缘；
- 托盘菜单新增「展开面板 / 收起为小球」；全局热键改为一键切换两态；
- **网易云 PC 客户端识别**：客户端 3.x 关闭了 `MediaSessionService`，SMTC 永远看不到它，
  但主窗口（类名 `OrpheusBrowserHost`）标题就是「歌名 - 歌手」，sidecar 用 UI Automation
  只读窗口标题，按同一套搜索对齐流程入库。

### Changed

- 连接器优先级修正：扩展「在线但在暂停」时不再无条件压住兜底源；
  当兜底源（桌面客户端/SMTC）正在播放**另一首**歌时让位，否则保持扩展的精确 songId。
- `406`（公开接口「操作频繁，请稍候再试」）纳入统一错误码，映射 `RATE_LIMITED`，冷却 20 分钟。

### Fixed

- sidecar 里 `$cloudTitle` 与 `Get-CloudMusicTitle` 的脚本作用域缓存变量同名，
  缓存分支会把刚置空的值原样返回，导致桌面客户端识别时好时坏。
- sidecar 不再在运行时编译 C#（`Add-Type -Path` 需要写 `%TEMP%`，受限会话下会被拒），
  改用系统自带的 UIAutomation 程序集。

## [1.2.0-desktop] - 2026-12-03

桌面挂件第一版：窗口里跑的就是同一套前端与同一个本地服务，不是打开网页端的快捷方式。

### Added

- `apps/desktop`：Electron 38 桌面壳，无边框置顶小窗（默认 420×720，可拖拽/缩放，不占任务栏）。
- 内嵌本地服务：主进程内 `createApp()` 启动 `@earside/server`（esbuild 打包 `dist/server.mjs`），
  挂件加载 `http://127.0.0.1:4317/`，与网页端共用同一份前端、API 与 SSE。
- 托盘菜单：显示/隐藏、置顶、失焦半透明、不透明度、重新加载、开发者工具、打开数据库/日志、退出。
- 全局热键 `Ctrl+Alt+F`（占用时自动退到备用组合）；位置/尺寸/透明度/置顶状态持久化。
- 端口探测：已有侧耳在 4317 时**附着**而不是重复启动服务；端口冲突时顺延。

### Changed

- `apps/server` 配置新增可选 `root` / `version` 覆盖（`EARSIDE_ROOT` / `EARSIDE_VERSION`），供桌面端打包与版本展示使用；
  网页端行为不变。
- 根 `package.json` 纳入 `apps/desktop` workspace，新增 `npm run desktop` / `npm run desktop:build`。

### Notes

- Chromium 配置目录固定在仓库 `.data/desktop/userdata`（打包态为 exe 同级 `userdata`）：
  本机实测系统 AppData 下的 profile 会导致 Electron 在窗口创建前崩溃。
- 启动脚本会自动清理 `ELECTRON_RUN_AS_NODE`，并在受限会话下自动追加 `--no-sandbox` 重试。

## [1.1.0-web] - 2026-12-03

初始 1000 条 + 手动自动预热。

### Changed

- 识别歌曲后只抓前 10 页（最多 1000 条），不再自动全量。
- 新增「自动预热」：从已有 scan_job/cursor 续跑，按评论 ID 去重。
- 恢复「+10 页」按钮：在已有进度上追加 10 页。
- 删除「深度扫描 80 页」按钮；`/api/v1/scans` 保留给测试/内部使用。
- 歌手后的平台标签只显示音乐播放器（网易云音乐 / QQ 音乐），不再显示浏览器/网页/扩展。
- 初始/自动预热任务共用 total 去重边界，+10 不会写超平台 total。

## [1.0.0-web] - 2026-12-03

网页端 1.0：播放状态稳定化、封面、扩展心跳。

### Added

- 歌曲封面圆形显示，播放时持续旋转；图片保持常驻，只切换 `animation-play-state`。
- 扩展后台 15s 心跳 + alarms 保活，降低后台标签页节流导致的连接器断连。
- 扩展弹窗/hello 诊断与 connector 日志。

### Changed

- 连接器超时 10s → 30s，减少 SMTC 回退造成的动画抖动。
- `playing` 增加 1.5s 滞回：开播立即响应，暂停持续 1.5s 才切换。
- 动态条改为常驻 DOM + 不同周期/相位动画，只用 `animation-play-state` 启停，不再重启动画。
- 封面心跳缺少封面时保留上一帧，避免图片反复卸载/重载。

## [0.3.6-demo] - 2026-12-02

封面与扩展诊断（本地修改，未部署）。

### Added

- 歌名模块支持方形封面图：扩展上报 `coverUrl` 后显示圆形专辑封面，播放时旋转；加载失败退回首字封面。
- 扩展 action 弹窗：配对状态、最近上报、页面脚本是否注入、错误信息。
- content script 启动时发送 `earside.hello`，区分“扩展没加载/页面没注入/没有 songId”。
- 服务端记录 `connector.pair` / `connector.report` 日志，便于排查。

### Fixed

- `--load-extension` 在新版 Chrome/Edge 正式版会被忽略；文档改为必须走扩展管理页手动加载，加载后刷新网易云页面。
- 封面图 CSP 已允许 `*.music.126.net`，图片使用 `no-referrer`，失败自动退回文字封面。

## [0.3.5-demo] - 2026-12-02

网易云网页扩展 + 连接器（本地修改，未部署）。

### Added

- `extensions/netease-web`：MV3 扩展读取网易云网页播放栏 songId、`mediaSession`、`<audio>` 进度，自动配对本地服务。
- `BrowserConnectorSource` + `CompositeNowPlayingSource`：扩展直出 songId 优先，10 秒无上报自动回退 SMTC。
- `/api/v1/connector/pair` 与 `/api/v1/nowplaying/report`：扩展使用独立 connector token，只能上报当前播放。
- 服务端收到 songId 后直接 upsert 曲目，不再用歌名/歌手搜索。
- [网易云桌面端接入方案](docs/网易云桌面端接入方案.md)：待实施方案。

### Changed

- 网页来源标记为「浏览器扩展」；SMTC 仍保留为兜底。
- 网页标题优先取播放栏 DOM，减少 `mediaSession` 滞后。

## [0.3.4-demo] - 2026-12-02

识别与计数修复（本地修改，未部署）。

### Fixed

- 手动指定后切到网页/SMTC 新歌时，评论已换但标题/歌手仍停留在手动歌曲：现在任何真实媒体源都会清掉手动覆盖层。
- 全量抓取遇到 offset 分页重复时，会按“尚未入库的评论 ID”精确补到平台 total，而不是按页偏移硬砍；已用 1,613 条曲目验证 `已获取=已索引=total`。
- 精彩评论标签显示数量提示，并与全部评论一样在进入曲目时预热。

### Documented

- 网易云桌面端、QQ 网页/桌面端识别失败通常是 SMTC 没有对应会话；原理、限制和解决方案见 README / docs/实时网易云.md。

## [0.3.3-demo] - 2026-12-02

随播自动全量 + 网页播放识别。

### Changed

- 识别到歌曲后自动全量扫描到平台 total；不再依赖播放时长预算。
- 隐藏「+10 页预算」按钮，接口保留作备用。
- 全量写入按平台 total 硬边界截断页尾，去重后数量与 total 一致；「已获取」改为本地去重数。
- 新增「精彩评论」标签；「全部评论 / 精彩评论」隐藏 INDEX COVERAGE。
- 全部评论/精彩评论的标题、说明固定，只有评论列表滚动。
- SMTC 支持浏览器网页播放（Edge/Chrome/Firefox 等），不再只认网易云桌面端。
- 桌面/网页播放统一用歌名+歌手对齐网易云条目；识别不到仍可手动指定。

### Verified

- 589 条的小曲目全量后：`fetched=589 / indexed=589 / total=589`，全部评论 589 条，与索引字段 0 差异。
- 浏览器 SMTC（msedge.exe）可自动识别并解析到网易云曲目。

## [0.3.2-demo] - 2026-12-02

单窗口 UI 与评论更新体验。

### Changed

- 移除左侧实时控制台，界面收成一个悬浮窗；诊断与性能收进抽屉。
- 删除自动预热/省电模式等设置控件。
- 索引账本增加「已获取」（v0.3.2 为原始拉取数，v0.3.3 起改为本地去重数）与「已索引」（去重后）。
- 「可能的匹配」标签可点击，自动回填搜索栏并重新查询。
- 手动指定 songId 时自动拉取歌曲详情，回显歌名/歌手/专辑/时长。
- 新增「全部评论」视图：按最新页浏览，每次 50 条，显示真实 total。
- 新增「更新最新评论」：从第 1 页重新抓最新 3 页，拿到刚发布的评论。
- 刷新/浏览均做 1.7s 节流，避免连续请求触发风控。

## [0.3.1-demo] - 2026-12-02

数据库管理工具。

### Added

- `npm run db -- stats|backup|vacuum|checkpoint|integrity|prune|reset`：查看、备份、压缩、校验、TTL 清理与重置本地 SQLite。
- `db:stats` / `db:backup` / `db:vacuum` / `db:prune` 快捷脚本。
- 覆盖率显示封顶，并标注“索引数超过平台 total”的真实情况（热评可能不计入 total，或 total 动态变化）。
- [docs/数据库管理.md](docs/数据库管理.md)：路径、WAL、备份、GUI、SQL、TTL、隐私与重置。

## [0.3.0-demo] - 2026-12-02

实时网易云模式。

### Added

- Windows SMTC 只读 sidecar（PowerShell 5.1 WinRT）：识别网易云桌面端当前歌名/歌手/时长，不控制播放。
- 实时网易云适配器：Node HTTP transport 直连公开搜索/评论接口，100 条/页，0.6 req/s，不读取 Cookie。
- 真实 total / hasMore / 分页解析：实测晴天评论 1,969,835 条、起风了 1,120,091 条。
- live/demo 双模式：`npm run demo:live` 使用真实评论；`npm run demo` 保留离线虚构曲库。
- 候选曲目选择与手动 songId/分享链接兜底：解决网易云搜索只返回翻唱、原曲不出现的情况。
- `npm run live:probe` 只读探针。
- 实时 UI：LIVE 标识、真实覆盖度、候选面板、手动指定歌曲、SMTC/手动来源。
- 新增 4 个实时形状/SMTC 测试，总计 19 个测试。

### Notes

- 实时模式仅支持网易云；QQ 音乐仍是骨架。
- 公开接口非官方，字段/风控可能变化；429/验证码会暂停，不绕过。

## [0.2.0-demo] - 2026-12-02

首个可运行 demo，对应设计书 v0.2（Latency-first）。

### Added

- npm workspaces monorepo：`apps/server`、`apps/web`、`apps/cli`，共享 `packages/protocol`、`packages/core-models`、`packages/adapters`。
- 本地 Node 服务：SQLite WAL + FTS5 trigram、MemIndex、单点 IndexWriter、扫描任务与断点、SSE、token/Origin 校验。
- 三条时间线：输入即查（MemIndex）、切歌先渲染后 resolve、后台预算化预热。
- 5 首确定性虚构演示曲目，覆盖热评命中、同名用户、零宽字符、改名、5 万条大评论区、评论关闭。
- 悬浮窗形态的 React UI：覆盖度三态、同名消歧、userId 锁定、SSE 命中角标、扫描进度、性能埋点面板。
- P0 本地验证 CLI（`npm run p0`）与 15 个单元/契约/集成测试。
- MV3 扩展骨架、Tauri 2 桌面壳接入计划。
- 架构/演示/P0 文档与界面截图。

### Notes

- 演示适配器不访问真实平台；真实网易云/QQ 适配器需要登录态页面上下文，默认不可用。
- 当前环境没有 Rust 工具链，桌面壳未编译；前端与 API 已按 Tauri WebView 复用设计。
