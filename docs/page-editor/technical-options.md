# SiteForge 可视化页面编辑器 · 技术方案对比与推荐

| 项目 | 内容 |
| :--- | :--- |
| 文档编号 | PE-TECH-001 |
| 版本 / 状态 | v0.2 定稿回填 + 复核修订（用户已于 2026-12-16 确认「按推荐」：D1–D9、T1–T10、X1–X6） |
| 日期 | 2026-12-16 |
| 编写 | SiteForge 项目组 |
| 维护方 | SiteForge 项目组 |
| 输入依据 | [需求确认单 v0.2](requirements.md)（PE-REQ-001）、[Phase 0 关键技术假设验证报告 v1.0](phase0/validation-report.md)（PE-PHASE0-001，**验证完成**）及其可复现 fixtures（复现方式见 `phase0/fixtures/README.md`）、当前工作区只读代码调研、公开资料只读调研；原始本地验证证据不随公开仓库发布 |
| 交付序列 | ① 需求确认单（v0.2 待复核）→ ② 交互原型（v0.2 同步修订中）→ ③ 技术方案对比（本文 v0.2 待复核）→ 用户已按推荐拍板 → Phase 0 验证（报告 v1.0 已产出，Go（有条件））→ 复核 → 实现与验收 |

> **阅读约定与状态标签**
>
> - **【已确认】**：来自用户已确认需求（U1–U11）、需求确认单 v0.2 的已确认条目，或用户 2026-12-16 按推荐拍板的 D1–D9、T1–T10、X1–X6 及其直接、无歧义的含义（含对应的推荐默认值）。后续文档不得删改，只能细化。
> - **【团队建议】**：本文提出的实现级默认做法，**待 v0.2 复核后转为已确认**；若与用户意见冲突以用户意见为准。
> - **【待确认】**：剩余尚未确认的小项（产品正式名称与侧栏图标、CI 托管平台）；不阻塞 v0.2 复核与实现。
> - **【Phase 0 已验证 · 范围有限】**：来自 [Phase 0 验证报告 v1.0](phase0/validation-report.md)（PE-PHASE0-001，验证完成）的实测结论；实测环境为 Windows 11 + Node v22.23.4 + Chrome 158 / Edge 159（CDP 无头）+ Astro 5.18.2（本地 npm 缓存离线安装）；**Firefox 未安装未实测**；完整标记契约、模板包应用、真实 PWA 实现等仍待后续阶段验证（详见 9.6）。
> - **【未验证假设】**：基于资料或经验推断、尚未在本仓库/本机验证的事实，集中在第 9.6 节并给出验证计划。
>
> **范围声明**：本文本轮只修订文档；不实现产品代码、不修改现有文件/依赖/配置、不运行生产构建。对现有项目的描述来自 2026-12-16 对工作区的只读查看；第三方库的版本、许可、包体来自 2026-12-16 对 npm registry 与 bundlephobia 的查询（标注"未验证"者除外）。本文不构成实现承诺；剩余【待确认】项以用户后续确认为准。

---

## 0. 一页速览

- **已锁定的推荐路线（用户 2026-12-16 按推荐确认，T1–T10 定稿口径见 9.5）**：**「源码锚定 + 模板 v2 标记契约 + 自研轻量编辑外壳（原生 ESM，无框架、无打包、零第三方运行时库）+ 隔离工作区真实构建预览（T4/T5-B）」**。
  - 站点源文件（`.astro` / `.html` / `.css` / `site.json`）始终是**唯一事实源**；可视化编辑通过内置模板 v2 的 `data-sf-*` 标记把"区块/字段/绑定"映射到源码区间，**不引入参与构建的隐藏覆盖层 JSON**。
  - **编辑态画布（A-01 主方案）**：由源码 + 标记契约 + 真实 CSS 渲染为受控同源沙箱 iframe 的"骨架渲染"（壳页 `/page-editor/canvas.html` + `<iframe sandbox="allow-same-origin">`，**不含 `allow-scripts`**；不执行站点脚本、不发起第三方请求）；父页面把清洗后的骨架 DOM 写入**现有壳文档**的 `#sf-canvas-root`（**不使用 `document.write()`**）。**Phase 0 报告 v1.0 已验证**（Chrome 158 / Edge 159）：父页可读写骨架 DOM、令牌/媒体查询/隐藏规则/选中覆盖层/事件委托全部通过、注入脚本 0 执行、远程请求 0 命中；**Firefox 未测**；postMessage 桥保留为兜底（原型以桥方案演示，不代表最终实现，I-01）。配套硬性约束：壳页 CSP 同时以 `<meta>` 与 HTTP 响应头下发；清洗剔除 `<meta>/<base>/<link>/<script>/<iframe>/<object>/<embed>/<form>/<style>`、事件属性、`javascript:`、`href`（或拦截点击 `preventDefault`）；覆盖层在 iframe `scroll`/`resize` 重算；监听 iframe 意外导航并重置。
  - **真实构建预览（T4）**：把站点源码复制到数据目录的预览工作区，叠加当前草稿文件，在工作区内运行站点既有构建命令；**正式源文件与站点依赖全程不被写入**。依赖按 **T5-B** 只在隔离工作区准备/安装，缺失或准备失败时直接报错提示；**不写站点 `node_modules`、`package.json`、lockfile**，**不 junction 复用站点 `node_modules`**（Phase 0 实测单 junction 会让 Astro/Vite 把 14 个缓存条目写进站点真实 `node_modules`）。**Phase 0 报告 v1.0 已验证 T5-B 可行**（耗时为该实验本地实测值，摘要见验证报告；原始本地证据不随公开仓库发布）：工作区独立离线安装（5,387 ms ≈ 5.4 s 热缓存、约 138.6 MB、277 包）+ 真实 Astro 5.18.2 构建成功（3,928 ms ≈ 3.9 s；就地构建对照 3,809 ms）、产物与就地构建 11 个文件逐字节一致、站点源文件/`node_modules`/lockfile 零写入；浅 junction 农场（246 个顶层目录 junction + 1 文件复制，挂载 126 ms、构建 3,999 ms）零写入但按已确认的 T5-B 不采用，仅记为未来可选优化。
  - **其他 Phase 0 已验证项（报告 v1.0）**：模板 v2 最小样例（首页 5 处标记：标记保留、剥离 `data-sf-*` 后与 v1 `index.html` 逐字节一致、表达式内动态区块仍渲染）；隐藏规则 `[data-sf-block][hidden]{display:none!important}` 在真实构建产物与 Chrome 内置站点中使 `.section-head`/`.post-list` 由 `flex/grid → none → 恢复`；最小 SW 模型（Chrome/Edge：仅缓存 5 个静态资源，`/`/`/index.html`/`/api/*`/`/preview/*` 不进缓存、缓存中无令牌、在线重载令牌轮换、服务不可达时返回无令牌离线壳）。**Phase 0 结论为「Go（有条件）」**；未验证范围见 9.6。
  - 现有 `/preview` 与 `/site-assets` 路由的 CSP `sandbox` **保持不变**；新预览产物路由 `/page-editor-preview/<siteId>/<previewId>/…` 采用同等隔离（无令牌只读 + `PREVIEW_SANDBOX_CSP`，M-11）。
- **不选 GrapesJS / Puck / Craft.js 作为主引擎（已随 T1 锁定）**：它们是"自有文档模型"页面编辑器（组件/区块 JSON → 渲染），与"直接、无损地改写 Astro/HTML/CSS 源码"的核心约束不匹配；GrapesJS 0.23.9 单 JS 包体约 **286.5 KB gzip**（BSD-3-Clause），Puck 0.24.3 主包约 **183 KB gzip** 且需要 React 18/19、打包步骤与 Node ≥ 20（MIT），都会挤爆"新增前端 ≤ 300 KB gzip"的预算并改变现有"无构建、零依赖"形态。对比见第 2、9 节。
- **关键取舍一览（定稿）**

| 议题 | 定稿结论 | 状态 / 落点 |
| :--- | :--- | :--- |
| 编辑引擎 | 自研原生 ESM 编辑外壳 + 模板 v2 标记契约；无框架、无打包、无第三方运行时库 | 已确认（T1）；第 2 节 |
| 页面数据模型 | 源文件为唯一事实源；标记契约 `sf-contract@1`（模板 v2 实现）；区块 ID **全站唯一**，区块样式按页面作用域隔离（B-01） | 已确认（T2、X1）；3.2 |
| 多框架 MVP 层级 | L1 = 带标记契约的内置 Astro 模板 v2 站点（完整）；L1-old 旧模板站点降级为源码 + CSS + 预览 + 保存；L2a 其他 Astro 源码 + CSS/token + 预览 + 保存（自带契约才有区块/模板）；L2b 静态 HTML 仅源码 + CSS/token + 预览 + 保存（X5）；L3 仅识别 + 只读；L4 不支持 | 已确认（D4、T2、T3、X5）；3.6 |
| 模板包 | 仅 **SiteForge v1 受限本地模板包**：`manifest.json` + 中性 HTML 区块片段 + `tokens.json` + 受限 `theme.css`；无 JS、无 `.astro`、无外链、无站点资产写入（缩略图仅展示）；本地 zip/文件夹 ≤10 MB；不做 URL/市场/Git 抓取，任意网页主题不可直接导入 | 已确认（D2、T8、X6）；第 4 节 |
| 页面级主题 | MVP 主题令牌/主题模板**仅整站**；「仅当前页面」只做标记区块替换（不含 tokens/theme）；页面级主题覆盖移出 MVP（P1） | 已确认（X1）；3.2、4.5 |
| 预览构建 | 隔离工作区副本构建（不写正式源文件）；复用站点任务锁；可取消；不做就地写入回退 | 已确认（T4）；第 5 节 |
| 预览依赖 | **T5-B**：只在隔离工作区准备/安装依赖（可跨预览复用，首次更慢）；缺失/失败直接报错并提示；不写站点任何文件 | 已确认（T5-B）；5.2 |
| 草稿 | IndexedDB 为主 + 服务端草稿镜像（数据目录、可选、建议默认开启、可按 P1 落地）；离线仅编辑最近打开页面 + 最近页面清单 | 已确认（T7）；6.4、6.9 |
| 离开保护 | 应用内确认；刷新/关闭用浏览器原生 `beforeunload` 尽力提示 + `pagehide/visibilitychange` 立即落草稿 + 重开恢复；不承诺拦截后退/刷新 | 已确认（X3）；6.4、8.3 |
| 站点锁 | 内存态编辑锁（TTL 30 s、心跳 10 s、可接管、只读会话）+ 站点租约（与任务锁互斥）；不支持多实例跨进程锁并在界面/文档明示 | 已确认（T6、D9）；6.7 |
| PWA 离线 | 根作用域 Service Worker；**不缓存带令牌的入口 HTML**；manifest 在进入编辑器后动态注入；离线壳为无令牌静态页 `/page-editor/offline.html` | 已确认（D3、T7）；6.9 |
| 源码面板 | MVP 原生 `textarea` + 行号；`.astro` frontmatter 只读（UI + 服务端字节校验）；保存后引导预览验证并提供回滚兜底；CodeMirror 6 后置 | 已确认（T9）；3.3、3.4、8.3 |
| 工程形态 | 服务端零运行时依赖；前端原生 ESM 无打包；MVP 不引第三方运行时库；Playwright/axe 仅 devDependencies；SiteForge 启动仍无需 `npm install` | 已确认（T1、D5）；8.4 |
| 性能预算 | 初始懒加载 JS+CSS ≤120 KB gzip（目标）、新增前端总量 ≤300 KB gzip（硬上限）；CodeMirror 后续单独 ≤220 KB gzip（未实测）且须重裁总量；真实预览不设时长上限；CI 超预算 20% 告警并记录 | 已确认（T10）；8.7 |
| 第三方请求口径 | 编辑器自身新增代码不发起任何第三方网络请求；真实预览是用户站点自身产物，允许加载用户站点源码自带的外部资源 | 已确认（T10、X4、FR-93）；7.4 |

- **v0.2 关闭的 6 项审查阻断项（详见第 10 节对照表）**：
  - **B-01** 页面级样式/主题作用域 → 按 X1 移出页面级主题；区块 ID 全站唯一（`data-sf-block`）+ `sf:blocks` 托管段仅按唯一 ID 写规则 + 共享布局显式提示；新增跨页样式隔离测试（3.2.1、6.2、8.6）。
  - **B-02** 模板包口径 → 统一为 T8「SiteForge v1 受限本地模板包」，明示不直接导入任意网页主题/现有主题；补合规示例包端到端样例与后续扩展路径（第 4 节、4.6、4.8）。
  - **B-03** 显隐规则 → 托管 CSS 固定 `[data-sf-block][hidden]{display:none !important}`（`sf:base` 段 + 模板 v2 `global.css` 双保险、服务端保存时补齐）；模板 CSS 禁止 `!important` 与 `[hidden]` 选择器；真实构建测试隐藏 `section-head`/`post-list`/`tag-cloud`（3.2.2、4.2、8.6）。
  - **B-04** `{{site.*}}` 占位符 → 目标 `.astro` 已从站点 `brandFile` 导入 `site` 时转 `{site.<key>}` 并加 `data-sf-bind`；否则按当前 `site.json` 白名单值 **HTML 转义后内联为字面文本**（不改 frontmatter/不补 import），并在 plan 中 warning；静态 HTML 目标一律内联（4.5）。
  - **B-05** `replace-block` 保护 → 只有显式标记 `data-sf-replaceable` 且非 `data-sf-required`、非表达式内、范围不含 `<Content`/`<slot` 的区块才可被替换；`prose`、`article-head`、`post-list`、`tag-cloud`、`main`、布局区块等受保护；片段出现受保护类型时拒绝并逐条说明、零写入（3.2.3、4.5）。
  - **B-06** T5-B 与数据安全 → 预览依赖只在隔离工作区安装/准备或缺失报错；不写站点 `node_modules`/`package.json`/lockfile，不 junction 复用站点依赖；失败提示与重试；数据安全验证清单（5.2、8.6、AC-10）。
- **最大技术风险**：Phase 0 报告 v1.0（结论 Go（有条件））已验证 Chromium 系画布主方案、隔离工作区 T5-B 独立依赖、隐藏规则真实构建、模板 v2 最小样例与最小 SW 模型；**剩余风险**：① 标记契约升级内置模板（旧站点 L1-old 降级，T2）与完整标记/字段/操作矩阵尚未全量验证（A-12）；② Firefox 未安装未测（画布与 PWA 行为待补），联网/冷缓存依赖安装耗时待实现验证；③ Windows `fs.watch`/OneDrive、事件流、Node 18 未在 Phase 0 验证；④ 同步/并发契约（基线哈希、租约、幂等键、journal）与模板安全校验（B-04/B-05）必须一次做对。缓解见 9.4。
- **剩余待确认小项（不阻塞 v0.2 复核与实现）**：① 产品正式名称与侧栏图标（继续暂用「页面编辑器」，X6）；② CI 托管平台（团队建议 GitHub Actions 或等价本地一键校验脚本 `npm run verify`，NFR-QA-03）。

---

## 1. 现有架构评估（只读调研）

### 1.1 服务端：单文件 HTTP 服务 + 路由表

- [server.mjs](../../server.mjs)（1252 行）是唯一入口：仅导入 Node 内置模块与 `src/*.mjs`，启动时 `ensureRuntimeDirs()`、`initStore()`、按 `PORT..PORT+9` 顺序尝试监听 `127.0.0.1`，探测到已有 SiteForge 实例则直接打开它并退出（`main()`，`server.mjs:1172-1239`）。每次启动生成 `SESSION_TOKEN = crypto.randomBytes(24).toString('hex')`（`server.mjs:54`），只存在于进程内存与注入页面；重启即失效。
- **路由扩展点**：`route(method, pattern, handler)` 用正则表注册（`server.mjs:97-105`），handler 接收 `{req,res,url,params}`；返回对象自动 `sendJson`，抛 `HttpError` 统一转 JSON 错误。新接口只需在启动前注册，无框架、无中间件链。
- **鉴权与请求约束**（`server.mjs:1022-1049`）：
  - 所有请求先校验 `Host` 属于 `{127.0.0.1:port, localhost:port}`（防 DNS rebinding）。
  - 所有 `/api/*`（除 `/api/health`）校验 `x-siteforge-token`（`timingSafeEqual`，`server.mjs:854-858`）；带 `Origin` 时必须在允许集合内；写方法（POST/PUT/PATCH/DELETE，`/api/export/zip` 除外）强制 `Content-Type: application/json`。
  - `/preview/*`、`/site-assets/*`、工作台静态资源**不校验令牌**（只读；靠 sandbox CSP 与路径拦截隔离）。新增预览输出路由沿用同一模型（M-11）。
- **静态资源**：`serveAppFile()`（`server.mjs:869-904`）从 `public/` 读文件；仅 `index.html` 注入 `__SITEFORGE_TOKEN__`/`__SITEFORGE_VERSION__` 并附带工作台 CSP（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data: blob: https:; font-src 'self' data:` 等）；所有工作台静态资源带 `Cross-Origin-Resource-Policy: same-origin` 与 `Cache-Control: no-cache`。**未注入的静态文件不附带 CSP**（`sw.js`、离线壳页、画布壳页自带 meta CSP）。
- **预览与素材**（`server.mjs:906-1016`）：
  - `/preview/<siteId>/…` 从 `findOutDir(site)` 读取真实构建产物；HTML/SVG/XML 返回 `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals`（**不含 `allow-same-origin`**，即 opaque origin；`PREVIEW_SANDBOX_CSP`，`server.mjs:56`）；素材路由 `/site-assets/<siteId>/…` 用更严格的 `sandbox`（无脚本）。
  - 预览 HTML 会把根路径 `href/src/poster/action` 与 `srcset` 改写为 `/preview/<siteId>/…`，CSS 的 `url(/…)` 同样改写（`server.mjs:961-977`）；根目录资源请求按 Referer 回落到对应站点产物/`public`（`servePreviewReferer`，`server.mjs:990-1016`）。
  - 预览/素材统一用 `isBlockedRelPath()`（`server.mjs:77-82`）拦截 `isSensitiveFile()` 与 `BLOCKED_PATH_PARTS = node_modules/.git/.siteforge/.ssh/.aws/.gnupg/.kube/.docker`，并用 `safeJoin()`（`src/util.mjs:84-91`）防越界。`servePreview` 在 `safeJoin` 之外没有 realpath 校验（`walkFiles` 不跟随符号链接，但直接构造路径的读取仍可能经符号链接逃逸——新模块必须补 realpath 校验，见 7.3）。
- **启动开销**：无定时任务常驻（仅一个 `unref` 的 10 分钟设备码清理）；新模块按需加载/惰性启动，不拖慢启动。

### 1.2 `src/*.mjs` 能力盘点与扩展点

| 模块 | 现状要点 | 对页面编辑器的可复用点 / 缺口 |
| :--- | :--- | :--- |
| [src/jobs.mjs](../../src/jobs.mjs) | `jobs` Map + `order` 列表；`startJob({type,title,meta,onError}, runner)` 在创建前用 `runningBySite` 占住站点锁（`jobs.mjs:128-159`），同站点再次发起抛 409 `SITE_BUSY`；日志环形缓冲 5000 行、`seq` 单调游标；`cancelJob()` 仅改状态（**没有取消路由，也不会终止子进程**） | 复用任务/日志/轮询（`/api/jobs/:id?since=`）；预览构建以 `type:'preview-build'` 走 `startJob` 天然与构建/部署互斥。**缺口**：保存/回滚等短写操作没有与任务锁共享的互斥原语；取消无法杀进程。新增"站点租约"（6.7）与取消钩子（5.3） |
| [src/build.mjs](../../src/build.mjs) | `runBuild(site, job, {install})`：缺 `node_modules` 时按包管理器安装（10 分钟超时）→ `spawn(shell)` 执行 `buildCmd`（20 分钟超时，超时 `killProcessTree`）→ 校验产物目录含 `index.html`；就地更新 `site.lastBuildAt`；`execLogged` 无外部取消入口、`site.path` 固定为构建根（`build.mjs:43-114,120-212`） | 复用安装命令策略、超时、`killProcessTree`、产物校验。**缺口**：不支持"在另一个根目录构建"与 `AbortSignal`、且安装默认发生在 `site.path`。按 **T5-B** 抽出 `runBuildAt(root, site, job, {install, signal, updateSite})`，`install` 与 `buildCmd` 都在 `root=workspace` 下执行；`runBuild` 作为 `root=site.path` 的薄包装，默认行为与返回结构不变 |
| [src/store.mjs](../../src/store.mjs) | `config.json`/`secrets.json` 经 `writeChain` 串行、`structuredClone` 后 `atomicWriteFile` 写盘成功才替换内存；损坏备份重置；`updateConfig/updateSecrets` | 复用 `findSite/requireSite/activeSite/getConfig`；**不**把页面编辑器数据塞进 `config.json`，独立放数据目录子目录（6.1）。`getConfig().sites[].path` 是站点根路径来源 |
| [src/projects.mjs](../../src/projects.mjs) | `detectProject()`（Astro/Hexo/Hugo/VitePress/Docusaurus/Gatsby/Vite/静态/未知 + 包管理器 + `buildCmd` + `outDir` + `contentDir/mediaDir/brandFile`）；`isSensitiveFile()`；`inspectSite()`；`readBrand/writeBrand`（白名单 `title/description/author/url/nav/footer/github/email/about/brand`，`writeBrand` 非原子、`url` 会联动 `site.config.mjs`）；`findOutDir/outDirFiles`；`sourceFileScan`；`walkFiles` 不跟随符号链接 | 复用 `detectProject`、`isSensitiveFile`、`findOutDir/outDirFiles`、`atomicWriteFile`、`safeJoin`、`walkFiles`。`writeBrand` 字段白名单作为 `site.json` 编辑参考；页面编辑器需要统一事务/快照/基线（6.2、7.3） |
| [src/templates.mjs](../../src/templates.mjs) | 仅一个内置模板 `astro-journal`：`Base.astro`（head、内联主题脚本、`<slot/>`）、`index.astro`、`posts/index.astro`、`posts/[...slug].astro`、`tags/[...tag].astro`、`about.astro`、`404.astro`、`global.css`（`:root` 与 `html[data-theme='dark']` 两套 CSS 变量）、`src/data/site.json`、`site.config.mjs`、`astro.config.mjs` 等 | MVP 的 L1 基准。**当前没有任何编辑器标记**；需升级为**模板 v2**（追加 `data-sf-*` 属性、`sf-custom.css` import、`data-sf-replaceable`/`data-sf-required`、隐藏基础规则；**仅影响新建站点**，旧站点保持原样按 L1-old 降级）。`site.config.mjs`/`astro.config.mjs`/`content.config.ts` 不在可写范围 |
| [src/util.mjs](../../src/util.mjs) | `atomicWriteFile()`（临时文件 + `fsync` + `rename`，失败清临时文件；无重试、不保留原文件 mode）；`safeJoin`；`walkFiles`；`readJsonBody`；`sha256`；`mimeFor`；`killProcessTree`；`HttpError` | 复用。写入事务需要重试/原 mode/多文件补偿/journal（6.2）；给 `atomicWriteFile` 增加可选参数（默认不变） |
| [src/frontmatter.mjs](../../src/frontmatter.mjs) | 只安全改写 YAML 子集；TOML（`+++`）只读；未知字段保留；日期候选键与 schema 推断 | 页面编辑器**不改写任何 frontmatter**（页面/布局/文章），`.astro` frontmatter 只读且保存时逐字节校验（T9） |
| [src/logger.mjs](../../src/logger.mjs) / [src/env.mjs](../../src/env.mjs) | 日志与诊断、工具可用性 | 复用日志；页面编辑器日志不得记录令牌/文件全文 |
| 测试 | 18 个 `.test.mjs`、**101 个测试**（`node --test`）；`tests/server.test.mjs` 起真实服务做安全回归；`tests/ui.test.mjs` 直接用 Node 导入 `public/js/ui.js`/`utils.js` 做纯逻辑测试 | 新纯逻辑模块必须可在 Node 直接导入（不要在模块顶层访问 `document`/`window`）；E2E 命名避开 `node --test` 默认发现规则 |

### 1.3 原生前端：无构建、hash 路由、按视图挂载

- 入口 [public/index.html](../../public/index.html)：meta 注入令牌与版本；`<div id="app">`、`#view-root`、`#modal-root`、`#drawer-root`、`#toast-root`（`aria-live="polite"`）、`#job-dock`；`<script type="module" src="/js/app.js">`。**没有 manifest、没有 Service Worker**（PWA 需新增）；本轮**不在 `index.html` 静态加 `<link rel="manifest">`**（M-09：避免未进入编辑器就多一次请求；进入编辑器后由前端动态注入）。
- [public/js/app.js](../../public/js/app.js)：静态导入全部视图（`app.js:15-20`），`views` 表与 `meta` 标题表（`app.js:22-30`）；`navItems()` 定义侧栏（`app.js:110-119`）；`rerender()` 同步调用 `view.render(state, route)` → 写 `#view` → `view.bind(state, route)`，切换视图时调用上一个 `destroy?.()`（`app.js:260-271`）；`window.addEventListener('hashchange')` 先 `await confirmLeave()` 再重渲染（`app.js:273-284`）；`navigate(name, params)` 走 `#/name?...`（`src/core.js:128-143`）。
- [public/js/core.js](../../public/js/core.js)：全局 `state`、`loadBootstrap()`、`watchJob()` 单飞轮询（750ms）、`applyTheme()`/`toggleTheme()`（`data-theme` + `localStorage('sf-theme')` + `PATCH /api/settings`）、**离开守卫 `setLeaveGuard/clearLeaveGuard/confirmLeave`**（`core.js:28-57`，文章编辑器已在用）。
- [public/js/api.js](../../public/js/api.js)：从 meta 读 `TOKEN` 并导出（`api.js:4-8`）；`request()` 统一带 `x-siteforge-token`、JSON body、`ApiError`、401 `SESSION_INVALID` 触发全局处理器；`api.get/post/patch/del`。新编辑器模块可直接复用 `api`/`TOKEN`，流式请求（文件监听事件流）需自建 `fetch` 并带同一令牌。
- [public/js/ui.js](../../public/js/ui.js)：`toast`、`openModal`、`confirmDialog`、`setButtonLoading`、`closeAllOverlays`、焦点管理工具；[public/css/app.css](../../public/css/app.css) 提供暖色纸感与深色主题变量；图标在 [public/js/icons.js](../../public/js/icons.js)。
- **扩展点**：`navItems` 加一项 + `views` 加视图 + `meta` 加标题；把编辑器视图做成**懒加载对象**（`render()` 返回 loading 壳，`bind()` 内 `import('./page-editor/editor.js')`），在 `rerender()` 不改成异步的前提下实现"未进入编辑器不加载编辑器脚本"（FR-01）。离开保护复用 `setLeaveGuard`，并额外注册 `beforeunload`/`pagehide`（X3，见 6.4/8.3）。
- **现有前端测试方式**：`public/js/utils.js`、`ui.js` 被 Node 直接导入；新增前端纯逻辑（标记解析、diff、撤销栈、状态机、草稿合并）同样放纯 ESM、零 DOM 依赖，便于 `node --test`。

### 1.4 关键机制现状与约束

| 机制 | 现状 | 页面编辑器的设计含义 |
| :--- | :--- | :--- |
| 文章编辑器 / frontmatter | `savePost` 用 `composeMarkdown` 回写 YAML 子集、未知字段保留、日期原样回写；TOML 只读 | 页面编辑器不碰 Markdown 与 frontmatter；文章详情页编辑的是共享布局/模板（`Base.astro`、`posts/[...slug].astro` 的标记区块），不是文章正文 |
| 站点信息 | `site.brandFile` 候选 `src/data/site.json` 等；可写字段白名单；写 `url` 会联动 `site.config.mjs` | 视觉字段（标题/简介/作者/导航/页脚/about/brand）走页面编辑器统一保存事务；`url` 等部署相关字段不开放；不引入 `writeBrand` 联动写 `site.config.mjs` 的逻辑 |
| 导入识别 | `detectProject` 支持 9 类；`contentDir/mediaDir/outDir/buildCmd` 可被站点记录覆盖；`outDir` 可能是 `public`（Hugo/Hexo/Gatsby）、`.`（静态）、`dist`（Astro/Vite）等 | 可写白名单必须**按项目类型 + 解析后的 outDir** 计算：产物目录绝不可写；`public/` 在 Astro/静态项目是源目录、在 Hexo/Hugo/Gatsby 是产物目录，不能一刀切 |
| 站点锁 | 只有 `runningBySite`（构建/部署/回滚任务互斥，进程内存）；无编辑锁；无跨进程锁 | 编辑锁（同站点单可写会话）+ 站点租约（与任务互斥）都放进程内存；保存/模板应用/回滚/预览构建前检查；多实例共享数据目录不支持并明示（T6） |
| 预览 | `/preview/<siteId>` 读取真实 `dist`，不感知未保存草稿；沙箱 opaque origin；HTML/CSS 根路径改写；无版本/隔离构建概念 | 未保存草稿的真实预览需要**新的隔离构建 + 新预览路由**；现有 `/preview` 保持只读真实产物不变；MVP 独立预览新标签页打开（X2） |
| 构建 | 就地写 `site.lastBuildAt`、就地用站点 `node_modules`；首次安装最长 10 分钟、构建最长 20 分钟；日志通过 jobs 提供 | 预览构建复用超时/日志/任务锁，但不能写正式源文件或站点依赖：`runBuildAt` 在隔离工作区执行安装与构建，`updateSite:false`（T4、T5-B） |
| 静态资源/CSP | 工作台 CSP：无远程脚本、`connect-src 'self'`、`frame-src 'self'`、`img-src` 允许 https；工作台文件带 CORP same-origin；未注入静态文件无 CSP | 新前端必须本地分发；预览 iframe 同源受 `frame-src 'self'` 允许；画布壳页/离线壳页自带 meta CSP（7.4）；Service Worker 受 `worker-src` 回落到 `script-src 'self'` 允许；manifest 动态注入后受 `default-src 'self'` 允许 |
| 安全模型 | `secrets.json` 明文落盘；令牌≈本机 root；预览/素材靠 `sandbox`；`isSensitiveFile` 覆盖广；`server.mjs` 路径校验有 `safeJoin` 但无统一 realpath/symlink 校验 | 新接口一律挂 `/api/*` 继承鉴权；文件读写用"白名单 + realpath 落入站点 + 符号链接拒绝 + Windows 保留名/ADS/大小写检查"；不新增命令执行入口；`buildCmd` 只读取并只在隔离工作区执行 |

### 1.5 需要改动的最小现有文件清单（团队建议，均保持向后兼容）

| 文件 | 改动 | 回归保障 |
| :--- | :--- | :--- |
| [server.mjs](../../server.mjs) | 引入并注册页面编辑器路由模块；把预览策略（`PREVIEW_SANDBOX_CSP`、`ASSET_SANDBOX_CSP`、`needsSandbox`、`isBlockedRelPath`）与预览 HTML/CSS 改写抽成可复用纯函数模块（行为等价）；新预览路由复用同一策略；**为 `/page-editor/canvas.html` 额外下发 HTTP 头 `Content-Security-Policy`**（与壳页 meta CSP 一致；不改其它静态文件/工作台 CSP，Phase 0 报告要求） | 现有 `tests/server.test.mjs` 全部保持通过；新增安全回归 |
| [src/jobs.mjs](../../src/jobs.mjs) | 新增站点租约 API（`acquireSiteLease/releaseSiteLease/isSiteBusy`）并让 `assertSiteFree` 同时考虑租约；`cancelJob` 增加取消钩子调用（不改变现有 `startJob` 语义） | 现有 `tests/jobs.test.mjs` 保持通过；新增租约/取消测试 |
| [src/build.mjs](../../src/build.mjs) | 抽出 `runBuildAt(root, site, job, { install, signal, updateSite })`；`runBuild` 默认参数与返回值不变；预览始终 `install:false`（依赖由预览工作区模块准备）或在工作区根内执行安装；`updateSite:false` 不写 `site.lastBuildAt` | 新增工作区构建/取消/不写站点测试；现有调用方不改 |
| [src/util.mjs](../../src/util.mjs) | `atomicWriteFile` 增加可选参数（重试次数、保留 mode）；新增 `isPathInsideReal`/安全路径辅助小工具 | 现有调用不变；新增原子写/失败注入测试 |
| [src/templates.mjs](../../src/templates.mjs) | 内置模板升级为 **模板 v2**（标记属性、`sf-custom.css` import、隐藏基础规则、受保护/可替换标记、字面字段标注、`templateVersion`）；**仅新建站点**使用 v2，旧站点文件不变 | 现有模板/内容测试随 v2 快照更新；Phase 0 A-06 验证 v1/v2 渲染等价；`createSiteFromTemplate` 接口不变 |
| [public/js/app.js](../../public/js/app.js) | `navItems`/`views`/`meta` 各加一项；懒加载视图对象；离开守卫复用 | 现有 UI 测试不受影响；新增 E2E |
| [public/index.html](../../public/index.html) | **不改**（M-09：不静态加 manifest link；manifest 在进入编辑器后由前端动态 `<link rel="manifest">` 注入，未进入编辑器零额外请求/零资源） | 现有 `server.test.mjs` 令牌提取/静态断言不受影响 |
| [package.json](../../package.json) | 不改 `dependencies`/`engines`；仅增 `devDependencies`（Playwright、axe-core）与脚本（`test:e2e`、`verify`、`perf`） | 运行时仍零第三方依赖；`npm test` 仍为 `node --test` |

> 其余全部新增在 `src/page-editor/`、`public/js/page-editor/`、`public/page-editor/`、`public/sw.js`、`tests/`、`docs/page-editor/`（见 8.1）。新增代码与文档沿用仓库 **MIT 许可**（M-12，见 8.4）。

---

## 2. 可视化编辑引擎选型

> 本节对比结论已随 **T1** 锁定，保留对比依据供复核与后续决策追溯。

### 2.1 评估维度与硬约束

**必须满足（来自需求单/用户约束）**：

1. **源码为唯一事实源**：视觉编辑结果最终落到项目内 `.astro`/`.html`/`.css`/`.json` 文本；视觉编辑与源码编辑共享同一份文本事实源（FR-22）；保存不重排无关内容、保持换行风格。
2. **内嵌同源、无新增进程/端口**（FR-01）；工作台 CSP 无远程脚本，资源必须本地分发；编辑器自身不向第三方发数据（FR-93）。
3. **继续保护"服务端零运行时依赖 + 前端无构建步骤"**（C12、D5/T1 已确认）；未进入编辑器不加载任何编辑器脚本。
4. **预览沙箱不得放宽**（C3、NFR-SEC-05）：现有预览文档保持 opaque origin；编辑态画布另设受控路径。
5. **包体预算**：编辑器初始懒加载 JS+CSS ≤120 KB gzip（目标）、新增总量 ≤300 KB gzip（硬上限，T10）；编辑器交互、撤销重做、键盘可达性达到可用水平。
6. **可直接编辑 Astro 模板站点（L1 模板 v2）**，并对其他 Astro（L2a）与静态 HTML（L2b，仅源码/CSS 模式）可扩展；避免为每个框架写一套编辑器。

**评估维度**：源码事实源契合度、画布与控制力、交互与可访问性、多框架覆盖、包体与性能、安全与供应链、维护成本、交付周期。

### 2.2 路线 A：成熟开源可视化编辑器库（GrapesJS / Puck / Craft.js）

#### A1. GrapesJS

| 项 | 事实（调研日期 2026-12-16，来源见 9.7） |
| :--- | :--- |
| 版本 / 许可 | `grapesjs@0.23.9`，**BSD-3-Clause**；官方 preset `grapesjs-preset-webpage@1.0.3` 同为 BSD-3-Clause |
| 近期维护 | 0.23.9 于 2026-11 发布（npm registry 时间戳），GitHub 活跃、有类型声明与官方文档 |
| 依赖 | 自带 `backbone@1.4.1`、`underscore@1.13.8`、`codemirror@5.63.0`（CodeMirror 5）、`codemirror-formatting` 等 |
| 包体 | bundlephobia：JS 约 **1.10 MB min / 286.5 KB gzip**（不含 CSS、插件、preset 与语言包）；npm 包解压体积约 12.5 MB |
| 能力 | iframe 画布、组件树、区块、样式管理器、属性管理器、图层、资源管理器、撤销重做、代码视图（内置 CodeMirror 5）、存储管理器、命令系统、设备切换、页面 |

**为什么不适合作为主引擎**：① **模型错位**——GrapesJS 的事实源是自有组件树，接 `.astro` 需要"`.astro` → 组件树 → 改 → 导出 `.astro`"的往返映射，而 `.astro` 含 frontmatter、`{表达式}`、`.map()` 循环、`<Base>` 组件、`is:inline` 脚本与 Astro 指令；② **包体**——仅核心 JS 286.5 KB gzip，叠加编辑器外壳必超 300 KB 预算；③ **零构建与依赖**——带入 Backbone/Underscore/CodeMirror 5 等旧依赖；④ **安全与体验**——默认 UI 与 SiteForge 差异大、可访问性需重做；⑤ **模板能力**——自有 JSON 页面数据与"外部模板包只改视觉层"不同。**结论：不选为 MVP 主引擎，也不作为 L2 的第二引擎。**

#### A2. Puck（`@puckeditor/core`，原 `@measured/puck`）

`@puckeditor/core@0.24.3`（MIT，旧包 `@measured/puck@0.20.2` 已 deprecated）；需要 **React 18/19** 与打包步骤、`engines.node >= 20`；bundlephobia 主包约 661 KB min / 183 KB gzip 另加异步 chunk，依赖 30+ 包；模型是 `config.components` + JSON 文档——面向"自有 React 组件渲染"的页面，与 Astro 模板及直接改写源码目标根本冲突。**结论：不选。**

#### A3. Craft.js

`@craftjs/core@0.2.12`（MIT，2025-02 发布）；需要 React 与打包步骤；只提供节点树/历史/选区/拖拽框架，画布、面板、序列化都要自己写，不匹配 Astro 源码编辑；维护节奏较慢。**结论：不选。**

#### A4. 其他被快速排除的路线

| 路线 | 排除理由 |
| :--- | :--- |
| Builder.io SDK / Visual Editor | 依赖其云端服务/DevTools，违背"本机优先、不向第三方发数据、不联网" |
| TinaCMS / Decap CMS / Keystatic 等 Git-based CMS | 依赖 Git 仓库/远程后端或 Node 服务；面向 Markdown 内容而非页面视觉层；与"目标项目可能无 `.git`"冲突 |
| Editor.js / Tiptap / BlockNote 等富文本/块编辑器 | 面向正文内容，不提供页面布局/区块样式/模板/源码往返能力 |
| Webflow / Elementor 等 SaaS | 云端、闭源、与本地优先冲突 |

### 2.3 路线 B：自研 DOM/区块编辑器（原生 ESM，基于标记契约）

**核心思路**：不做"自有文档模型 → 渲染"，而是把**站点源文件当作文档**，编辑器只做三件事：**解析（找出可编辑区间）→ 呈现（用真实 CSS 渲染骨架画布）→ 写回（精确字符区间替换）**。

**组成**：

1. **标记契约（`sf-contract@1`，由模板 v2 实现）**：内置 Astro 模板 v2 在现有页面/布局元素上追加 `data-sf-block`、`data-sf-block-type`、`data-sf-required`、`data-sf-replaceable`、`data-sf-field`、`data-sf-bind`、`data-sf-image` 等属性（详见 3.2）；只增加属性、不包新容器、不引入脚本，不改变现有 CSS 选择器与渲染结果（Phase 0 A-06 验证）。
2. **源码解析器（纯 ESM，无 DOM 依赖）**：轻量词法/结构扫描 `.astro`/`.html`/`.css`，跳过 frontmatter、`<script>`/`<style>` 原始文本、`{…}` 表达式与字符串；按 `data-sf-*` 定位区块/字段的开闭标签偏移与**语法上下文**（是否位于表达式内、是否静态兄弟、是否受保护）；输出 `PageDoc`。解析失败或页面无标记 → 该页面降级为"源码 + CSS 编辑"，绝不猜测写入。
3. **编辑态画布（受控同源无脚本 iframe）**：静态壳页 `/page-editor/canvas.html`（无脚本、自带严格 meta CSP）以 `<iframe sandbox="allow-same-origin">`（**仅 allow-same-origin，不含 allow-scripts**）加载；父页面把"标记区间的静态 HTML + 当前草稿 CSS + 站点令牌变量 + 隐藏基础规则"写入壳文档现有 `#sf-canvas-root`（**不用 `document.write/open`**）；父页面用事件委托处理选中、悬停高亮、拖拽排序/按钮排序。动态绑定显示占位值，循环/条件区块显示骨架占位。视口切换 = 调整 iframe 宽度（媒体查询生效）。**兜底**：若某浏览器不支持该 DOM 访问，切到 postMessage 桥（壳页脚本、`sandbox="allow-scripts"` 不含 allow-same-origin + 严格 CSP）。
4. **属性面板**：由"区块类型 → 属性表"驱动（字段、颜色、字体、间距、圆角、边框、背景、对齐、宽度、显隐等）；写入分三类：**绑定字段**（改 `site.json` 白名单键）、**字面文本字段**（改 `data-sf-field` 元素文本）、**样式属性**（写入 `sf-custom.css` 的 `sf:blocks` 段，按全局唯一区块 ID 生成规则）。每次修改生成一个命令对象（`{type, target, before, after}`），可逆。
5. **HTML/CSS 源码面板**：与视觉编辑共用同一份文本；`.astro` 的 frontmatter 区只读（UI + 服务端校验）；正文区可编辑，保存后解析失败时画布提示"源码与画布不同步"但不阻塞编辑；MVP 原生 `textarea` + 行号。
6. **撤销/重做**：自研命令栈（`undo`/`redo`，栈上限 200 条、按内存上限裁剪；属性/排序/增删/源码输入合并防抖；不跨会话）。
7. **模板**：SiteForge v1 受限本地模板包（第 4 节），应用 = 替换可替换标记区块的源区间 + 更新令牌 + 写入 `sf:theme` 托管段；天然落回同一套源码事实源。
8. **预览**：隔离工作区真实构建预览（第 5 节），编辑态画布与真实预览职责分离。

**优点**：与源码 100% 同源、无隐藏模型；零运行时依赖、零构建、包体小（估算初始模块 ≤100–120 KB gzip，见 8.7）；完全掌控 CSP/沙箱/可访问性/Windows 行为；安全审计面小；可渐进支持 L1→L2。
**缺点**：区块模型、属性面板、拖拽/键盘、撤销栈、解析器、画布交互都要自己写；标记依赖内置模板升级（旧模板站点降级）；动态区块（循环/条件）只能做样式/显隐级编辑；源码往返的边界情况（嵌套同标签、表达式含 `>`、CRLF/BOM）需扎实单测。

### 2.4 路线 C：混合方案

- **C1 混合引擎**：L1 自研标记编辑器，L2 静态 HTML 用 GrapesJS。**不推荐**：两套数据模型/撤销/模板/测试，包体与维护成本翻倍；且 X5 已确认 L2b 仅源码/CSS + 预览 + 保存，不需要区块引擎。
- **C2 自研核心 + 轻量可插拔库**：源码面板可选 **CodeMirror 6**（MIT；`codemirror@6.0.2` 基础包约 118.8 KB gzip，`@codemirror/lang-html@6.4.12` 约 161.6 KB gzip、`@codemirror/lang-css@6.3.1` 约 94.1 KB gzip，共享模块后粗估 200–260 KB gzip——**未实测**）；拖拽可选 **SortableJS**（MIT，1.15.7，约 18.3 KB gzip，可 vendor）。**按 T1 锁定**：MVP 源码面板用原生 `textarea`（零依赖、原生撤销/输入法/可访问性/查找可用）；CodeMirror 作为 P1 **懒加载**增强（本地 vendor、单独包体预算，须重裁 T10 总量）；拖拽排序用原生指针事件 + 上移/下移按钮（可访问性要求）。
- **C3 自研编辑器 + 外部 Astro 编译器做解析**：`@astrojs/compiler@4.0.0`（MIT，Go→WASM，npm 解压约 5.3 MB）可产 AST，但打破服务端零运行时依赖且 AST 往返仍需自写区间保留。**不推荐作为 MVP 运行时**，可作为 P1 增强或验证工具。

### 2.5 画布实现方式对比（关键子决策）

| 方案 | 父页面能否直接操作 DOM | 安全边界 | 结论 |
| :--- | :--- | :--- | :--- |
| 现有 `/preview` iframe（sandbox 无 `allow-same-origin`） | 否（opaque origin） | 强（但无法可视化选中/注入） | 仅用于真实预览，**不得为画布放宽** |
| 编辑态画布：`/page-editor/canvas.html` + `sandbox="allow-same-origin"`（**无 allow-scripts**）+ 严格 CSP（meta + HTTP 头） | 是（同源）；内容脚本不执行 | 强：即使清洗遗漏 `<script>` 也不执行；壳页 CSP 禁远程/连接/表单/子框架 | **主方案（A-01）**。Phase 0 报告 v1.0：Chrome 158/Edge 159 已验证（9.6）；**Firefox 未测**，实现阶段补验 |
| `srcdoc` + `sandbox="allow-same-origin"` | 是 | 同上，但 `srcdoc` 继承父页 CSP（父页 `img-src` 允许 https），需文档内 meta CSP 收紧；`frame-src 'self'` 对 `about:srcdoc` 兼容性 | Phase 0 报告 v1.0 显示可用（T9）；作为备选，不作为默认 |
| postMessage 桥 + 受控预览壳（`allow-scripts`、不含 `allow-same-origin`） | 否（只能消息通信） | 中（壳页脚本成为信任边界；父页读 DOM 为 `null`、`event.origin` 恒为 `"null"`，只能用 `event.source === iframe.contentWindow` + `MessageChannel` 私有端口 + 严格消息 schema 校验来源；壳页 CSP 不可省） | **兜底**（A-01 主方案在 Firefox 失败或安全评审要求时启用）；Phase 0 报告 v1.0 显示桥在 Chrome/Edge 可工作（T8）；原型以桥方案演示交互（I-01） |
| 移除预览 sandbox / 加 `allow-same-origin` 到预览 | 是 | **破坏安全边界** | **禁止** |
| Shadow DOM 内渲染 | 是（同文档） | 中（需转换样式作用域） | 不推荐：站点全局选择器（`body`/`:root`/`html[data-theme]`）在 Shadow DOM 失效，媒体查询/视口模拟失真 |
| 无画布，仅源码 + 真实预览 | — | — | 不满足"可视化即时反馈"（FR-21/FR-26），不选 |

**编辑态画布的输入清洗与导航硬化（A-01/A-02、B-03；Phase 0 报告 v1.0 实验 A 的 T3/T5/T5b/T6/T7）**：

- 只允许契约内的语义标签（HTML 白名单）；剔除 `<script>/<iframe>/<object>/<embed>/<form>/<meta>/<link>/<base>/<style>`、事件属性（`on*`）、`javascript:`/`vbscript:`/`data:text/html` 地址；**`<a>` 移除 `href`**（或在点击时 `preventDefault` 阻止默认导航——Phase 0 T6 实测：同框 `<a href="/evil-target.html">` 点击可把 iframe 导航走，即使有壳页 CSP；顶层 `target="_top"` 导航被 sandbox 阻止；静态/动态 meta refresh 在 Chrome 158/Edge 159 未触发导航，但仍剔除 `<meta>`/`<base>` 作纵深防御）；移除/规避与壳页或工作台冲突的元素 `id`/`class`（只保留契约属性、`data-sf-*` 与模板 `sf-*` 类）；内联 `style` 保留但由壳页 CSP（`img-src 'self' data: blob:`）阻断远程背景图；图片地址只允许 `/preview/…`、`/site-assets/…`、`data:`、`blob:`。
- **壳页 CSP 必须保留并双通道下发**：Phase 0 T5b 显示无 CSP 时仅靠 `sandbox`（无 allow-scripts）虽能阻断脚本，但远程图片仍会加载；因此 `canvas.html` 的 CSP 是网络隔离的必要条件——**同时以 `<meta http-equiv="Content-Security-Policy">` 与 HTTP 响应头下发**（`canvas.html` 静态路由额外加头，见 7.4/8.2）；**不得用 `document.write/open` 重写文档**（T7：meta 节点会被移除，虽然 Chromium 中策略仍生效，但不得依赖该行为；写入现有 `#sf-canvas-root` 并保留壳文档结构）。
- **覆盖层与事件**：选中事件委托挂在 iframe `document` 上；覆盖层定位用 `getBoundingClientRect`，并在 iframe `scroll`/`resize` 时由父页重算（Phase 0 T3 显示覆盖层不会自动跟随滚动）；画布内链接点击必须被拦截。
- **iframe 导航守护**：监听 iframe `load`，若 `contentWindow.location.pathname !== '/page-editor/canvas.html'`（或跨源不可读）立即重建 iframe/壳页并记录安全事件；若启用桥兜底，则用 `event.source === iframe.contentWindow` + `MessageChannel` 私有端口校验。清洗器 + CSP + load 守护三保险。
- 画布中不执行任何站点脚本；真实交互（主题切换、文章列表、条件渲染）只在真实预览中体现。

### 2.6 推荐结论

**推荐路线 B（自研原生 ESM 标记契约编辑外壳）已随 T1 锁定**，配套：

- 不引入前端框架、打包工具或第三方编辑器库进运行时；服务端保持零运行时依赖；SiteForge 启动仍无需 `npm install`；
- 源码面板 MVP 用原生 `textarea` + 行号；CodeMirror 6、SortableJS 作为 P1 可选、懒加载、本地 vendor 的后续增强（需重裁 T10 预算）；
- 编辑态画布与真实预览分离；真实预览用隔离工作区真实构建（T4/T5-B）；画布主方案为同源无脚本 iframe（A-01），postMessage 桥为兜底。

**不选 GrapesJS 的核心理由**：自有组件树与 Astro 源码事实源不匹配、包体 286.5 KB gzip 超预算、带入旧依赖与供应链面。**不选 Puck/Craft 的核心理由**：React + 打包 + JSON 组件模型，与 Astro 模板/源码事实源/无构建现状冲突。

---

## 3. 页面数据模型与多框架落地

### 3.1 设计原则

1. **源码为唯一事实源**：磁盘上的 `.astro`/`.html`/`.css`/`.json` 文本是唯一真相；不存在参与构建的"页面文档/覆盖层 JSON"。视觉编辑与源码编辑读写同一份文本（FR-22）。
2. **标记契约只定位、不接管**：`data-sf-*` 属性只告诉编辑器"这个元素是一个可操作区块/字段/绑定"、以及"允许哪些操作"；不改变 Astro/浏览器的渲染语义；不引入脚本、不改变 CSS 类名、不包新容器（除纯内联无样式影响的 `<span>`，见 3.2）。
3. **编辑元数据只作缓存**：页面索引、区块映射、画布状态、撤销栈、草稿存在数据目录/浏览器本地；它们可随时由源码重建。删掉全部编辑元数据，站点仍完整可用。
4. **降级而非猜测**：解析失败、无标记、项目类型不支持时，明确降级为"源码 + CSS 编辑"或只读，不自动新建/猜测写入（FR-11、E11）。
5. **写入白名单与视觉层边界**：见 3.6 与 7.3；frontmatter 永远不被页面编辑器改写；**模板永不替换受保护/正文承载区块（B-05）**。

### 3.2 模板标记契约（`sf-contract@1`，由模板 v2 实现）

内置 Astro 模板升级为 **模板 v2**（仍由 `src/templates.mjs` 生成；**新站点使用 v2，旧站点保持原样**）。模板主体在 frontmatter 之后、页面/布局正文顶部带一行 `<!-- sf-contract:1 -->`，编辑器据此判断文件是否可做区块编辑；模板版本以 `templateVersion: 2` 区分。

**契约标识与文件标记（统一约定，R-04）**：

- **`sf-contract@1`**：**契约标识**（机器标识），用于代码常量、模板包 `manifest.json` 的 `targets[].contract`、页面索引缓存 `contract` 字段与文档中的契约版本引用。
- **`<!-- sf-contract:1 -->`**：**文件标记**，写在模板 v2 生成或项目自带的 `.astro`/`.html` 页面/布局正文顶部（frontmatter 之后）；编辑器扫描时读取该注释并映射到契约标识 `sf-contract@1`（`1` 对应 `@1`）。
- 两种写法指同一契约 v1：**契约标识一律写 `sf-contract@1`，文件内注释一律写 `<!-- sf-contract:1 -->`**；不再用「`sf-contract@1` 注释」或「项目契约 `sf-contract:1`」等混用写法。

**标记属性（全部为 HTML 属性，Astro 会原样输出到构建产物）**

| 属性 | 位置 | 语义 | 编辑器可做的操作 |
| :--- | :--- | :--- | :--- |
| `data-sf-block="<id>"` | 区块根元素（可嵌套，但嵌套仅限布局内一层；**ID 在同一站点内全局唯一**，`[a-z][a-z0-9-]{1,47}`，见 3.2.1） | 一个可选中/排序的视觉区块（如 `home-hero`、`article-prose`） | 选中、样式、显隐、调序/复制/删除/替换（按 3.2.4 操作矩阵） |
| `data-sf-block-type="<type>"` | 与 `data-sf-block` 同元素（**必填**） | 区块语义类型（模板按类型匹配，不依赖 ID）：`site-header`、`site-nav`、`site-footer`、`main`、`hero`、`section-head`、`tag-cloud`、`post-list`、`page-head`、`article-head`、`article-foot`、`prose`、`about-card` 等 | 模板匹配；属性面板按类型出字段；模板片段根元素必须声明同名字段 |
| `data-sf-required` | 区块根元素（可选布尔属性） | 结构/数据/正文承载的关键区块（如 `prose`、`article-head`、`main`、`site-header`、`site-nav`、`site-footer`、`post-list`、`tag-cloud`） | **禁止删除、复制、调序、替换**；样式可改；显隐按 3.2.4 矩阵 |
| `data-sf-replaceable` | 区块根元素（可选布尔属性） | 明确允许模板 `replace-block` 替换的**静态**视觉区块（如 `hero`、`section-head`、`page-head`、`about-card`） | 仅当同时满足"非 required、非表达式内、范围不含 `<Content`/`<slot`"时允许被模板替换；服务端做纵深校验 |
| `data-sf-field="<key>"` | 元素内容为**纯字面文本**（不含子元素、`{…}` 表达式、HTML 注释） | 可直接编辑的文本字段（key 在所属区块内唯一） | 替换其内部文本节点（保留标签与属性）；XML/HTML 转义写入 |
| `data-sf-bind="<key>"` | 元素内容**恰为** `{site.<key>}` 表达式（`key` 属于白名单：`title/description/author/brand/footer/email/github`） | 绑定到站点视觉信息（`brandFile`，默认 `src/data/site.json`） | 通过站点信息面板改 `site.json` 白名单字段；不改 `.astro` 文本；画布用当前值渲染 |
| `data-sf-image` | `<img>` 且 `src`/`alt` 为字面字符串（不是表达式） | 可替换的图片 | 改 `src`（只允许站点内素材路径 `/img/...` 等）与 `alt`；`src` 为 `withBase(...)` 表达式时不标记 |
| `hidden`（普通 HTML 布尔属性） | 区块根元素（仅 3.2.4 允许显隐的区块） | 显隐 | 增删 `hidden` 属性；**必须配合托管 CSS 强制规则**（3.2.2） |
| `data-sf-slot="<name>"` | 容器元素（可选） | 允许编辑器**内置静态区块预设**插入的槽位；页面未声明时隐式槽位 = 页面模板中 `<Base>` 的静态子元素区（不含表达式节点） | 仅用于编辑器"新增区块"预设；**v1 模板包不提供 insert-block**（4.5） |

**设计要点与限制**

- **不新增包裹容器**：`data-sf-*` 全部加在现有元素上，避免影响 `.site-main > .hero` 等子选择器与布局；唯一新增元素是 `hero-eyebrow` 内的 `<span data-sf-bind="author">`（纯内联、无样式影响）。若不希望改结构，也可将该字段保留为不可编辑。
- **动态内容不是文本可编辑字段**：`{tags.map(...)}`、`{latest.map(...)}`、`{pinned.length ? …}` 等表达式区保持原样；对应区块按 3.2.4 只支持样式与显隐，不支持改文字、调序、复制、删除、替换。文章列表的标题/摘要来自 Markdown，属于文章编辑器职责。
- **`data-sf-bind` 必须内容恰为单个表达式**：保存时只改 `site.json`，不动该元素文本；若用户手改源码把它改成别的表达式，该字段自动失效为"非可编辑"，不猜测。
- **字段文本的编辑范围（I-07）**：`data-sf-field` 只接受纯文本；若内容含子元素/表达式，解析器把该字段标为"不可编辑，需源码修改"，不会误替换。L1 可编辑文案 = **站点视觉信息（`site.json` 白名单，经 `data-sf-bind`/站点信息面板） + 显式标记的字面文本（`data-sf-field`）**；不承诺按区块修改任意文案（文章标题来自文章数据、循环内文字不可直接改）。
- **新增区块**：编辑器内置一小套"静态区块预设"（如 `text-section`、`cta`；带标记的静态 HTML，`data-sf-block` 按 3.2.1 自动分配全局唯一 ID，`data-sf-block-type` 使用预设类型、`data-sf-replaceable` 可选）；插入到显式槽位或页面根级静态子元素末尾；插入内容使用当前文件换行风格；不改 frontmatter、不引入表达式与脚本。
- **共享布局**：`Base.astro` 中的 `header`/`main`/`footer` 等区块标注 `data-sf-block` + `data-sf-required`；修改影响全站，界面必须提示"修改将影响全站"（R14），保存前展示文件清单。
- **可编辑 tokens**：`src/styles/global.css` 的 `:root` 与 `html[data-theme='dark']` 内、契约白名单内的自定义属性：`--bg --paper --ink --muted --faint --line --line-strong --accent --accent-soft --shadow --serif --sans --mono`。编辑器只替换声明值区间；字体栈/阴影做格式校验（禁止 `url()`/`expression`）。**MVP 主题令牌仅整站生效（X1）**。
- **文件名与大小约束**：`.astro` 页面/布局 ≤ 256 KB、`.css` ≤ 512 KB、`site.json` ≤ 128 KB（超出即只读并说明）。

#### 3.2.1 区块 ID 全局唯一与页面作用域（关闭 B-01）

**问题回顾**：v0.1 里区块 ID 仅单文件唯一，但区块样式规则写入整站共享的 `sf-custom.css` 并用 `[data-sf-block="<id>"]` 选择；内置模板在首页与 404 都叫 `hero`、在首页/列表页/标签页都叫 `post-list`，会导致按页设置样式时串页；同时 `scope=page` 又承诺支持页面级主题覆盖，与按页作用域无法同时落地。

**定稿方案（结合 X1 已确认口径）**：

1. **主题/令牌/主题模板在 MVP 仅整站生效**；「仅当前页面」只做标记区块替换（不含 `tokens.json`/`theme.css`）；**页面级主题覆盖移出 MVP**（P1，X1）；区块样式必须按页面作用域生效、不串页（FR-23、X1、B-01）。
2. **`data-sf-block` 的 ID 在站点范围内全局唯一**（跨 `src/pages/**`、`src/layouts/**` 与所有 `src/styles/sf-custom.css` 规则）。内置模板 v2 采用统一命名规则 **`<pageKey>-<type>`；若 `<type>` 本身以 `<pageKey>-` 开头（词根与页面键相同），则直接使用 `<type>`，不重复前缀**（R-04 定稿）：
   - 页面键：`home`（`index.astro`）、`posts`（`posts/index.astro`）、`article`（`posts/[...slug].astro`）、`tags`（`tags/[...tag].astro`）、`about`（`about.astro`）、`notfound`（`404.astro`）、`layout`（`Base.astro` 共享布局）。
   - 按此规则得到（与 3.2.4 矩阵一致）：`home-hero`、`home-tag-cloud`、`home-section-head`、`home-post-list`、`posts-page-head`、`posts-post-list`、`tags-page-head`、`tags-post-list`、`article-head`、`article-prose`、`article-foot`、`about-card`、`notfound-hero`、`layout-site-header`、`layout-site-nav`、`layout-main`、`layout-site-footer`。其中 `about`+`about-card` → `about-card`、`article`+`article-head`/`article-foot` → `article-head`/`article-foot`（前缀合并），`posts`+`post-list` → `posts-post-list`（类型不以 `posts-` 开头）。同一文件内同类型多于一个时追加 `-2`、`-3`。
   - **`data-sf-block-type` 保持语义类型**（`hero`/`post-list`/…），模板按类型匹配，不依赖 ID。
3. **区块样式只写 `sf-custom.css` 的 `sf:blocks` 托管段**，规则形如 `[data-sf-block="home-hero"] { … }`（按全局唯一 ID 归并声明、稳定排序）。因为 ID 全站唯一，规则天然只命中当前页面中的该区块；`home-hero` 与 `notfound-hero` 互不影响，`home-post-list` 与 `posts-post-list`/`tags-post-list` 互不影响。
4. **共享布局区块**（`layout-site-header`/`layout-site-nav`/`layout-main`/`layout-site-footer`）的 ID 在所有页面相同，修改它们本就是"全站生效"；UI 在选中/属性修改/保存前明确提示影响范围与涉及页面（FR-23、R14）。
5. **唯一性校验**：服务端扫描页面/布局时校验 `data-sf-block` 唯一性；发现重复 → 将该 ID 标为 `duplicate:true`，禁止对重复 ID 进行区块样式写入/模板替换，并在页面清单给出 warning（提示在源码中改为全站唯一，或回退为源码编辑）；保存/模板应用请求若新增重复 ID → 409 `BLOCK_ID_DUPLICATE` 零写入。
6. **新建/复制/插入区块的 ID 分配**：服务端按当前站点已用 ID 集合与上述同一规则生成（`<type>` 以 `<pageKey>-` 开头时直接用 `<type>`；占用则追加 `-2`…`-99`，如 `article-prose-2`、`about-card-2`）；复制区块时为新块分配新 ID（字段 key 用所在区块作用域定位，块内不变）；模板应用替换保留目标块原 ID，不引入模板包中的 ID。
7. **迁移与兼容**：模板 v2 仅用于新建站点；L2a 自带契约的项目必须遵守同一全局唯一规则才开放区块编辑；旧模板站点（L1-old）无标记，按 T2 降级为源码 + CSS 编辑（3.6）。
8. **测试**：新增跨页隔离单测与真实构建/E2E 断言（首页 `home-hero` 样式不改变 404 的 `notfound-hero`；首页 `home-post-list` 样式不改变 `posts-post-list`；AI 生成/保存时重复 ID 被拒；ID 命名规则单测覆盖前缀合并（`about-card`/`article-head`/`article-foot`）与非合并（`posts-post-list`/`home-hero`）；托管段规则解析与归并）。

> 备选（未采用）：不要求 ID 全局唯一，而在 `<body data-sf-page>` 上写页面标识并生成 `[data-sf-page="home"] [data-sf-block="hero"]` 作用域规则。该方案需给共享布局/各页面加页面标识、改写所有样式选择器与模板匹配，且共享布局的页面标识含义不清；全局唯一 ID 改动更小、模板匹配仍按类型、测试更直接，故采用全局唯一 ID。

#### 3.2.2 显隐强制规则（关闭 B-03）

**问题回顾**：内置模板的 `.site-nav`（`display:flex`）、`.section-head`（`display:flex`）、`.post-list`（`display:grid`）、`.tag-cloud`（`display:flex`）等区块根元素自带作者样式，UA 的 `[hidden]{display:none}` 会被类选择器覆盖，导致真实构建中加 `hidden` 后仍然显示。

**定稿方案**：

- 统一使用 HTML 布尔属性 **`hidden`**（不使用 `data-sf-hidden`），加在区块根元素开标签上。
- **`sf-custom.css` 增加锁定基础段 `sf:base`**（由服务端在保存/模板应用/回滚时校验并补齐，模板 CSS 不得覆盖）：

```css
/* sf:base:start（锁定：页面编辑器强制规则，保存时由服务端校验/补齐，请勿删除或修改） */
[data-sf-block][hidden] { display: none !important; }
/* sf:base:end */
```

- **模板 v2 `global.css` 同时包含同一规则**（`[data-sf-block][hidden] { display: none !important; }`），即使 `sf-custom.css` 被用户手工删除/恢复出厂也能生效；`Base.astro` 引入 `sf-custom.css`（`import '../styles/sf-custom.css';`）。
- **模板 `theme.css` 校验**：拒绝 `!important`、拒绝任何包含 `[hidden]` 的选择器（防止以同等/更高优先级覆盖）；用户手工 CSS（托管段之外）不受编辑器控制，属用户自有源码。
- **画布**：骨架画布 CSS 同样注入 `[data-sf-block][hidden]{display:none!important}`，父页面写 DOM 时保留/添加 `hidden` 属性；显隐即时生效。
- **显隐操作边界**：仅 3.2.4 矩阵中允许显隐的区块可切换；条件表达式内区块（如 `tag-cloud` 在 `{tags.length > 0 && (...)}` 内）允许加 `hidden` 属性（在元素开标签加属性不影响表达式语法）；`main`、`prose` 禁止隐藏；共享布局区块的显隐需提示影响全站。
- **验证**：真实构建/E2E 测试分别隐藏 `.section-head`、`.post-list`、`.tag-cloud`（及 `site-nav`），检查真实产物与真实预览 `getComputedStyle(...).display === 'none'`，取消隐藏后恢复原 `flex`/`grid`；单测覆盖 `sf:base` 段缺失时服务端补齐、模板 CSS 含 `!important`/`[hidden]` 被拒。

#### 3.2.3 受保护区块与可替换区块（关闭 B-05）

**问题回顾**：v0.1 中 `data-sf-required` 只约束删除，模板 `replace-block` 按类型匹配，若模板声明 `data-sf-block-type="prose"` 即可替换含 `<Content />` 的正文区块，删掉文章正文渲染。

**定稿方案（纵深防御，契约 + 校验 + plan/apply + 测试）**：

1. **受保护区块（protected）定义**（任一满足）：
   - 带 `data-sf-required`；
   - `data-sf-block-type` ∈ 数据/正文承载类型 `{prose, article-head, post-list, tag-cloud}`；
   - 区块源区间内包含 `<Content`（Astro 内容渲染组件）或 `<slot`（布局插槽，含 `<slot />`、`<slot/>`）；
   - 共享布局结构区块：`main`、`site-header`、`site-nav`、`site-footer`（这些在模板 v2 中同时带 `data-sf-required`）。
2. **受保护区块**：禁止删除、复制、调序、**模板替换**；样式可改；显隐仅 `site-nav`/`article-head`/`post-list`/`tag-cloud` 可（`main`、`prose`、`site-header`、`site-footer` 禁止隐藏）。解析器/服务端根据源码上下文实时计算，**不信任客户端或模板**。
3. **可替换区块（replaceable）**：只有**同时满足**以下条件的区块才能被模板 `replace-block` 替换：
   - 模板 v2 显式标注 `data-sf-replaceable`；
   - 不带 `data-sf-required`、不在受保护类型集合、区间不含 `<Content`/`<slot`；
   - 不在 Astro 表达式/条件/循环内部（静态兄弟元素）。
   内置模板 v2 首批标注：`home-hero`、`home-section-head`、`posts-page-head`、`tags-page-head`、`about-card`、`notfound-hero`；`article-foot` 可调样式/显隐/删除但**不标 replaceable**（避免模板无法表达上/下一篇文章链接而丢失导航）。
4. **模板片段规则**：片段根元素必须声明 `data-sf-block-type`，**不得**携带 `data-sf-block`、`data-sf-required`、`data-sf-replaceable`（应用时由服务端赋予目标块 ID/属性）；片段内不允许嵌套 `data-sf-block`。片段类型若命中**受保护类型**（`prose`/`article-head`/`post-list`/`tag-cloud`/`main`/`site-header`/`site-nav`/`site-footer`）或**不可替换保留类型**（无 `data-sf-replaceable` 的 `article-foot`）→ **模板校验阶段直接拒绝**并逐条说明。
5. **plan/apply 行为**：plan 仅对存在可替换目标的页面生成 `replace-block`；若某片段类型只匹配到非 replaceable 区块（如旧模板/自定义项目）→ 列为 warning `SKIPPED_PROTECTED` 并跳过；若整个 plan 没有任何有效变更 → 返回 422 `TEMPLATE_NO_APPLICABLE_BLOCK`（零写入）。apply 阶段再次按磁盘当前内容校验（`data-sf-replaceable` 存在、非受保护），不满足则 `PLAN_STALE`/拒绝、零写入。
6. **测试**：恶意模板声明 `data-sf-block-type="prose"`/`article-head`/`post-list`/`main` 或尝试覆盖 `data-sf-required` → 导入或应用被拒且站点零写入；模板对 `article-prose` 的替换请求被拒；`<Content />` 在替换后仍存在。E2E/单测覆盖（8.6、AC-05）。

#### 3.2.4 动态/表达式区块操作矩阵（关闭 I-03）

**定义**：
- **表达式内区块**：区块根元素的源区间位于 Astro `{…}` 表达式（含 `&&`/三元表达式分支）内部，而不是模板顶层/普通元素的静态兄弟。
- **静态可移动区块**：区块是某父元素（含 `<Base>` 的 JSX 子元素）下的完整静态元素、非受保护（不带 `data-sf-required`、不在受保护类型、不含 `<Content`/`<slot`）。
- **可调序组**：同一父元素下、**相邻**的静态可移动区块序列（表达式/其他节点会打断相邻性；嵌套区块不参与调序）。调序算法：按"该组静态区块源码区间在新顺序中的第 i 个位置接收新顺序第 i 个区块的原始文本"，其余字节不变；跨父元素、跨表达式不搬运。

**内置模板 v2 区块操作矩阵（MVP 口径；最终以模板 v2 实际标注与 Phase 0 A-12 结论为准）**

| 文件 | 区块 ID（`data-sf-block`） | type | 结构位置 | 受保护（required） | 可替换（replaceable） | 允许操作 |
| :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| `Base.astro` | `layout-site-header` | site-header | 布局 | 是 | 否 | 样式 |
| `Base.astro` | `layout-site-nav` | site-nav | 布局（header 内嵌套） | 是 | 否 | 样式、显隐 |
| `Base.astro` | `layout-main` | main | 布局，含 `<slot />` | 是 | 否 | 样式 |
| `Base.astro` | `layout-site-footer` | site-footer | 布局 | 是 | 否 | 样式 |
| `index.astro` | `home-hero` | hero | 静态兄弟（`<Base>` 子元素；与 section-head 被表达式隔开 → 不同可调序组） | 否 | 是 | 选中、样式、显隐、复制、删除、替换（调序：MVP 实际无可调序伙伴） |
| `index.astro` | `home-tag-cloud` | tag-cloud | **表达式内**：`{tags.length > 0 && (...)}` | 是 | 否 | 样式、显隐（禁调序/复制/删除/替换） |
| `index.astro` | `home-section-head` | section-head | 静态兄弟（与 hero 被表达式隔开 → 不同可调序组） | 否 | 是 | 选中、样式、显隐、复制、删除、替换（MVP 实际无可调序伙伴） |
| `index.astro` | `home-post-list` | post-list | **表达式内**：`{latest.length === 0 ? (...) : (...)}` | 是 | 否 | 样式、显隐（禁调序/复制/删除/替换） |
| `posts/index.astro` | `posts-page-head` | page-head | 静态兄弟 | 否 | 是 | 选中、样式、显隐、复制、删除、替换 |
| `posts/index.astro` | `posts-post-list` | post-list | **表达式内**：`{posts.length === 0 ? (...) : (...)}` | 是 | 否 | 样式、显隐 |
| `posts/[...slug].astro` | `article-head` | article-head | 静态（article 内） | 是 | 否 | 样式、显隐 |
| `posts/[...slug].astro` | `article-prose` | prose | 含 `<Content />` | 是 | 否 | 样式（禁隐藏） |
| `posts/[...slug].astro` | `article-foot` | article-foot | 静态（article 内，相邻块为受保护块 → 无相邻静态可移动伙伴，不调序） | 否 | 否 | 样式、显隐、复制、删除 |
| `tags/[...tag].astro` | `tags-page-head` | page-head | 静态兄弟 | 否 | 是 | 选中、样式、显隐、复制、删除、替换 |
| `tags/[...tag].astro` | `tags-post-list` | post-list | 静态元素内含 `.map` 循环（数据渲染） | 是 | 否 | 样式、显隐 |
| `about.astro` | `about-card` | about-card | 静态兄弟 | 否 | 是 | 选中、样式、显隐、复制、删除、替换 |
| `404.astro` | `notfound-hero` | hero | 静态兄弟 | 否 | 是 | 选中、样式、显隐、复制、删除、替换 |

> 说明：① 上表为模板 v2 的**预期标注**（Phase 0 A-12 将验证标记覆盖与字段覆盖；若实际模板结构微调，以标记属性为准，规则不变）；表中区块 ID 全部按 3.2.1 规则生成（`<pageKey>-<type>`；`<type>` 以 `<pageKey>-` 开头时直接使用 `<type>`，如 `about-card`、`article-head`、`article-foot`）。② `posts/index.astro` 与 `tags/[...tag].astro`、列表/标签页按 D1 共用布局/样式/模板能力，不要求专属区块。③ "页面实际可调序" 在 MVP 内置模板中可能有限（大多被表达式/受保护块隔开）；UI 对不可调序区块禁用拖拽与上移/下移按钮并说明原因，不制造"看似可拖但无效"的交互。④ 表达式内区块的 `hidden` 属性加在元素开标签（位于表达式分支内）在语法上安全，Phase 0 用真实 Astro 构建验证。⑤ 嵌套区块（`layout-site-nav` ⊂ `layout-site-header`）只支持样式/显隐，不支持调序/复制/删除/替换。

#### 3.2.5 可编辑字段与首批标注（I-07）

- L1 可编辑文案的两种来源：① `data-sf-bind` 元素（内容恰为 `{site.<key>}`，经站点信息面板改 `site.json` 白名单字段）；② `data-sf-field` 元素（纯字面文本，改 `.astro`/`.html` 文本节点）。其余文案（文章标题/摘要、循环项、表达式结果）不在可视化文案编辑范围，需源码修改或由文章编辑器/站点信息负责。
- **模板 v2 首批 `data-sf-field` 标注建议**（以 Phase 0 A-12 字段覆盖验证为准）：
  - `index.astro`：`home-section-head` 内的 `全部文章 →` 链接文字（`<a data-sf-field="section-head-more">`，保留 `href` 表达式）；其余为 `data-sf-bind`（`home-hero` 的 `title`/`description`/`author`）。
  - `404.astro`：eyebrow `404`（`data-sf-field="notfound-eyebrow"`）、`h1` 文字（`data-sf-field="notfound-title"`）。
  - `about.astro`：`h1` 文字（`data-sf-field="about-title"`）；`{site.description}` 段落可加 `data-sf-bind="description"`；`site.about` 段落通过站点信息面板编辑。
- `posts/index.astro`：`posts-page-head` 的 `h1` 文字（`data-sf-field="posts-title"`）。
  - `Base.astro`：页脚 `{site.footer}` 可加 `data-sf-bind="footer"`；品牌文字/导航来自 `site.json` 经站点信息面板编辑。
- 原型中"按区块改眉题/标题/副标题/按钮"属交互示意；最终以本契约为准（原型 v0.2 已同步标注）。

#### 3.2.6 托管 CSS 与令牌（`src/styles/sf-custom.css`）

模板 v2 的 `Base.astro` 引入新文件 `src/styles/sf-custom.css`（不存在时由保存/模板应用按需新建，白名单允许）。文件内分三个托管段：

```css
/* sf:base:start（锁定：页面编辑器强制规则，保存时由服务端校验/补齐，请勿删除或修改） */
[data-sf-block][hidden] { display: none !important; }
/* sf:base:end */

/* sf:blocks:start（由页面编辑器维护：区块属性 → 规则；按区块全局唯一 ID 归并、稳定排序；可手动编辑但保存时会被规范化） */
[data-sf-block="home-hero"] { padding-block: 26px; }
[data-sf-block="notfound-hero"] { padding-block: 12px; }
/* sf:blocks:end */

/* sf:theme:start（由模板应用写入，整段替换；scope=site 的 theme.css；仅整站） */
/* sf:theme:end */
```

- 编辑器对区块属性的修改**只写 `sf:blocks` 段内 `[data-sf-block="<全局唯一ID>"] { … }` 根规则**（声明属性白名单：`padding*`、`margin*`、`background*`、`border*`、`border-radius`、`color`、`font-family`、`font-size`、`font-weight`、`line-height`、`letter-spacing`、`text-align`、`max-width`、`width`、`gap` 等；值校验同令牌规则，禁止 `url(http…)`/`expression`/`!important`）；不触碰托管段之外的任何手工 CSS。
- 模板应用（`scope=site`）写入 `sf:theme` 段（整段替换，内容为通过校验的 `theme.css`）；`scope=page` 不写 `sf:theme`、不写 `tokens.json`（X1）。
- 未修改的区域字节级保留；托管段缺失时服务端按需插入并补齐 `sf:base`；托管段被破坏（如结束标记丢失）→ 保存/应用被拒并提示（409 `MANAGED_CSS_BROKEN`），不猜测修复用户内容。

#### 3.2.7 模板 v2 改造清单（`src/templates.mjs`）

- 所有目标页面/布局的区块根元素追加 `data-sf-block`、`data-sf-block-type`、必要时的 `data-sf-required`/`data-sf-replaceable`；`data-sf-field`/`data-sf-bind`/`data-sf-image` 按 3.2.5 标注；`Base.astro` 引入 `sf-custom.css`；`global.css` 增加 `[data-sf-block][hidden] { display: none !important; }`。
- `src/data/site.json` 与前端渲染逻辑不变；模板 v2 与 v1 的 DOM 结构/样式等价由 Phase 0 A-06 验证（标记仅为 HTML 属性，不新增布局容器）。
- 旧站点文件不自动改写；L1-old 降级（T2）。

### 3.3 编辑操作 → 源码变更映射

| 用户操作（FR） | 写入位置 | 修改方式 | 画布即时反馈 | 备注 |
| :--- | :--- | :--- | :--- | :--- |
| 选中区块 | — | 只读解析 | 高亮框（父页面覆盖层，滚动/resize 时按 `getBoundingClientRect` 重算，Phase 0 T3） | 结构大纲面板可键盘选择 |
| 修改绑定文本（标题/简介/作者/页脚等，FR-24） | `brandFile`（默认 `src/data/site.json`）白名单字段 | 改 `site.json`（JSON diff 校验只允许白名单键；保留未知键）；走统一保存事务与快照 | 画布占位值更新 | **`url` 等部署相关字段不开放**（M-04 修正）；`nav`/`about` 用结构化列表编辑；`writeBrand` 的 `url` 联动 `site.config.mjs` 不引入 |
| 修改字面文本字段（FR-21） | 当前 `.astro`/`.html` 的 `data-sf-field` 文本区间 | 替换该文本节点原文（保持标签/属性与其余字节） | 画布对应元素文本更新 | 写入前按文本节点语义转义 `& < >`；字段元素内不得含子元素/表达式 |
| 修改区块样式属性（间距/圆角/字号/颜色等，FR-21） | `src/styles/sf-custom.css` 的 `sf:blocks` 托管段（`[data-sf-block="<全局唯一ID>"]`） | 归并声明、稳定排序；仅动 `sf:blocks` 段，并确保 `sf:base` 存在 | 更新 iframe 内 `<style>` | 共享布局区块影响全站，需提示；跨页隔离由全局唯一 ID 保证（3.2.1） |
| 修改主题令牌（FR-23） | `src/styles/global.css` 对应 `:root`/dark 声明值 | 只替换值区间；颜色/字体/阴影校验 | 更新 iframe 的 CSS 变量 | 浅色/深色两套编辑入口；**MVP 仅整站生效（X1）** |
| 调序（拖拽或上移/下移，FR-20） | 页面/布局文件 | 仅在**同一父元素下相邻的静态可移动区块组**内搬运整段区块原始文本（按组内位置置换；表达式/受保护块不参与、会打断相邻组）；其余字节不变 | 画布 DOM 重排（或重渲染骨架） | 跨父元素/跨表达式/受保护/表达式内区块禁用并说明（3.2.4） |
| 复制区块 | 页面/布局文件 | 复制整段原文并把 `data-sf-block` 分配为新全局唯一 ID（`<pageKey>-<type>` 或 `-n`） | 重渲染骨架 | 仅静态可移动、非 required 区块；复制到源块之后 |
| 删除区块 | 页面/布局文件 | 删除整段原文（保守：仅删除块自身区间） | 重渲染骨架 | required/受保护/表达式内区块禁止；删除前确认；快照兜底 |
| 新增区块 | 槽位/静态子元素末尾 | 插入内置静态预设片段（按文件 EOL 规整，分配全局唯一 ID） | 重渲染骨架 | 仅编辑器内置静态预设；不得引入表达式/脚本；模板 v1 包不提供插入区块 |
| 显隐（FR-20） | 区块开标签 | 增/删 `hidden` 属性（配合 `[data-sf-block][hidden]{display:none!important}` 强制规则） | 画布 hidden 生效（强制规则同注入） | 仅 3.2.4 矩阵允许的区块；`main`/`prose` 禁止；真实构建生效（B-03） |
| 图片替换（FR-25） | `<img data-sf-image>` 的 `src`/`alt` | 替换属性值字符串 | 画布图片更新 | `src` 只允许站点内素材路径；复用现有素材库/上传 API |
| HTML/CSS 源码编辑（FR-22、T9） | 对应文件 | 源码面板提交的全文（`.astro` frontmatter 区 UI 只读且服务端逐字节校验不变） | 重新解析成功后刷新骨架；解析失败提示不同步但不阻塞编辑 | 不重排无关行；EOL/BOM 保持（3.4）；保存后引导预览验证并提供一键回滚（TR-15） |
| 应用模板（FR-30、第 4 节） | 可替换区块 + `global.css` 令牌 + `sf-custom.css`（`sf:theme`/`sf:base`） | 仅替换 `data-sf-replaceable` 区块原文（保留目标块 ID）、改令牌值、整段替换 `sf:theme`（仅 `scope=site`）；占位符按 4.5 转换/内联 | 应用后重渲染 | 应用前快照 + 清单 + 影响范围提示；受保护区块零替换（B-05） |
| 撤销/重做（FR-27） | 内存编辑态 | 命令栈（记录文件级 before/after 内容或区间补丁） | 重新渲染/回放 | 不跨会话；保存后保留至离开页面（建议） |

### 3.4 文本保真规则（写入磁盘时）

- **字节级保留**：所有修改以"原文字符串切片 + 替换/插入片段"实现，未修改区间不做任何规范化；不使用"解析→重新序列化整个文件"的路径（模板应用同样只做区间替换）。
- **编码**：只接受合法 UTF-8；拒绝含 NUL 或非法 UTF-8 的文件为只读。保留/不新增 BOM；不接受的文件明确提示。
- **换行**：检测文件主流换行（`\r\n` 或 `\n`；混合时按出现次数多者）；插入/替换片段内部换行统一为该风格；文件末尾是否带换行保持原状。
- **空白策略**：调序时按"块自身区间"原地置换；删除仅删块区间（不额外吞并用户空行）；复制/新增按原分隔风格插入。
- **保存前校验（服务端）**：UTF-8 合法性、大小上限、路径白名单、`.astro` 的 frontmatter 区与当前磁盘内容**逐字节一致**（否则 409 `FRONTMATTER_LOCKED`）、`data-sf-block` 全局唯一（重复 → 409 `BLOCK_ID_DUPLICATE`）、`site.json` 只允许白名单键变化且 JSON 合法、`sf-custom.css` 托管段标记完整且 `sf:base` 规则存在（缺失则服务端补齐写入，托管段损坏 → 409 `MANAGED_CSS_BROKEN`）、CSS 基础括号/字符串检查；不通过不写盘。
- **画布与源码一致性的边界**：骨架画布对表达式/循环显示占位；源码改动若引入新的表达式/子元素导致区块无法映射，画布对该区块标"需真实预览"，不静默显示旧内容。

### 3.5 页面索引与编辑态元数据（缓存，不是事实源）

```jsonc
// 数据目录缓存（~/.siteforge/page-editor/sites/<siteId>/cache/pages.json），可随时删除重建
{
  "scannedAt": "2026-12-16T...",
  "projectType": "astro",
  "supportLevel": "L1",              // L1 | L1-old | L2a | L2b | L3 | L4
  "contract": "sf-contract@1",
  "templateVersion": 2,
  "pages": [
    { "id": "page:src/pages/index.astro", "pageKey": "home", "title": "首页", "kind": "page",
      "rel": "src/pages/index.astro", "shared": false, "impact": "page", "blockEditing": true,
      "siteImport": true,            // 该 .astro 的 frontmatter 是否从 brandFile 导入 site（B-04）
      "blocks": [
        { "blockId": "home-hero", "type": "hero", "required": false, "replaceable": true,
          "inExpression": false, "hideable": true, "group": "index-base-static-1" },
        { "blockId": "home-tag-cloud", "type": "tag-cloud", "required": true, "replaceable": false,
          "inExpression": true, "hideable": true, "group": null }
      ],
      "warnings": [] },
    { "id": "layout:src/layouts/Base.astro", "pageKey": "layout", "title": "共享布局（全站）", "kind": "layout",
      "rel": "src/layouts/Base.astro", "shared": true, "impact": "site", "blockEditing": true,
      "siteImport": true, "blocks": [ /* layout-site-header, layout-site-nav, layout-main, layout-site-footer */ ] },
    { "id": "page-type:article", "pageKey": "article", "title": "文章详情页（页面类型）", "kind": "page-type",
      "files": ["src/layouts/Base.astro", "src/pages/posts/[...slug].astro"],
      "shared": true, "impact": "site", "blockEditing": true }
  ],
  "editableFiles": [
    { "rel": "src/styles/global.css", "kind": "css", "tokens": true },
    { "rel": "src/styles/sf-custom.css", "kind": "css", "managed": true, "exists": true },
    { "rel": "src/data/site.json", "kind": "brand" }
  ],
  "duplicateBlockIds": [],           // 发现重复 ID 时列出并禁止样式/模板操作（3.2.1）
  "warnings": []
}
```

- **PageDoc（编辑会话内存态）**：`{ pageId, pageKey, files: [{rel, kind, content, baseline:{sha256,size,mtimeMs}, eol, bom, frontmatter:{start,end,sha256}, siteImport}], blocks: BlockNode[], tokens: Token[], managedCss, parseWarnings[] }`；`BlockNode = { blockId, type, rel, start, end, openTag, parentId?, inExpression, required, replaceable, protectedReasons[], allowedOps, fields[], binds[], groups }`。由源码解析得到，不落盘为事实源。
- 页面/文件变更（外部或自身保存）后重新扫描并重建映射；未保存草稿以文件内容快照（不是基于旧映射的补丁）保存在草稿存储中，保证解析失败也能原样恢复。

### 3.6 多框架落地层级与白名单（已确认：D4、T2、T3、X5）

| 层级 | 项目/页面 | MVP 能力（定稿） | 可写文件（白名单，按项目类型计算） | 明确不承诺 |
| :--- | :--- | :--- | :--- | :--- |
| **L1 完整** | 内置 Astro 模板 **v2** 站点（`templateId=astro-journal` 且检测到 `<!-- sf-contract:1 -->` 文件标记，对应契约标识 `sf-contract@1`） | 区块可视化（按 3.2.4 矩阵）、HTML/CSS 源码（frontmatter 只读）、主题令牌（整站）、站点视觉信息、模板应用（第 4 节）、保存/回滚、隔离真实预览、文件监听、PWA | `src/pages/**/*.astro`、`src/layouts/**/*.astro`、`src/styles/global.css`、`src/styles/sf-custom.css`（可新建）、`brandFile`（默认 `src/data/site.json`，仅白名单字段）；素材走既有素材 API | 文章正文/frontmatter、`site.config.mjs`、`astro.config.mjs`、`content.config.ts`、`package.json`、依赖、脚本、lockfile |
| **L1-old 降级** | 旧版内置模板站点（无 `sf-contract` 标记；用户现有站点大概率属于此类） | **源码（`.astro` 模板主体，frontmatter 只读）+ CSS + 预览构建 + 保存/回滚 + 文件监听**；**不区块、不模板**；界面明确标注"旧模板站点：源码/CSS 编辑"；可选"升级标记"列 P1（升级前先快照） | `src/pages/**/*.astro`、`src/layouts/**/*.astro`、`src/styles/*.css`（模板已有样式，如 `global.css`；**不新建 `sf-custom.css`**，因旧模板未引入它）、`brandFile` 白名单字段；素材走素材 API | 区块可视化、模板应用（除非升级到 v2） |
| **L2a 标准** | 其他 Astro 项目（非内置模板） | 源码（`src/pages/**/*.astro`、`src/layouts/**/*.astro`、`src/components/**/*.astro` 中可定位的页面/布局）+ CSS/token + 真实预览 + 保存/回滚/文件监听；**仅当项目自带 `<!-- sf-contract:1 -->` 文件标记（契约 `sf-contract@1`）、区块 ID 全站唯一、且已引入 `sf-custom.css`（含 `sf:base` 隐藏规则）时才开放区块可视化与模板应用资格**；否则仅源码 + CSS/token | 仅 `src/pages`、`src/layouts`、`src/styles`、`src/components` 下的 `.astro`/`.css`（不含配置/内容目录）；`brandFile`（命中候选且为 JSON 白名单字段）；`public/` 素材走素材 API；`sf-custom.css` 仅对满足契约且已引入的项目开放（MVP 不主动为 L2a 修改 `Base.astro`/布局以注入 import） | 不保证所有页面可区块化；模板包仅当目标声明兼容且存在可替换区块时才可应用 |
| **L2b 收窄** | 普通静态 HTML/CSS 项目（`type=static`，根目录含 `index.html`，无构建或纯静态） | **仅源码 + CSS/token（若检出 `:root` 变量）+ 预览 + 保存/回滚 + 文件监听**；**启发式区块编辑与模板应用列 P1（X5）** | `**/*.html`（排除 outDir 与敏感/隐藏目录）、`**/*.css`；素材走素材 API；不写持久标记 | 启发式区块、模板应用（默认不开放）；复杂 JS 驱动页面 |
| **L3 有限** | Hexo / Hugo / VitePress / Docusaurus / Gatsby 等 | **MVP 仅识别 + 只读说明**（展示不可视编辑原因，可编辑范围为空；**不读写任何站点文件**）；P1 再评估主题 CSS/源码编辑（T3） | MVP：无（只读） | 区块/模板/布局源码；不改主题 JS/EJS/React 组件 |
| **L4 不支持** | SPA（React/Vue 组件驱动）、仅产物目录、无法定位页面/样式 | 只读：明确原因与支持层级；不读写站点文件；仍可回 SiteForge 正常构建/部署 | 无 | — |

**公共保护规则（所有层级）**

- **永不可写**：`node_modules/`、`.git/`、`.siteforge/`、`.astro/`、`.vercel/`、`.netlify/`、构建产物目录（`outDir` 及其候选：`dist`/`build`/`public`（仅当项目类型中它是产物，如 Hexo/Hugo/Gatsby）/`_site`/`out`/`.vitepress/dist`）、缓存/日志目录、`package.json` 与 lockfile、`astro.config.*`/`vite.config.*`/`src/site.config.mjs`/`src/content.config.ts`、`.github/`、`scripts/`、`.env*`、`*.pem/*.key/*.ppk`、`secrets.json`、`id_rsa*`、`secrets/`、`private/` 及 `isSensitiveFile()` 命中的全部路径（FR-91）。
- **`public/` 的二义性处理**：先解析项目 `outDir`（含 `detectProject` 的检测结果）。若 `outDir === 'public'` 或项目类型为 hexo/hugo/gatsby，则 `public/` 视为产物、不可写；Astro/静态目录下的 `public/` 视为静态素材源目录，仅通过素材 API 写图片（不写 HTML/CSS/JS）。
- **文件扩展名白名单**：`.astro`、`.html`、`.css`、`brandFile`（命中候选且为 JSON）；其余一律拒绝（素材走既有 `/api/media/upload`）。
- **白名单是服务端唯一裁决**：客户端传入的 `rel` 必须命中服务端按项目类型实时计算的规则，且 realpath 落在站点根内、非符号链接、非敏感文件；不依赖客户端"页面清单"。
- **页面类型（D1 已确认）**：首页、文章详情页（共享布局 + 模板）、关于页、404 页；文章列表页与标签页共用页面/布局/样式源码与区块能力（不单列专属区块）；导航/页脚等共享区块在布局层编辑并提示全站影响；不含文章正文。
- **L1-old / L3 最低要求**：正确识别、明确告知、不写入（AC-20）；项目只读时仍可查看说明并回 SiteForge 正常使用。

### 3.7 明确不做（避免过度承诺）

- 不解析/改写 TOML frontmatter、复杂 YAML、未知/嵌套字段、日期时区、多语言字段（U6）；不解析文章 Markdown 作为页面视觉；不把 `.astro` 表达式/循环"求值"成可编辑静态内容（画布只做骨架 + 真实预览）。
- 不承诺对任意第三方 Astro 项目做区块可视化（需项目满足 `sf-contract@1`、带 `<!-- sf-contract:1 -->` 文件标记且全局唯一 ID）；不承诺 L2b 静态 HTML 的区块编辑（X5，P1）；不承诺 L3 的主题布局/源码编辑（T3，P1）。
- 不编辑构建/部署配置、依赖、脚本、`.github`、`site.config.mjs`、`url` 等部署字段；不执行用户自定义命令（仅复用站点既有 `buildCmd` 在隔离工作区做预览构建）。
- 不做页面级主题覆盖（X1）、在线模板市场、URL/Git 抓取、任意网页主题直接导入、云同步、多人协作、移动端编辑、内嵌预览与预览内视口切换（X2，P1）。

---

## 4. 模板功能

### 4.1 模板模型（已确认：D2、T8、X6；X1 约束）

模板 = **一组可替换的标记区块片段 + 主题令牌覆盖 + 受控 CSS 片段 + 清单**；只决定视觉层，不携带文章内容、不携带脚本/构建配置/`.astro` 源码、不覆盖 frontmatter。模板不进入站点构建链：应用 = 把片段写入站点既有白名单文件（替换可替换的标记区块 / 写令牌值 / 写 `sf-custom.css` 的 `sf:theme` 段），结果仍是普通站点源码。

- **统一口径（关闭 B-02）**：外部模板 = **符合 SiteForge v1 受限格式的本地模板包**，**不是任意网页主题/现有主题的直接导入**，也不支持 URL/在线市场/Git 抓取。包内不含 JS、不含 `.astro`、不含外链、不写入站点图片/字体资产（仅 `assets/thumbnail.*` 作为模板库缩略图展示）。模板自带图片/字体资产写入站点列为 **P1**（见 4.8）。
- **内置模板/风格**：随仓库分发（MIT，`src/page-editor/builtin-templates.mjs` 或 JSON 数据模块），如 3–5 套令牌主题（暖纸/极简/深色强调/青绿等；整站）与区块变体包（`hero`/`section-head`/`about-card` 等可替换片段）；只读、不可删除，经与外部模板相同的校验/应用管线；「恢复出厂模板」入口列 P1（X6）。
- **外部导入模板**：用户本地 `.zip` 或文件夹，经校验进入本地模板库（数据目录），可用于兼容站点；删除模板库条目不回滚已应用到站点的文件（已应用的保存/模板快照仍可回滚）。
- **应用语义定稿**：模板应用 = 按 `data-sf-block-type` 匹配并替换**可替换区块**（`data-sf-replaceable`，3.2.3）+（仅 `scope=site`）写令牌与 `sf:theme`；**不做 insert-block**（v1 模板包不含插入新区块；编辑器内置静态预设的新增区块不属于模板应用）；**不触碰受保护区块**；**不修改 frontmatter、不写站点资产、不改 `package.json`/lockfile/配置**。

### 4.2 模板包格式 v1（`format: siteforge-page-template`, `formatVersion: 1`）

```text
paper-warm-1.0.0/
├─ manifest.json          # 必需
├─ blocks/                # 可选（至少 1 个片段或 tokens/theme 之一）：中性 HTML 区块片段（.html）
│  ├─ hero.html
│  └─ section-head.html
├─ theme/
│  ├─ tokens.json         # 可选（仅 scope 含 site）：浅色/深色令牌覆盖（白名单 token 名 + 值校验）
│  └─ theme.css           # 可选（仅 scope 含 site）：受限 CSS（写入 sf:theme 托管段）
└─ assets/
   └─ thumbnail.png       # 可选：模板库缩略图（仅展示，不写入站点；≤512 KB）
```

```jsonc
// manifest.json（示意）
{
  "format": "siteforge-page-template",
  "formatVersion": 1,
  "id": "paper-warm",            // [a-z0-9][a-z0-9._-]{0,63}
  "name": "暖纸风格",
  "version": "1.0.0",            // 语义化版本，唯一
  "license": "MIT",              // 必填（X6）：许可标识或作品授权说明
  "author": "…",                  // 建议提供、暂不强制（X6）
  "source": "…",                  // 可选：来源说明
  "description": "…",
  "scope": ["site", "page"],     // 允许的应用范围：数组，元素为 "site" | "page"；
                                  // "site" 应用全部内容（tokens/theme + blocks）；"page" 只做标记区块替换（忽略 tokens/theme，X1）
                                  // 含 tokens.json 或 theme.css 的包必须包含 "site"；含 "page" 的包必须至少有一个区块片段
  "targets": [
    { "framework": "astro", "contract": "sf-contract@1", "templateId": "astro-journal", "templateVersion": ">=2" }
  ],
  "thumbnail": "assets/thumbnail.png",
  "files": [
    { "path": "blocks/hero.html", "role": "block", "blockType": "hero", "sha256": "…" },
    { "path": "theme/tokens.json", "role": "tokens", "sha256": "…" },
    { "path": "theme/theme.css", "role": "theme-css", "sha256": "…" }
  ],
  "notes": "…"
}
```

**区块片段（`blocks/*.html`）规则**

- 每个片段文件包含**恰好一个顶层元素**作为区块根，根元素必须声明 `data-sf-block-type="<type>"`（type 必须与目标可替换区块类型匹配）；**不得**携带 `data-sf-block`/`data-sf-required`/`data-sf-replaceable`（应用时由服务端写入目标块 ID 与属性）；片段内不允许嵌套 `data-sf-block`。
- 允许的标签/属性同画布白名单子集：`section/div/header/footer/article/aside/h1–h6/p/span/a/ul/ol/li/figure/figcaption/img/strong/em/small/br/hr` 等语义标签；`class`（允许现有站点类名与模板自有 `sf-` 前缀类名）、`style`（属性白名单子集，禁止 `!important` 与远程 `url()`；允许 `var(--token)`）、`data-sf-field`/`data-sf-image`、`alt`/`title`/`aria-label`/`role`；`<a>` 仅允许站内相对/根相对 `href`（禁止协议、`//`、`javascript:`、`target`）。
- **禁止**：`<script>`、`<style>`、`<iframe>`、`<object>`、`<embed>`、`<form>`、`<input>`、`<button>`、`<link>`、`<meta>`、`<base>`、`<svg>`、事件属性（`on*`）、`javascript:`/`vbscript:`/`data:text/html` 地址、外部 `http(s)://` 或 `//` 资源、`.astro` frontmatter/表达式（`{…}`）/import/指令、`data-sf-bind`。
- **占位符**：仅允许白名单 `{{site.title}}`、`{{site.description}}`、`{{site.author}}`、`{{site.brand}}`、`{{site.footer}}`、`{{site.email}}`、`{{site.github}}`；只允许出现在**文本内容**或值恰为单个占位符的 `alt`/`title`/`aria-label` 属性中；其他键/位置拒绝。转换规则见 4.5（B-04）。
- **`theme/tokens.json`**：只允许契约白名单 token（与 3.2.6 同）；值按类型校验：颜色（`#rgb/#rrggbb/#rrggbbaa/rgb()/rgba()/hsl()` 或基本色名）、阴影（`0 18px 40px -28px rgba(...)` 形式，拒绝 `url()`/`expression`）、字体栈（逗号分隔字体名/通用族，拒绝 `url()`）、长度（`px/rem/em/%/vh/vw` 数值）；结构 `{ "light": { "<token>": "<value>" }, "dark": { "<token>": "<value>" } }`；深色键只能为白名单 token。**仅在应用范围为 `site` 时写入**；含 tokens 的包 manifest `scope` 必须包含 `"site"`；`page` 应用时忽略 tokens/theme（X1）。
- **`theme/theme.css`**：受控子集——只允许普通规则与 `@media`；禁止 `@import`、`@font-face` 远程 URL、`url(http…)`/`url(//…)`（仅允许 `data:` 图片，单条 ≤32 KB）、`expression(`、`behavior:`、`-moz-binding`、`javascript:`、`!important`、任何包含 `[hidden]` 的选择器；**选择器限定**：每个选择器必须以 `[data-sf-block-type="<type>"]`、`[data-sf-block="<id>"]` 或 `.sf-<name>` 起始，其后可跟 `.sf-<name>` / `[data-sf-…]` 复合；禁止 `html`/`body`/`:root`/`*`/任意站点类名/ID/标签选择器；写入 `sf:theme` 托管段。**仅在应用范围为 `site` 时写入**；含 theme.css 的包 manifest `scope` 必须包含 `"site"`；`page` 应用时忽略 tokens/theme（X1）。
- **资产策略（MVP）**：模板包内图片/字体**仅限 `assets/thumbnail.*` 作缩略图**，不写入站点；片段/主题 CSS 不得引用包内其他资产（只能 `data:` URI）。模板自带图片/字体写入站点为 P1（4.8）。
- **哈希**：清单列出的每个文件与内容哈希一致，且清单必须覆盖包内所有文件；**拒绝未声明文件**（`.zip` 的目录项/隐藏文件/额外条目一律拒绝）。

### 4.3 来源与导入流程

- **来源**：仅本地——浏览器选择 `.zip` 或多文件文件夹（`webkitdirectory`），或由用户把包放到本地后选择；**不做 URL/Git/在线市场抓取**，不自动联网（D2/T8）。
- **上传方式**：沿用现有"写接口必须 JSON"的约束：前端把包编码为 `{kind:'zip', fileName, base64}` 或 `{kind:'files', files:[{path, base64}]}` POST 到 `/api/page-editor/templates/import`。**大小口径（R-07 统一）**：单包原始大小/解压总量 **≤10 MB（10,485,760 字节）**；JSON base64 编码后约 **13.4 MB（10 MB × 4/3 ≈ 13.33 MiB，再加 JSON 字段/文件名开销）**；**导入请求体上限统一为 14 MB（14,680,064 字节，即 14 × 1024 × 1024）**，低于 `readJsonBody` 默认 32 MB 上限。不新增 multipart 解析（零依赖）。
- **ZIP 读取**：Node 无内置 zip 读取器；利用内置 `zlib.inflateRawSync` 实现最小 ZIP 解析器（中央目录遍历，仅支持 store/deflate），**不新增依赖**；防 zip bomb：条目数 ≤256、单文件解压 ≤2 MB、总解压 ≤10 MB、压缩比阈值（如单文件 >100:1 拒绝）、拒绝加密/分卷/不支持压缩方法、拒绝路径穿越/绝对路径/盘符/`..`/反斜杠/非法字符/重复路径（大小写不敏感比较）、拒绝符号链接条目。先写 `src/page-editor/templates/zip-read.mjs` 单测覆盖（`src/archive.mjs` 目前只有写入器）。
- **流程**：
  1. 用户选包 → 上传 → 服务端在内存/临时目录做**完整预检**（清单、路径、扩展名、大小、哈希、内容消毒、兼容性、受保护类型检查）。
  2. 任一校验失败：返回逐条错误（中文、含文件路径与原因），**不写站点、不写模板库、不落盘临时文件**（E9）。
  3. 通过：原子写入模板库 `library/templates/<id>/<version>/`（先写临时目录再 rename），记录 `record.json`（导入时间、包哈希、来源文件名、许可/作者、警告列表）；返回摘要。
  4. UI 模板库展示名称/版本/作者/许可/适用框架/缩略图/描述；可删除（仅删库，不动站点）。
- **预检 UI**：导入完成后展示"将影响什么"；真正应用前由 `templates/plan` 生成改写清单与差异预览（4.5）。
- **错误提示明确口径**：当包不符合 v1 受限格式（含 `.astro`/JS/图片/字体/外部链接等）时，逐条说明"SiteForge v1 模板包不支持 X"，避免用户误以为可导入普通网页主题。

### 4.4 校验清单（安全，全部服务端执行；v0.2 更新）

| 检查项 | 规则 | 失败结果 |
| :--- | :--- | :--- |
| 清单结构 | JSON 合法；`format`/`formatVersion` 精确匹配；`id`/`version` 正则；`license` 必填、`version` 必填、`author` 建议但可缺省（X6）；`targets` 至少一项；`scope` 数组取值合法（`site`/`page`）：含 tokens/theme.css 必须含 `site`，含 `page` 必须至少有一个区块片段；`files` 覆盖全部包内文件且哈希一致 | 拒绝 |
| 目标兼容 | `targets` 与当前站点框架/模板 ID/契约版本匹配（Astro 模板 v2 或声明目标）；应用时 `scope` 在 manifest `scope` 内 | 拒绝（应用时再校验） |
| 路径安全 | 相对 POSIX 路径、无 `..`/绝对路径/盘符/ADS（`:`）/保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）/尾随点或空格/控制字符/隐藏文件；大小写不敏感去重；拒绝符号链接条目 | 拒绝 |
| 类型白名单 | 仅 `.json`（manifest/tokens）、`.html`（`blocks/`）、`.css`（`theme/`）、`.png/.jpg/.jpeg/.webp/.avif`（仅 `assets/thumbnail.*`）；**拒绝 `.astro`/`.js`/`.mjs`/字体/其他图片等** | 拒绝 |
| 大小 | 单文件（解压后）≤ 1 MB（缩略图 ≤ 512 KB）；总解压 ≤ 10 MB；条目 ≤ 256；HTTP 请求体（base64 JSON）≤ 14 MB（对应单包原始/解压 ≤ 10 MB，计算见 4.3） | 拒绝 |
| HTML 消毒 | 标签/属性白名单；禁事件属性、脚本、表单、iframe/object/embed/link/meta/base/style/svg；禁 `javascript:`/`vbscript:`/`data:text/html`；禁外部 `http(s)://`/`//` 资源；`data:` 图片 ≤ 32 KB；禁 `{…}` Astro 表达式与 frontmatter/import（只允许白名单 `{{site.*}}` 占位符）；`<a>` 仅站内相对/根相对 `href` | 拒绝 |
| 区块标记 | 每个片段恰好一个根元素且带 `data-sf-block-type`；不得含 `data-sf-block`/`data-sf-required`/`data-sf-replaceable`/`data-sf-bind`；不得嵌套 `data-sf-block`；片段类型命中受保护/不可替换保留类型集合（`prose`/`article-head`/`article-foot`/`post-list`/`tag-cloud`/`main`/`site-header`/`site-nav`/`site-footer`）→ 拒绝并逐条说明（B-05）；同一包内 blockType 不重复（一个模板对同一类型只提供一个片段） | 拒绝 |
| 占位符 | 仅白名单键；仅文本内容或整个 `alt`/`title`/`aria-label` 属性值；未知键/未知位置拒绝 | 拒绝 |
| CSS 消毒 | 禁 `@import`、远程 `url()`、`expression(`、`behavior:`、`-moz-binding`、`javascript:`、`!important`、含 `[hidden]` 的选择器；选择器仅 `[data-sf-block-type="…"]`/`[data-sf-block="…"]`/`.sf-*` 组合；`data:` URI ≤ 32 KB；仅 `@media` 嵌套 | 拒绝 |
| 令牌 | 只允许白名单 token；值按类型校验；禁止 `url(`/`expression`/`var(` 循环注入；长度上限 | 拒绝 |
| 外链与隐私 | 任何 `http(s)://` 出现在 HTML/CSS/tokens 中（除许可/作者/来源等元信息字符串外）→ 拒绝 | 拒绝 |
| 压缩炸弹 | 条目数/单文件/总量/压缩比/嵌套归档（`.zip` 内再含 zip 等） | 拒绝 |
| 内容级敏感扫描 | 复用 `detectSensitiveContent` 的凭据模式（Token/私钥/AWS Key）命中 → 拒绝并提示 | 拒绝 |

> 校验通过后，模板库中的内容也**永不进入编辑器文档的信源上下文执行**：模板预览用 iframe `sandbox`（无脚本）+ CSP 渲染；应用时只做字符串替换与转义，不 `eval`、不拼接进可执行上下文。写入站点的内容仅限白名单文件/区间。

### 4.5 应用、占位符转换、保护规则与回滚

- **模板标识**：`id@version`；同 id 不同 version 可并存；同 `id@version` 重复导入拒绝（409，提示先删除或换版本）。模板库路径与 `siteId` 无关（可复用）；`record.json` 记录来源。
- **规划（plan）**：`POST /api/page-editor/templates/plan {siteId, templateId, version, scope:'site'|'page', pageId?}`：
  - 服务端读取模板与站点当前文件，计算每个文件的变更动作：
    - `replace-block`：仅当目标区块满足 3.2.3 可替换条件（`data-sf-replaceable` 且非受保护、非表达式内、区间不含 `<Content`/`<slot`）且 `data-sf-block-type` 与片段 `blockType` 相同。目标块保留原 `data-sf-block` ID 与原 `data-sf-replaceable` 属性，片段根元素写入目标 ID；不引入片段中的 ID。
    - `update-token`：逐 token 旧值→新值（仅 `scope=site`）。
    - `replace-theme-css`：整段替换 `sf:theme` 段（仅 `scope=site` 且模板含 `theme.css`）。
    - `ensure-base-css` / `add-file`：`sf-custom.css` 不存在时按需新建（仅当需要写 `sf:base`/`sf:theme`）。
  - **范围**：`scope=site` 作用于模板 `targets` 匹配的所有页面/布局（受 `targets` 约束）；`scope=page` 只作用于 `pageId` 对应文件、只做 `replace-block`，**不含 tokens/theme**（X1），且要求 manifest `scope` 含 `"page"`；若 `scope=page` 而模板无任何区块片段 → 422 `TEMPLATE_NOT_APPLICABLE_TO_PAGE`。
  - **受保护/不可替换目标**：只命中非 replaceable 区块或受保护区块的片段 → 列入 `warnings[]`（`code:'SKIPPED_PROTECTED'`/`'NO_REPLACEABLE_TARGET'`，含 pageId、blockId、reason）并跳过；若整个 plan 无任何有效变更 → 422 `TEMPLATE_NO_APPLICABLE_BLOCK`（零写入）。
  - **返回**：`{planId, expiresAt, changes:[{rel, action, blockId?, before, after, diffSummary}], impacts:[{pageId, title}], warnings[], requiresConfirm}`；plan 存内存（10 分钟过期）；涉及共享布局时 `impacts` 列出受影响页面。
- **占位符转换（B-04 定稿，核心实现规则）**：
  - **目标为 `.astro` 且 frontmatter 已导入 `site`（指向站点 `brandFile`）**：`siteImport === true` 的判定——解析目标文件 frontmatter，存在默认导入且绑定标识符恰为 `site`、import 说明符相对目标文件解析后的真实路径等于站点 `brandFile` 的真实路径（默认 `src/data/site.json`；候选 `brandFile` 按 `readBrand` 同源确定）。转换：文本内容中的 `{{site.<key>}}` → `{site.<key>}`（Astro 表达式）；若某元素文本内容去空白后**恰为**单个占位符，则同时在该元素上加 `data-sf-bind="<key>"`（成为可绑定字段）；占位符作为整个 `alt`/`title`/`aria-label` 属性值时 → 属性改写为 `alt={site.<key>}` 表达式。`{site.*}` 由 Astro 自动转义。
  - **目标为 `.astro` 但未导入 `site`（如内置 `404.astro`、`posts/index.astro`、`posts/[...slug].astro`、`tags/[...tag].astro`）**：**不补 import、不改 frontmatter**（frontmatter 字节不变是硬约束）；`{{site.<key>}}` → 按当前 `brandFile` 中 `<key>` 的白名单值做 **HTML 转义后内联为字面文本**（属性值内按属性语义转义）；不加 `data-sf-bind`；在 plan 的 `warnings[]` 记录 `code:'SITE_PLACEHOLDER_INLINED'`（含 rel/key），UI 明示"该页面未导入 site，占位符已按当前站点信息内联，后续修改站点信息不会自动同步该区块"；若键值为空/缺失 → 内联空串并记 `PLACEHOLDER_EMPTY` warning。
  - **目标为静态 `.html`（L2b）**：一律按 `brandFile` 当前值 HTML 转义内联；不加表达式/绑定。
  - **完整性**：apply 后服务端断言生成文本中不残留 `{{site.` 且不产生未定义 `site` 引用；否则拒绝并零写入。
  - **为什么选内联而非补 import**：补 import 会改写 `.astro` frontmatter，违反 T9/AC-21 的 frontmatter 字节不变约束与"frontmatter 只读"承诺；内联是纯文本替换、可被真实构建验证、最安全。代价（站点信息后续不自动同步）在 plan/UI 中明确告知。
- **应用（apply）**：`POST /api/page-editor/templates/apply {siteId, planId, requestId, lockId, expected:{rel: sha256}}`：
  - 校验写锁、任务空闲、站点租约；重新校验 plan 与磁盘哈希（不一致 → `PLAN_STALE`）；**重新校验目标区块仍满足可替换条件**（不满足 → 拒绝/`PLAN_STALE`，不替换）；对涉及文件生成**应用前快照**（新增文件记录 `existed:false`）；按 plan 生成新全文（仅替换对应区间/托管段/令牌值，其余字节保留；`sf:base` 由服务端确保）；走统一多文件保存事务（journal + 原子写 + 失败回滚，6.2）；返回 `{snapshotId, files:[新基线], appliedTemplate:{id,version}, warnings}`。
  - **保存前校验**：`data-sf-block` 全局唯一；`.astro` frontmatter 字节不变；`sf:custom.css` 托管段完整。
  - `scope=site` 可改站点页面/布局（仅可替换块）/令牌/`sf:theme`；`scope=page` 仅替换该页面的可替换区块（不含 tokens/theme）；共享布局区块的影响范围在 `impacts` 中列出。
- **回滚**：
  - 立即撤销：应用前的快照可一键回滚（走版本回滚流程，回滚前再快照当前状态）。
  - 元数据：数据目录 `sites/<siteId>/cache/applied-templates.json` 记录最近应用的模板（id/version/snapshotId），仅用于 UI 展示"当前风格"；**不是事实源**，删除无影响。
- **模板与项目/页面数据的关系**：模板库独立于站点；站点只保存应用后的源码；页面不保存"模板引用"作为构建依赖；同一模板可应用到多个站点；删除模板库不影响已应用的站点。
- **不提供**：insert-block（v1）、模板依赖解析、模板内脚本执行、模板自动更新。

### 4.6 合规示例包端到端样例（B-02）

以下示例满足 T8 与 4.4 全部规则（无图片/字体资产写入、无任意类选择器、无 `.astro`/JS/外链）：

```text
paper-warm-1.0.0/
├─ manifest.json
├─ blocks/hero.html
├─ blocks/section-head.html
├─ theme/tokens.json
├─ theme/theme.css
└─ assets/thumbnail.png          # 仅展示
```

```jsonc
// manifest.json
{
  "format": "siteforge-page-template",
  "formatVersion": 1,
  "id": "paper-warm",
  "name": "暖纸风格",
  "version": "1.0.0",
  "license": "MIT",
  "author": "SiteForge 示例",
  "description": "暖纸色调 Hero 与章节标题；整站令牌 + 页面级区块两用",
  "scope": ["site", "page"],
  "targets": [
    { "framework": "astro", "contract": "sf-contract@1", "templateId": "astro-journal", "templateVersion": ">=2" }
  ],
  "thumbnail": "assets/thumbnail.png",
  "files": [
    { "path": "blocks/hero.html", "role": "block", "blockType": "hero", "sha256": "<sha256>" },
    { "path": "blocks/section-head.html", "role": "block", "blockType": "section-head", "sha256": "<sha256>" },
    { "path": "theme/tokens.json", "role": "tokens", "sha256": "<sha256>" },
    { "path": "theme/theme.css", "role": "theme-css", "sha256": "<sha256>" },
    { "path": "assets/thumbnail.png", "role": "thumbnail", "sha256": "<sha256>" }
  ]
}
```

```html
<!-- blocks/hero.html：单根元素；仅 data-sf-block-type + 允许的属性；占位符仅白名单键 -->
<section class="hero sf-hero" data-sf-block-type="hero" style="padding-block: 34px; background: var(--paper);">
  <span class="hero-eyebrow sf-hero-eyebrow">{{site.author}} · 个人站点</span>
  <h1>{{site.title}}</h1>
  <p>{{site.description}}</p>
</section>
```

```css
/* theme/theme.css：选择器仅 [data-sf-block-type="…"] / .sf-* 组合；无 !important；无 [hidden] */
[data-sf-block-type="hero"] { padding-block: 34px; }
[data-sf-block-type="hero"] .sf-hero-eyebrow { color: var(--accent); letter-spacing: 0.08em; }
```

```jsonc
// theme/tokens.json（整站令牌；仅 scope=site 生效）
{ "light": { "--accent": "#b45309", "--paper": "#fbf7ef" }, "dark": { "--accent": "#f59e0b" } }
```

**端到端期望行为**：
1. 导入预检通过 → 入库；若把 `hero.html` 改为含 `<script>`/`.astro`/外部图片或 `theme.css` 使用 `.hero-title`/`!important`/`[hidden]` → 预检逐条拒绝、模板库与站点零写入。
2. `plan scope=site`：首页 `home-hero`、404 `notfound-hero` 与各自 `section-head` 被列为 `replace-block`（保留原 ID）；`global.css` 令牌被更新；`sf:theme` 段整段替换；`impacts` 列出 首页/404。
3. `plan scope=page` + `pageId=首页`：仅 `home-hero`/`home-section-head` 被替换，不含 tokens/theme（X1）；404 不受影响。
4. 对未导入 `site` 的目标（例如模板针对 `hero` 应用到 404，或对列表/标签页 `page-head`）：占位符按当前 `site.json` 值内联，plan 带 `SITE_PLACEHOLDER_INLINED` warning；apply 后真实构建成功，无未定义变量。
5. 应用前自动快照；应用后真实构建/预览通过；可一键回滚。
6. 模板若声明 `blockType:"prose"`/`"post-list"`/`"main"` 或尝试替换受保护区块 → 导入/预检直接拒绝；计划阶段跳过受保护目标并给出 warning；全部无有效变更则 422 零写入。

### 4.7 版权提示与隔离

- 清单**强制 `license` 字段**、`version` 必填（X6）；模板库列表与导入确认界面显示名称/作者/许可/来源，并提示："请确认你拥有该模板的使用与分发权利；SiteForge 不对模板内容主张权利，也不对模板的合法性做实质审查。"
- 不提供在线模板市场、不自动联网抓取、不做模板间依赖解析、不执行模板代码；模板内作者声明文本不注入站点页面（避免版权/内容注入）。
- 模板缩略图在编辑器 UI 用 `<img>` 加载本地模板库文件（经 `/api/page-editor/templates/:id/:version/asset?path=assets/thumbnail.png` 返回，校验路径在库内、仅允许图片、`nosniff`；本地数据不出本机）。
- 版权/许可记录随模板库保存；"把当前页面另存为模板"（导出）列 P1，导出时自动带上选择的 license 与作者字段。

### 4.8 外部模板导入限制与后续扩展路径（B-02）

- **v1 明确不支持（拒绝并说明，不是待定）**：任意网页/HTML 主题直接导入；现有主题包/市场模板；`.astro` 片段或组件；JS/脚本/表单/iframe；远程字体/图片/CDN 等外链；模板自带图片/字体写入站点；URL/Git 抓取；模板内 `@import`/全站类选择器覆盖；insert-block 插入新区块；模板依赖解析。
- **为什么**：外部模板视为不可信输入；不含脚本/`.astro`/资产写入才能保证"不把项目改坏"与预检可验证（T8 已确认）；网页主题通常含任意 CSS 选择器、脚本、字体图片资产与 HTML 结构，无法安全映射到模板 v2 标记契约。
- **后续扩展路径（P1，逐项评审后另行确认）**：
  1. **模板资产写入（T8 备选）**：`public/sf-templates/<templateId>/<version>/` 写入清单声明的图片/字体，需资产类型白名单、大小/数量上限、哈希清单、引用重写、快照与回滚、删除模板时的清理策略；`formatVersion` 升级或可选字段启用。
  2. **insert-block / 新增区块槽位**：模板声明 `data-sf-slot` 与新增片段，需解决 ID 分配、默认位置、重复应用幂等与回滚。
  3. **L2b/主题 CSS 可编辑的 L3**：按 T3/X5 的 P1 评估，不改变 v1 模板包规则。
  4. **导出"我的模板"**：把当前可替换区块 + 令牌 + `sf:theme` 导出为符合 v1 的本地包。
  5. **模板格式版本化**：`formatVersion` 递增；旧版本 v1 包保持可导入；不静默放宽 v1 限制。

---

## 5. 预览与构建

### 5.1 双层预览的职责划分（已确认：D6/T4、X2、T10）

| 层 | 名称 | 数据来源 | 是否真实构建 | 网络/脚本 | 用途 | 预算 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 编辑态 | 骨架画布（Canvas） | 当前草稿源码 + 标记契约 + 真实 CSS + 强制隐藏规则 | 否 | iframe 禁脚本；壳页 CSP 禁远程/连接 | 选中、即时属性反馈、排序/增删、源码联动、视口切换（桌面/平板/手机宽度） | 打开页面 ≤ 1.5 s（NFR-PERF） |
| 真实预览 | 独立预览（Preview） | 隔离工作区的真实构建产物（含未保存草稿） | 是（站点既有构建命令，T5-B 工作区依赖） | 与现有 `/preview` 同等 sandbox（允许站点自身脚本/样式/外链资源） | 确认最终效果、给作者验收 | 不设总时长上限；展示阶段/耗时/可取消 |

> ① 编辑态画布的骨架与真实产物在动态区块（文章列表/标签/条件渲染）上**会有视觉差异**，UI 需在画布上标注"骨架预览，最终效果以真实预览为准"。② **打开方式（X2）**：MVP 独立真实预览以**新标签页**（`window.open(url, '_blank', 'noopener')`）打开，提供"重新构建/刷新"与"复制预览链接"；**内嵌预览与预览内视口切换列 P1**；视口切换在编辑态画布中提供。③ 真实预览是用户站点自身产物，允许加载用户站点源码自带的外部资源（T10/X4）；编辑器自身代码不发起任何第三方请求。

### 5.2 预览构建隔离方案（已确认：T4、T5-B）

| 方案 | 做法 | 是否污染源文件/依赖 | 崩溃/断电风险 | 兼容性 | 结论 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **A 就地临时写入 + 快照回滚** | 把草稿文件写入站点真实目录 → 用现有 `runBuild` 构建到真实 `dist` → `finally` 还原文件 | 构建期间**是**（源文件）；安装写站点依赖 | 高：进程被杀/断电/磁盘满可能残留草稿或回滚失败；外部编辑器/监听会看到中间态 | 最好 | **不选**（与"不把项目改坏"硬冲突） |
| **B 隔离工作区副本构建（已确认 T4）** | 在数据目录维护站点工作区副本（排除敏感/产物/依赖），叠加草稿文件，在工作区内运行既有 `buildCmd`，产物发布到预览目录并通过新路由提供访问；依赖按 **T5-B** 只在工作区准备/安装 | **否**（正式源文件、`node_modules`、`package.json`、lockfile 全程只读不写） | 低：最坏只损坏数据目录内工作区/预览目录；站点零改动；产物发布用原子 rename | 中高：相对路径的 Astro/Vite/VitePress/静态项目可工作；硬编码绝对路径或依赖 `.git` 语义的构建可能失败（需 Phase 0 验证并明确报错） | **已确认采用** |
| **C 临时输出目录构建** | 只把草稿写临时文件，让构建器输出到临时 `--outDir` | 否 | 低 | 低：各框架输出目录参数不统一（`buildCmd` 是用户配置的 shell 命令），且 Astro 仍从真实源目录读文件 | 不选（无法通用） |
| **D 只做编辑态画布，不做真实构建预览** | — | 否 | — | — | 不满足 U7/FR-50 |

#### 5.2.1 工作区布局与同步算法（团队建议）

**目录布局（数据目录内）**

```text
~/.siteforge/page-editor/sites/<siteId>/preview/
├─ workspace/                    # 可复用的隔离工作区（站点源码副本）
│  ├─ ...（站点源码副本，排除 .git/.siteforge/outDir/.astro/.vercel/.netlify/logs/cache/敏感文件/tmp）
│  ├─ package.json / 锁文件       # 来自站点源的副本；安装只可能修改工作区副本，绝不动站点文件
│  ├─ node_modules/              # 仅由 T5-B 在工作区内安装产生（工作区自有；可跨预览复用）
│  └─ ...
├─ deps.json                     # 依赖准备记录：{manager, depsKey, installedAt, ok, error?}
└─ previews/
   └─ <previewId>/               # 已发布的构建产物（不可变；保留最近 2 个）
      ├─ index.html
      └─ ...
```

**同步算法（每次预览构建开始时，在任务锁内串行执行）**

1. **计算站点"可构建源文件清单"**：`walkFiles(site.path)`，排除 `.git`、`.siteforge`、`node_modules`、`site.outDir`（按项目类型解析后的产物目录绝对路径）、`.astro`、`.vercel`、`.netlify`、缓存/日志目录、临时文件（`*.tmp`、`.sf-*`）以及 `isSensitiveFile()` 命中的文件（**预览工作区也不复制 `.env`/密钥**；若构建依赖站点环境变量/密钥文件，构建会失败并说明；不把密钥复制过去）；`public/` 仅在项目类型中属于源目录时包含。不跟随符号链接；统计大小，超过阈值（如 200 MB / 50,000 文件）时给出明确错误而不盲目复制。`package.json` 与锁定文件作为源文件复制到工作区（它们是构建所需）。
2. **增量同步到 `workspace/`**：按 `(rel, size, mtimeMs)` 快速比较，变化/新增则复制（先写临时文件再 rename）；删除工作区中源清单已不存在的源文件；**保留 `node_modules/` 与 `deps.json`**；不保留/不信任站点中可能残留的其他文件。**同步排除工作区自身缓存/产物/依赖**：`workspace/.astro`、`workspace/node_modules/.astro`、`workspace/node_modules/.vite`、`workspace/dist`、工作区 `package-lock.json`（T5-B 安装生成）均不进入站点源清单、不回写站点；清理/重建工作区时一并清理（Phase 0 报告 v1.0 §3.3）。
3. **依赖准备（T5-B 定稿，绝不写站点）**：
   - 站点无 `package.json`：无需依赖准备；若 `buildCmd` 为空且工作区 `<outDir>/index.html` 存在 → 直接发布（静态站点特例，见 5.3）。
   - 站点有 `package.json`：计算 `depsKey = sha256(工作区 package.json + 锁文件内容 + 包管理器 + platform + lockfileVersion)`；若 `deps.json.ok === true && deps.json.depsKey === depsKey && workspace/node_modules 存在且通过依赖预检` → 复用，不安装。
   - **依赖预检（Phase 0 报告要求，构建前显式执行）**：检查 `workspace/node_modules` 存在、是真实目录（非符号链接/junction、非悬挂）、关键可执行文件/包（至少 `node_modules/.bin` 与站点构建所需的核心包）可读；**不能只靠构建失败发现缺依赖**（Phase 0 实测：悬挂 junction 仍可创建、构建只报 `'astro' 不是内部或外部命令`）。预检不通过 → 不启动构建，直接返回 `DEPS_UNAVAILABLE` 并提示重试准备依赖或回 SiteForge 构建（若预检发现 `node_modules` 是链接/悬挂 → 拒绝并记录，不跟随到站点）。
   - 否则在**工作区内**（`cwd = workspaceRoot`）按现有 `build.mjs` 相同的包管理器检测与安装命令策略执行安装（npm/pnpm/yarn/bun；沿用 10 分钟超时与日志），**只可能写 `workspace/node_modules` 与 `workspace` 内的锁文件**；包管理器全局缓存沿用用户默认（不写站点目录）。安装阶段可取消；onError 记录 `deps.json` 失败状态。
   - **禁止**：在 `site.path` 执行任何安装命令；把 `workspace/node_modules` 设为指向 `site/node_modules` 的 junction/符号链接（构建工具缓存如 `node_modules/.vite` 可能经联接回写站点依赖目录，违反"不写站点 `node_modules`"；同时避免站点依赖被并发构建影响）；把工作区锁文件写回站点。
   - **失败时（T5-B 报错口径）**：任务失败并标记 `code:'DEPS_UNAVAILABLE'`，界面明确提示"预览工作区的依赖未准备成功：请重试准备预览依赖，或回到 SiteForge 构建/部署；页面编辑器不会写入站点的 node_modules / package.json / 锁文件"，保留草稿与源文件不变；**T5-B 安装失败时保留工作区以便重试**、不影响站点；可修正后重试。不提供"改为在站点安装"的回退（T5-B 已确认；如需回到 SiteForge 构建使用站点自身依赖，由用户自行在 SiteForge 操作）。
   - **浅 junction 农场（不采用，仅记录为未来可选优化）**：若未来需要复用站点已有 `node_modules` 以节省时间/磁盘，Phase 0 已验证"浅农场"（`workspace/node_modules` 为真实目录，对站点 `node_modules` 的每个顶层目录建 junction、跳过 `.astro/.vite/.cache`，普通文件如 `.package-lock.json` 复制；evidence JSON：246 个顶层目录 junction + 1 个文件复制、挂载 126 ms、构建 3,999 ms、站点零写入）可行；但**当前已确认口径为 T5-B 且不 junction 复用站点依赖**，浅农场不进入 MVP，若将来启用须校验链接目标存在、依赖升级后重建链接，并保持站点零写入断言。
   - **不复制站点 node_modules**：避免体积与跨平台链接问题、避免构建写入站点依赖；首次预览需安装依赖（较慢，UI 提示阶段与耗时）；工作区 `node_modules` 持久保留供后续预览复用。
4. **叠加草稿**：把请求携带的草稿文件（仅白名单类型/路径；数量 ≤ 30、单文件 ≤ 256 KB、总量 ≤ 2 MB；先按 7.3 校验路径与内容规则，frontmatter 不变仅在保存时强校验；草稿仍需通过路径/大小/UTF-8 校验）写入 `workspace/<rel>`（覆盖副本文件；草稿新增文件同样写入）。草稿文件仅写工作区，不写站点。
5. **构建**：先通过上款**依赖预检**再调用 `runBuildAt(workspaceRoot, site, job, { install:false, updateSite:false, signal })`；复用现有构建命令、超时（构建 20 分钟）、日志格式、产物 `index.html` 校验；`job` 日志阶段标注 `[预览]`；**不更新** `site.lastBuildAt` 等站点记录；成功返回 `{outDir, files, size, duration}`。若 `buildCmd` 为空：工作区无产物时直接报错"该站点没有构建命令，无法预览"；静态项目（`outDir='.'` 或 `public` 且已有 `index.html`）可直接把工作区对应目录作为产物发布（校验 `index.html`）。
6. **发布产物**：把工作区内产物目录原子移动到 `previews/<previewId>/`（同卷 rename；若跨卷则复制到临时目录再 rename）；在内存注册 `previewId → {siteId, outDir, pagePath, createdAt, size, files}`；清理超过保留数的旧预览目录（保留最近 2 个成功预览）；返回 `previewId`、`previewUrl`（`/page-editor-preview/<siteId>/<previewId>/<pagePath>`）。
7. **失败/取消/异常**：不发布预览；工作区保留供下次增量同步；不影响站点源文件/依赖；`job` 记失败原因；已产生的旧预览仍可用（UI 明确"预览结果以最近一次成功构建为准"）；启动时清理过期预览目录与未完成发布目录。
8. **并行/锁**：整个过程在 `startJob({type:'preview-build', meta:{siteId, origin:'page-editor'}})` 内执行 → 与 SiteForge 的构建/部署/回滚共用 `runningBySite` 互斥；同一站点同时只允许一个预览构建；不同站点可并行。

#### 5.2.2 数据安全说明与验证（关闭 B-06）

- **写入边界**：一次预览构建的写操作只发生在 `~/.siteforge/page-editor/sites/<siteId>/preview/` 与 jobs 日志/状态（内存）；**对站点目录（源文件、`node_modules`、`package.json`、lockfile、配置、`.git`）零写入**；不更新 `site.lastBuildAt`。
- **依赖准备**：只在 `workspace/` 内执行安装；工作区内的 `package.json`/lockfile 是副本，安装可能修改它们也只影响工作区；站点锁文件不受影响。
- **验证**：单测/E2E 在预览构建前后对站点目录做文件树哈希快照（排除无，全量对比源文件 + `node_modules` + `package.json` + lockfile），断言完全一致；注入"缺依赖/安装失败"场景断言报错且站点依赖不变（AC-10）；注入构建脚本尝试写 `../` 或站点路径（测试 fixture 仅验证工作区 cwd 与隔离，不阻止站点 `buildCmd` 本身的合法行为，但工作区不在站点目录内）。
- **Phase 0 报告 v1.0 已验证（实验 B；Windows 11 / Node v22.23.4 / npm 10.9.9 / Astro 5.18.2 本地 npm 缓存离线安装；Firefox 与联网安装未测）**：**以下耗时数值均以实验 B 的本地实测记录为准（单位 ms；原始记录不随公开仓库发布，摘要见 [Phase 0 验证报告](phase0/validation-report.md)）；正文约数按四舍五入到 0.1 s 标注**。
  - **T5-B 工作区独立安装**：`npm install --offline --no-audit --no-fund --ignore-scripts`（在 `workspace/` 内，热缓存 **5,387 ms ≈ 5.4 s**、277 包、约 138.6 MB/138,588,696 B）→ `npm run build` 成功（**3,928 ms ≈ 3.9 s**，`dist` 11 个文件）→ 与就地构建（**3,809 ms**）**逐文件 sha256 全同**；草稿叠加生效（首页含草稿标题、新增 `sf-draft.txt` 200、缺失 404）、预览路由同 `/preview` sandbox CSP；**站点源文件 diff = 0、站点 `node_modules` diff = 0、lockfile diff = 0、站点无 `dist`**。
  - **单 junction 模式对照（不采用）**：`workspace/node_modules` 为指向 `site/node_modules` 的单个 junction 时构建也能成功（**3,898 ms**），但 Astro/Vite 缓存会穿过 junction **向站点真实 `node_modules` 写入 14 个条目**（`.astro/data-store.json`、`.vite/deps/*` 等）——直接证明"不 junction 复用站点依赖、采用 T5-B 独立安装"的必要性（测试后已删除该临时站点缓存并恢复基线）。
  - **浅 junction 农场（不采用，仅未来可选优化）**：246 个顶层目录 junction + 1 个文件复制（`.package-lock.json`；挂载 **126 ms**），构建成功（**3,999 ms ≈ 4.0 s**）、站点 `node_modules` diff=0、`dist` 与就地构建一致；按 T5-B 定稿不进入当前方案。
  - **缺依赖与悬挂 junction**：工作区无 `node_modules` 时构建 exit 1（**497 ms ≈ 0.5 s**，错误 `'astro' 不是内部或外部命令…`）；指向不存在目标的悬挂 junction 也能被成功创建并同样构建失败（**471 ms**，exit 1）→ **必须做依赖预检**（见 5.2.1 步骤 3），不能依赖构建报错发现依赖问题。
- **已知限制（必须在 UI/文档中说明）**：
  - 站点构建配置若硬编码了站点绝对路径、依赖 `.git` 目录内容（预览工作区不含 `.git`）、或依赖站点目录内敏感环境文件，预览可能失败或与正式构建有差异；失败时展示日志并建议回 SiteForge 构建。**不提供"就地写入"降级**。
  - 预览工作区会占用数据目录磁盘（源副本 + 独立安装的依赖）；提供"清理预览工作区"入口与大小显示（P1）。
  - 首次预览需在工作区安装依赖（可能数分钟；离线/无网络且缓存不可用则失败报错）；站点正式构建仍需用自己的依赖再装一次（T5-B 已确认）。
  - 文件复制成本与站点规模线性相关；基准站点（≤300 文件）预计毫秒级（Phase 0 实测）；大站点可选用"未变文件硬链接"优化，但硬链接有构建器误改源文件的风险，MVP 不使用。

### 5.3 构建触发、任务、取消与进度

- **触发**：编辑器"预览"按钮 → 客户端收集当前编辑状态的**全部脏文件**（相对基线有变化的页面/布局/CSS/`site.json`，以及模板应用尚未保存的新增文件）→ `POST /api/page-editor/sites/:siteId/preview-build {requestId, pageId, files:[{rel, content}]}`；服务端校验写锁、路径白名单、大小、内容规则（草稿不写站点，但同样不能越权读站点外/敏感路径），然后创建任务。
- **与任务锁**：`startJob` 内部 `assertSiteFree` 检查 `runningBySite` **与站点租约**（6.7）。SiteForge 正在构建/部署该站点 → 409 `SITE_BUSY`（编辑器提示"站点正在构建/部署，请等待"）；预览构建进行中 → SiteForge 侧再发起构建/部署按现有机制得到 409；预览结束（成功/失败/取消/超时）自动释放。
- **取消**：`POST /api/page-editor/sites/:siteId/preview-build/:jobId/cancel`（校验站点、任务归属与类型、发起者会话持有写锁或同一会话）→ `cancelJob(job)` 触发取消回调：`build.mjs` 的 `execLogged` 接受 `AbortSignal`，触发时 `killProcessTree(child.pid)`（Windows 用 `taskkill /T /F`，POSIX 杀进程组），任务置 `canceled`，清理临时产物；安装阶段执行中的进程同样可取消。现有 SiteForge 任务不暴露取消按钮（不改变现有行为）。
- **超时**：沿用现有限时（依赖安装 10 分钟、构建 20 分钟）；超时按失败处理并展示阶段/日志入口。
- **进度与日志**：写入 `job.logs`（阶段：同步工作区 → 准备依赖 → 生成构建 → 校验产物 → 发布预览），前端编辑器独立轮询 `GET /api/jobs/:id?since=<seq>`（不劫持 SiteForge 的全局 `watchJob`；避免覆盖工作台任务浮窗）。为避免 SiteForge 工作台把预览任务误显示为构建任务，在 `job.meta.origin='page-editor'` 标记，并在 `listJobs`/`bootstrap`/`recoverRunningJob` 的展示与恢复中过滤掉 `preview-build`（小改动，补测试；`/api/jobs/:id` 仍可取）。
- **幂等**：`requestId` 去重（同一 requestId 重复提交返回同一 `jobId`；任务完成后重复提交返回最近结果）；连点"预览"单飞。
- **构建期间继续编辑**：允许；预览结果标注"基于提交预览时的草稿"；再次点击预览会重新提交最新的全部脏文件（若上一预览任务仍在跑，按钮显示"构建中/可取消"，不并发）。
- **构建产物与 SiteForge 正式构建**：工作区构建不改 `site.lastBuildAt`/`lastDeploy*`；不触碰真实 `dist/`；正式构建/部署仍读磁盘已保存内容（D6）。注意：`runBuild` 现有"无构建命令且已有产物时跳过构建"逻辑在预览不会命中（工作区无产物，且无 `buildCmd` 时明确报错；静态项目特例见 5.2.1 步骤 5）。
- **保存与部署的边界**：保存不会自动构建/部署；预览不会保存/部署；编辑器不提供部署入口；保存成功后界面提供"返回 SiteForge 构建/部署"（hash 路由到 `#/deploy` 或提示用户自行前往）。

### 5.4 预览路由与隔离（含 X2 打开方式）

- **新路由**：`GET /page-editor-preview/<siteId>/<previewId>/<path…>`（不挂在 `/api` 下，与现有 `/preview` 一样**无需令牌、只读**；受全局 Host 校验；M-11）。
  - 校验：`siteId` 必须是 `findSite` 已知站点；`previewId` 必须存在于服务端内存注册表且归属该站点（随机 16 hex；未注册 → 404，不接受任意路径/目录猜测）；`path` 用 `safeJoin(previewOutDir, rel)` + realpath 校验 + `isBlockedRelPath`（复用同一套 `isSensitiveFile`/`BLOCKED_PATH_PARTS`）；拒绝目录列表；目录请求回落到 `index.html`；不存在返回 404（可选回落 404.html，与现有预览一致）。
  - 响应头：HTML/SVG/XML → `PREVIEW_SANDBOX_CSP`（**与现有完全相同，不加 `allow-same-origin`、不加 `allow-top-navigation`**）；其它资源 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`；不带 CORP（沙箱文档需加载自身的 CSS/图片，与现有预览理由相同）。
  - 根路径改写：把现有 `servePreview` 的 HTML/CSS 改写逻辑抽成 `rewritePreviewHtml(html, prefix)` / `rewritePreviewCss(css, prefix)`（默认前缀分别保持 `/preview/<siteId>/` 与新增 `/page-editor-preview/<siteId>/<previewId>/`），行为等价；支持 `href/src/poster/action/srcset` 与 CSS `url(/…)`。站点若使用非 `/` 的 `base`（GitHub Pages 项目页），现有预览与新模式都只改写根路径；对这类站点在预览中可能样式缺失——沿用现有局限并在 UI 说明（L1 默认 `BASE_PATH='/'`，MVP 验收不受影响）。
  - 引用根路径资源的动态请求：可选增加按 Referer 回落到对应 preview 产物目录的处理（与 `servePreviewReferer` 同思路，仅对新前缀）；MVP 可不做（模板站点静态资源都在 HTML/CSS 中根路径引用，已被改写）。
  - 预览生命周期：内存注册表随服务重启清空；启动时清理 `previews/` 与未完成临时目录；保留最近 2 个成功预览；站点被删除时清理对应目录。
- **打开方式（X2 已确认）**：新标签页打开（`window.open(url, '_blank', 'noopener')`），编辑器内提供"打开独立预览 / 复制预览链接 / 重新构建"；**视口切换只在编辑态画布**；内嵌预览与预览内视口切换列 P1。
- **安全回归**：新路由加入现有安全测试用例（SVG/XML sandbox、`.git` 拦截、伪 previewId、路径穿越、`isSensitiveFile`、前缀注入）；不得修改现有 `/preview` 的 CSP 或行为。

### 5.5 性能与缓存

- 依赖安装结果复用（T5-B）：工作区 `node_modules` 按 `depsKey` 跨预览复用；首次预览与首次正式构建各自安装一次依赖。
- 源同步增量：仅复制变化文件；`workspace` 持久保留；典型站点（≤300 文件）每次预览只需复制少量改动。
- 预览产物保留最近 2 个；旧预览清理在工作区构建发布后与启动时进行；不做构建缓存；构建器自身的 `.astro`/vite 缓存在工作区（或 `workspace/node_modules/.vite`，属工作区）可跨预览保留，需注意草稿覆盖后的正确性——构建器通常按内容哈希/时间戳处理，Phase 0/实现阶段验证；若发现陈旧，可在覆盖文件时更新 mtime 或清理工作区缓存。
- 预览构建的 UI 响应：编辑器在构建期间保持交互（≤100 ms 响应）；进度轮询 750ms（与现有 jobs 一致）；日志长时滚动查看；构建失败不阻塞编辑与草稿保存。
- 资源占用：预览工作区（含工作区依赖）的磁盘/内存上报到编辑器设置/诊断（P1）；提供手动清理入口（清理后下次预览重新准备依赖，UI 提示）。

---

## 6. 数据持久化与状态同步

### 6.1 数据目录布局（新增，位于 `~/.siteforge/page-editor/`）

```text
~/.siteforge/
├─ config.json / secrets.json / logs/ / keys/ / cache/     # 现有，不改结构
└─ page-editor/
   ├─ library/
   │  ├─ index.json                     # 已导入模板索引（可重建）
   │  └─ templates/<id>/<version>/      # 模板包原件 + record.json
   └─ sites/<siteId>/
      ├─ snapshots/
      │  ├─ index.json                  # 快照元信息列表（按时间倒序；可重建）
      │  └─ blobs/<sha256>              # 内容寻址存储（去重；不存密钥文件）
      ├─ drafts/<draftKey>.json         # 可选：服务端草稿镜像（T7；按页面，原子写）
      ├─ cache/
      │  ├─ pages.json                  # 页面索引缓存（含区块 ID 唯一性/操作矩阵）
      │  └─ applied-templates.json      # 最近应用的模板（仅 UI）
      ├─ preview/
      │  ├─ workspace/                  # 隔离构建工作区（含工作区自有 node_modules）
      │  ├─ deps.json                   # T5-B 依赖准备记录
      │  └─ previews/<previewId>/       # 最近成功的预览产物
      ├─ journal.json                   # 保存/模板应用/回滚的写前日志（存在即代表有未完成事务）
      └─ locks.json                     # 可选：仅作诊断（锁本体在内存）
```

- `siteId` 来自 `config.json`（`randomId('site_')`），服务端校验其属于已知站点后才拼路径；数据目录通过 `paths.mjs` 的 `HOME_DIR` 获得（`SITEFORGE_HOME` 可覆盖，测试隔离友好）；新目录启动/首次使用时 `mkdir -p`，类 Unix 收紧权限（仅站点源码/快照，无密钥；仍按 0700 处理）。
- `draftKey` 为 `encodeURIComponent(siteId + ':' + pageId)` 的哈希/安全编码（避免路径字符）。
- 快照与草稿**不含** `secrets.json`/密钥/敏感文件（`isSensitiveFile` 拒绝；白名单文件本身也不含）。
- 站点被删除/移动：`config.json` 中站点移除后，编辑器数据清理入口提示并允许删除；站点路径失效时页面索引显示失效原因，不写文件。
- 目录路径与需求单 FR-92/M-03 口径一致：`~/.siteforge/page-editor/sites/<siteId>/snapshots/`（M-03 已统一）。

### 6.2 原子写与多文件保存事务

**单文件原子写（复用并增强 `atomicWriteFile`）**

- 临时文件与目标同目录，命名 `.sf-tmp-<pid>-<ts>-<rand>`；写 → `fsync` → `close` → `rename`；失败清理临时文件。
- **Windows 增强**：目标被其它进程占用时 `rename` 可能抛 `EPERM/EACCES/EBUSY` → 重试（如 50/150/300 ms，最多 3 次）后仍失败则报错（不删除原文件）；临时文件已清理。类 Unix 保留原文件权限位（`stat.mode & 0o777`；新文件默认 0644/0600 按内容类型；不继承 0600 的敏感默认）。
- 写入后回读校验（`sha256` 与预期一致）作为最后防线；不一致视为失败并触发回滚。

**多文件保存事务（保存 / 模板应用 / 回滚共用）**

```text
1. 请求校验：写锁 lockId 有效且持有者=当前客户端；requestId 幂等检查；文件清单/路径白名单/大小/UTF-8/内容规则
   （.astro frontmatter 逐字节不变、data-sf-block 全局唯一、site.json 白名单键、sf-custom.css 托管段完整）；
   请求体 ≤ 2 MB。
2. 获取站点租约（同步；若存在运行中任务或租约被占 → 409 SITE_BUSY / SAVE_BUSY；不做排队等待）。
3. 冲突检查（在租约内重新读取磁盘）：逐文件比较基线 {sha256, size} 与磁盘当前状态；任一处不一致 → 409 CONFLICT
   （附磁盘当前哈希/大小/存在性），释放租约，零写入。
4. 计算变更集：仅内容与磁盘不同的文件；若无 → 返回 unchanged（不建快照）。
   sf-custom.css 的 sf:base 缺失时在此规范化补齐（视为内容变更的一部分；若文件不存在则新建）。
5. 生成保存前快照：读取将被改写文件的当前内容 → 写 blobs（内容寻址）+ 快照 meta（原子写 index.json）。
6. 写 journal（phase='writing'；记录 opId、requestId、snapshotId、目标文件清单、每文件旧/新 sha256、新增/删除标记、时间）。
7. 逐文件原子写（新文件先 mkdir 父目录；删除仅用于回滚移除模板新增文件，且要求当前哈希等于预期）；每个文件写后校验。
8. 任一文件失败：按 journal 用快照内容补偿恢复已写文件（删除本次新建文件；原子写回旧内容）；journal 标记 'aborted' 后移除；
   释放租约；返回错误（草稿与基线保留，可重试）。
9. 全部成功：journal 标记 'committed' 后移除；更新内存索引/缓存失效；返回新基线（每文件写入后的 sha256/size/mtimeMs）
   与 snapshotId。
10. 释放租约。
```

- **崩溃恢复**：启动时扫描各站点 `journal.json`：
  - phase='writing'：逐文件比较当前磁盘与 journal 中的新哈希/旧哈希；全部为新内容 → 视为已提交，补记完成；全部为旧内容（或不存在）→ 回滚视为未发生；**混合/陌生内容**（如用户在崩溃后又手改了文件）→ 不自动覆盖，保留 journal 与快照，记录警告并在编辑器/日志中提示用户选择"恢复到快照"或"忽略"；不得静默覆盖。
  - 清理残留 `.sf-tmp-*`（只在事务目录/白名单目标同目录；按命名前缀与归属识别，避免误删）。
- **幂等**：`requestId` 结果缓存（最近 100 条 / 10 分钟）→ 响应丢失后的重试返回同一结果；同一 requestId 正在执行 → 409 `IN_PROGRESS`。
- **无法原子 CAS 的边界（明示）**：文件系统没有"比较并交换"；在租约内的"哈希检查 → rename"之间仍有极短窗口可能被外部程序写入并被本次覆盖（外部程序不遵守租约）。缓解：冲突检查后立即写；写前再检查一次（对每个文件在 rename 前重读哈希，若变化立即中止并回滚）；文件监听在写入后通知外部变更；快照可回滚。此限制写入用户文档（"不丢数据"承诺覆盖软件自身路径与常规外部修改；不承诺对抗在写入瞬间并发修改同一文件的第三方程序）。
- **日志**：不记录文件内容与令牌；记录 rel、哈希、快照 id、耗时、结果。

### 6.3 保存前快照与版本回滚（已确认：D7、X6）

- **快照 schema（`snapshots/index.json` 条目）**：

```jsonc
{
  "id": "snap_<16hex>", "siteId": "site_x", "createdAt": "ISO",
  "kind": "save" | "template-apply" | "rollback-pre" | "pre-rollback",
  "label": "保存 首页", "pageId": "page:src/pages/index.astro", "template": {"id":"…","version":"…"} | null,
  "files": [{ "rel": "src/pages/index.astro", "existed": true, "sha256": "…", "size": 1234 }],
  "totalBytes": 1234, "note": ""
}
```

- 内容存 `blobs/<sha256>`（写入时校验哈希；读取失败视为快照损坏并提示）；`index.json` 原子写；快照 meta 在写文件事务前落盘（步骤 5 先于步骤 7），即使后续写失败也可清理未引用的 blob（GC 时按 index 引用计数）。
- **保留策略（D7 已确认）**：每次保存/模板应用/回滚前为将被改写的视觉层文件建快照；快照仅存数据目录 `~/.siteforge/page-editor/sites/<siteId>/snapshots/`（**不写入站点仓库**）；每站点默认保留最近 20 个快照且至少保留 30 天；自动清理在每次成功保存后执行，**永不删除最近 1 个可回滚快照**；界面显示占用与清理入口（用户手动清理不删最近 1 个）；可配置。**清理判定（补充明确，R-08）**：仅删除同时满足「不在最近 20 个之内」且「创建时间已超过 30 天」的旧快照（即保留集合 = 最近 20 个 ∪ 最近 30 天内创建的全部快照），且**永不删除最近 1 个可回滚快照**；用户手动清理同样遵守。MVP 不做站点内可携带副本（X6）。
- **查看与差异**：列表（时间/类型/文件清单/大小）；查看某快照文件内容（`GET /api/page-editor/sites/:siteId/snapshots/:id/file?rel=`）；差异在客户端用行级 diff 计算（自研或后续 vendor jsdiff；仅显示统计与行级增删）。
- **回滚流程**：
  1. `POST .../snapshots/plan {snapshotId}`：服务端校验快照存在、文件清单中的 rel 仍通过当前白名单/路径校验（项目结构可能已变化；被删除的敏感路径不恢复），对比当前磁盘生成计划 `{planId, changes:[{rel, action:'restore'|'delete'|'create', currentSha, targetSha, differs}]}`。
  2. 用户确认（展示将覆盖/删除的文件与差异）→ `POST .../snapshots/rollback {snapshotId, planId, requestId, lockId, expected:{rel: currentSha}}`：
     - 要求写锁 + 站点租约；校验当前哈希与 plan 一致（否则 `PLAN_STALE` 重新规划）；
     - **先为当前状态再建快照**（kind='pre-rollback'）；
     - 走多文件保存事务：`existed=true` 的文件写回快照内容（若当前不存在则创建）；`existed=false`（模板新增文件）且当前存在且哈希匹配则删除（若内容已被用户修改 → 冲突，不删，提示）；
     - 返回新基线与 snapshotId。
  3. 回滚同样遵守白名单：快照里记录的 rel 若不再属于可写白名单（例如用户改项目类型/outDir 变成了产物目录）→ 拒绝该文件并在 plan 中说明，不绕过白名单。
- **不依赖 `.git`**：全部快照/回滚基于数据目录；存在 `.git` 时也不执行任何 git 命令、不修改 `.git`、不写 `.gitignore`（E10、FR-64）。

### 6.4 草稿（浏览器本地为主 + 可选服务端镜像）与离开保护（T7、X3）

- **主存储：IndexedDB**（数据库 `siteforge-page-editor`，版本化迁移）：

```text
drafts        key = `${siteId}:${pageId}`   // 当前未保存草稿
  value = { schema: 1, siteId, pageId, rev, clientId, updatedAt,
            files: [{ rel, kind, content, baseSha256, baseSize }],  // 相对基线的完整文件内容
            label, dirty: true }
draftHistory  key = `${siteId}:${pageId}:${rev}`  // 最近 N 个草稿副本（防误丢弃/崩溃恢复，N=5，按总量裁剪）
sessions      key = `${siteId}:${pageId}`   // 离线可编辑快照：文件内容+基线+样式+页面索引
pagesIndex    key = siteId                  // 最近一次页面清单/可编辑范围/模板库元信息（离线只读展示）
quota / meta
```

- **自动持久化**：编辑状态变化后防抖 600 ms、节流最长 1.5 s 写入（满足 FR-40 "输入停顿约 1.5 秒内写入"）；页面 `visibilitychange→hidden`/`pagehide` 时立即尽力写入（直接开 IndexedDB 事务写入并在下一次启动校验）；单次写入 ≤ 100 ms（NFR）。单草稿上限（如 5 MB/站点、1 MB/页面）与总配额（如 50 MB）超出时提示并保留最近内容；写入失败（配额/隐私模式）明确提示"本地草稿保存失败，请立即保存到站点或复制源码"，不假装已保存。
- **粒度**：按站点 + 页面（含共享文件）隔离；共享文件（`Base.astro`/`global.css`/`sf-custom.css`/`site.json`）草稿同时属于多个页面——恢复/保存时以文件为维度合并，避免同一共享文件在不同页面出现互相覆盖的草稿（草稿记录 `files`；打开任一引用该文件的页面都能看到同一文件的草稿并提示）。**同一站点同一时刻只有一个可写会话**（编辑锁），因此不会出现两个标签页同时写草稿同一文件；只读标签页不写可保存草稿（仅本地只读副本）。
- **恢复/放弃**：打开页面时发现草稿 → 提示"恢复 / 丢弃（二次确认）"；恢复时逐文件比较 `baseSha256` 与当前磁盘哈希：相同 → 可直接保存；不同 → 标记冲突（进入 6.6）；磁盘文件被删除 → 提示"源文件已删除，草稿保留"，不自动重建。丢弃前把当前草稿副本写入 `draftHistory`（保留可找回）。
- **离开保护（X3 已确认，关闭 I-05）**：
  1. **应用内离开**：切换页面/站点、离开编辑器视图走 `setLeaveGuard(async () => { await flushDraft(); return 用户确认结果; })`（复用 `core.js` 的守卫；`destroy()` 时 `clearLeaveGuard()`）。
  2. **刷新/关闭标签页**：编辑器在存在未保存修改时注册 `beforeunload` 监听：`event.preventDefault(); event.returnValue = ''`（浏览器原生"离开此网站？"提示为**尽力行为**——浏览器可能不显示或在无用户交互时不显示；不承诺可靠拦截）。同时在 `visibilitychange→hidden` / `pagehide` 立即尽力写入草稿。不得依赖 `beforeunload` 保存数据。
  3. **不承诺拦截**浏览器后退/前进/刷新（history 无法可靠拦截）；由草稿实时落盘 + 重开恢复兜底。
  4. 重开编辑器/页面检测到未保存草稿 → 提示"恢复 / 丢弃"；E2E 覆盖强制刷新/关闭后草稿恢复（AC-06）。
- **服务端草稿镜像（T7，需求保留，可按 P1 落地；文档建议默认开启）**：
  - `drafts/<draftKey>.json`（原子写，含 rev/clientId/updatedAt/files/baseSha）；写操作在可写会话节流时异步发送（失败不阻塞本地草稿；离线时跳过并在重连后询问是否上传镜像）。
  - 打开页面时比较本地草稿与服务端镜像的 `rev/updatedAt`：取较新者并提示（不自动覆盖较旧副本；两份都保留可查看）；保存成功后同时清理本地草稿与镜像；镜像永不参与构建。
  - 作用：浏览器数据被清理/换浏览器/隐私模式时仍可恢复；服务端不保存令牌。MVP 交付顺序：IndexedDB 草稿为 P0；服务端镜像默认开关在实现镜像时生效，允许作为 P1 优先项交付。
- **多标签页/离线多标签**：在线时服务端编辑锁保证单写；`BroadcastChannel('sf-page-editor')` 传递锁接管、草稿更新、保存成功（清理其他标签的旧副本）；离线壳（无服务端锁）多标签编辑同一草稿时用 `rev` 检测并在保存前提示"另一个标签页有更新的草稿"，不静默覆盖。
- **草稿不是保存**：草稿与站点文件分离（NFR-DATA-06）；UI 明确区分"已保存到站点 / 有未保存修改 / 草稿已本地保存 / 离线 / 冲突/只读"（FR-41）。

### 6.5 文件监听

- **服务端**：在首个客户端订阅时启动 `fs.watch(sitePath, { recursive: true })`（Windows 原生支持递归监听；macOS 支持；Linux 在 Node 18 递归未支持 → 降级为对关键目录 `src`, `src/pages`, `src/layouts`, `src/styles`, `src/data`, `public` 的非递归 watch/或轮询）。监听回调只做**事件去抖（150 ms）+ 路径过滤**，再对"编辑器管理的文件集合"（页面/布局/样式/`site.json` + 目录结构变化）按需 `stat`/哈希；事件只包含 `{type:'file-changed'|'tree-changed', rel, mtimeMs, size}`，**不带内容**，不自动写回。
- **自身写入回声抑制**：保存/模板应用/回滚成功后，服务端记录本次写入的 `{rel, sha256, t}`；监听事件若匹配该 rel 且当前哈希等于刚写入的哈希，则抑制/转为 `self-saved`（不向客户端报"外部改动"）；否则报 `file-changed`。保存前基线已更新，客户端不会误报冲突。
- **降级**：`fs.watch` 不可靠（OneDrive/同步盘/网络盘、recursive 报错）时自动降级为**轮询**：服务端每 1.5–2 s 对管理文件做 `(mtimeMs, size)` 快变比较，变化再哈希；客户端也可手动"重新扫描/刷新"。监听/轮询都不用于写回。
- **传输**：`GET /api/page-editor/sites/:siteId/events`，需令牌（`x-siteforge-token`），用 `fetch()` 读取流（`text/event-stream` 或换行分隔 JSON 均可）——**不用 `EventSource`**（它不能自定义请求头，令牌放 URL 会进历史/日志，违反 NFR-SEC-06）。服务端每 15 s 发心跳；客户端断线自动重连（退避 1/2/5 s）并在重连后先拉取一次状态/哈希对账。不可用流式环境下退化为 `GET /api/page-editor/sites/:siteId/state?since=<cursor>` 轮询（1.5–2 s，页面隐藏时暂停，恢复可见时立即拉取）。
- **事件类型**：`hello`（当前 lock/task/契约/游标）、`file-changed`、`tree-changed`、`lock`（持有者/过期/接管）、`task`（busy/jobId/type/title）、`preview`（可选：预览完成）、`ping`；断开即释放订阅计数，最后一个订阅者断开 60 s 后停止 watcher（服务端不常驻空 watcher）。
- **监听范围**：只监听当前站点当前活动的管理文件；切站点/离开编辑器时关闭；`.git`/`node_modules`/`outDir` 非监管目录的事件被忽略；文章 Markdown 改动不触发视觉文件冲突（但文章列表页的真实预览会体现；页面清单重扫可手动触发）。
- **与外部编辑器并发**：监听只提示；保存前仍以哈希基线为准（监听不可靠也不影响冲突保护——NFR-PLAT-04）。

### 6.6 冲突检测与处理

- **基线**：打开页面/保存成功后，客户端为每个文件记录 `{sha256, size, mtimeMs}`（来自服务端计算）。保存请求必须携带每文件的 `baseline.sha256`（及 size）。
- **服务端判定**（在站点租约内）：读取磁盘当前字节 → `sha256`：
  - 文件存在、哈希 == baseline → 正常写入；
  - 文件存在、哈希 != baseline → 冲突 `modified`；
  - 文件不存在（baseline 存在）→ 冲突 `deleted`；
  - 文件存在但 baseline 为"不存在"（客户端认为新建）→ 冲突 `created`；
  - 任一冲突 → 409 `{ code:'CONFLICT', conflicts:[{rel, reason, baselineSha, disk:{exists, sha256, size, mtimeMs}}], diskTime }`，**零写入**。
- **UI 处理选项**（FR-61 / E3，均不丢用户内容）：
  1. **采用磁盘版本**：把磁盘当前内容载入编辑器（作为新基线）；"我的修改"先存为草稿历史副本（可找回/另存为模板），需二次确认后丢弃当前草稿；若只是共享文件冲突，仅替换该文件。
  2. **保留我的修改并覆盖**：展示差异与磁盘当前哈希；用户二次确认后，客户端重发保存并带 `mode:'overwrite'` 与 `expectedCurrentSha`（=用户看到的磁盘哈希）；服务端再次确认磁盘哈希仍等于 `expectedCurrentSha` 才覆盖（若又变化 → 再次冲突）；覆盖前同样生成保存前快照（保留磁盘版本，可回滚）。
  3. **另存为草稿/模板**：把当前修改内容存入草稿历史（或导出为本地模板包 P1），不改磁盘。
  4. **手动合并**：打开源码面板并排显示差异（我的版本/磁盘版本/合并结果），用户编辑后保存（以新基线提交，`mode:'normal'` 需先"采用磁盘版本"作为基线或直接以磁盘哈希作为新 baseline 提交）。
- **文件被删除/重命名**：`deleted` 冲突；提示源文件已消失；可"另存为草稿"或"重新创建"（显式确认后按白名单新建，`baseline` 为空）；重命名视为旧路径删除 + 新路径出现，旧草稿保留提示（E11）。
- **模板应用/回滚中的冲突**：使用 plan 中的 `expected` 哈希；不一致 → 409 `PLAN_STALE`；重新规划并让用户确认，不自动合并。
- **状态机（客户端纯逻辑，可单测）**：`clean → dirty → drafting → saving → saved | conflict → (resolving: adoptDisk | overwrite | saveAsDraft | merge) → …`；`lockLost/offline/sessionInvalid` 为横切状态；任何状态转换都不得清空草稿，除非用户显式"放弃"或保存成功且内容匹配。
- **"永不静默覆盖"**：服务端不会在没有任何客户端显式确认的情况下用草稿覆盖磁盘；自动重试只允许携带同一 `requestId` 的幂等重放（返回缓存结果），不得绕过冲突检查。

### 6.7 站点锁协作（T6、D9 已确认）

**两类锁，进程内存态（与现有 `runningBySite` 相同生命周期）**

| 锁 | 键 | 持有者 | 获取 | 释放 | 冲突表现 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **任务锁**（现有 `runningBySite`） | siteId | 构建/部署/回滚/预览构建 job | `startJob` 同步占位 | 任务 finally | 409 `SITE_BUSY` |
| **站点租约（新增）** | siteId | 保存/模板应用/回滚的短写操作 | `acquireSiteLease(siteId, label)` 同步；若已有任务或租约 → 409 `SITE_BUSY` | `finally` 释放 | 409 `SITE_BUSY`（含 label 提示） |
| **编辑锁（新增）** | siteId | 页面编辑器可写会话 | `POST .../lock {op:'acquire'|'takeover'}`；无持有者/已过期 → 授予；否则返回 holder（不授予） | 显式 release / 心跳超时 / 服务重启 / 接管 | 新会话只读；可"接管" |

- **编辑锁细节**：
  - `{lockId, siteId, clientId, tabId, holderLabel?, acquiredAt, heartbeatAt, expiresAt}`；TTL 30 s；客户端每 10 s 心跳（**页面隐藏时保持 10 s，不再降频至 20 s**；后台节流见下条"隐藏/后台标签页与锁恢复"）；`heartbeat` 返回 `{granted:false, reason:'LOCK_LOST'}` 时按原因处理：`expired`（锁过期且无其他有效持有者）→ 允许同一 `clientId`/`tabId` 立即静默重取；`taken_over`（已被其他会话接管）→ 立即转只读并提示（保留草稿）。
  - **隐藏/后台标签页与锁恢复（R-06 约束；不改变 T6 已确认参数 TTL 30 s / 心跳 10 s）**：Chrome/Edge 对隐藏标签页的定时器节流（隐藏约 5 分钟后进入 intensive throttling，约 1 次/分钟）可能使后台心跳晚于 TTL 30 s，导致仍打开的隐藏标签页丢锁，用户切回时若直接转只读会损伤体验。实现要求：① 客户端在 `visibilitychange→visible`、`pageshow`、`focus` 及事件流/轮询重连时**立即补发心跳**（`heartbeat` 或 `lock {op:'acquire'}`，携带同一 `clientId`/`tabId`）并拉取 `GET state` 对账，不依赖后台定时器；② 服务端以锁状态为准：恢复时若锁已过期且无其他有效持有者，同一 `clientId`/`tabId` **静默重取为可写**（签发新 `lockId`，无需用户手动接管）；若锁已被其他会话持有/接管，返回只读并显示当前持有者与"接管"入口，**不得自动抢占他人锁**；③ 事件流 `lock` 事件与 `GET state` 是权威状态，可见性恢复后先对账再启用保存/预览；④ 锁丢失/被接管期间**草稿保留**（IndexedDB 草稿继续有效；重新可写后按 6.6 重新校验基线/冲突），不得清空草稿或自动保存；⑤ UI 对"切回后只读"给出原因（被接管/会话失效），保留重新接管路径。
  - **接管**：`op:'takeover'` 强制替换锁（生成新 lockId）；原会话下一次心跳/事件得知被接管 → 转只读（保留草稿、可再申请接管）；接管前 UI 提示"原会话将变为只读"（FR-62、D9）。
  - **只读会话**：可查看/编辑本地草稿但**禁止保存、模板应用、回滚、预览构建**（服务端校验 `lockId` 为当前锁且 `role=write`）；UI 明确原因并提供"接管"。
  - **释放**：切站点/离开编辑器/关闭页面时 `fetch(..., {keepalive:true})` 释放；异常关闭靠 TTL 过期；服务重启锁清空（旧页面 401 → 刷新）。
  - **保存/模板应用/回滚/预览构建请求必须带有效 `lockId`**；不匹配 → 409 `LOCK_LOST`（不写入）；防止只读/过期标签页误写。
- **与任务锁协调**（E4、D9）：
  - 编辑器可继续编辑草稿；检测到任务锁（轮询/事件）时置灰保存/预览并提示"站点正在构建/部署，完成后可保存/预览"（可自动重试检查）。
  - 预览构建期间编辑器持有任务锁；SiteForge 再发起构建/部署 → 现有 409 提示（消息可读）。
  - SiteForge 正式构建/部署**不被编辑器未保存草稿阻止**（只读磁盘已保存内容）；编辑器界面提示"未保存草稿不会进入本次构建"。
  - 保存/模板应用/回滚持有租约的极短窗口内，SiteForge 发起构建/部署可能得到 409 `SITE_BUSY`（时间窗毫秒级；可接受，消息提示稍后重试）。
- **多实例限制（T6 已确认）**：两个 SiteForge 进程共用同一数据目录时，内存锁互不可见；**MVP 不支持跨进程锁**，在文档与设置页明示"请勿同时运行两个 SiteForge 实例操作同一数据目录"；后续可评估数据目录锁文件（PID 活性检测 + 陈旧锁清理）。`server.mjs` 启动探测同端口已有 SiteForge 时退出，已降低常见重复启动概率，但不同端口/不同数据目录副本仍可能。
- **锁状态 API**：`POST /api/page-editor/sites/:siteId/lock {op, clientId, lockId?, takeover?}`；`GET /api/page-editor/sites/:siteId/state` 返回 `{lock:{holder, expiresAt, mine?}, task:{busy, jobId, jobType, jobTitle}, canWrite}`；事件流同步推送 `lock`/`task`。

### 6.8 Git 可选

- 页面编辑器**不读取、不依赖、不修改 `.git`**；不执行任何 git 命令（不 auto-commit、不建分支、不写 `.gitignore`）；`.git/` 永久在禁止路径中。存在 `.git` 时用户可自行用 git 备份/对比；不存在时快照与回滚完整可用（E10、AC-12）。
- 快照/草稿/预览均在数据目录，不进入站点仓库；站点 `git status` 只会看到编辑器保存产生的源码变更。
- 可选（P1）：UI 仅只读显示"是否检测到 `.git` / 当前分支"（来自 `detectProject.hasGit`，已有字段），不提供 git 操作。

### 6.9 PWA、离线与重连（D3、T7 已确认）

**Service Worker（根作用域）**

- 新文件 `public/sw.js`，注册于 `/sw.js`（scope `/`，根作用域才能接管 `/` 导航）；**仅当用户首次进入页面编辑器且在线时**由编辑器模块调用 `navigator.serviceWorker.register('/sw.js')`（不进入编辑器不注册、不预缓存——FR-01/NFR-PERF）。`http://127.0.0.1`/`localhost` 属于安全上下文，SW 可用。
- **manifest 动态注入（M-09）**：不在 `public/index.html` 静态写 `<link rel="manifest">`；编辑器模块首次进入时创建 `<link rel="manifest" href="/page-editor/manifest.webmanifest">`（可选 `theme-color`）并追加到 `<head>`；未进入编辑器时零 manifest 请求、零编辑器资源加载。
- **缓存策略**：

| 请求 | 策略 | 说明 |
| :--- | :--- | :--- |
| 导航 `GET /` 或 `GET /index.html` | **network-first，不写入缓存**；失败（服务不可达/超时 ~2 s）→ 返回缓存的无令牌离线壳 `/page-editor/offline.html` | 绝不缓存注入了会话令牌的入口 HTML（NFR-OFF-04）；在线刷新总能拿到新令牌 |
| `GET /api/*` | **完全不拦截**（直连网络，不缓存） | 令牌、草稿镜像、构建/保存等实时数据永不进 SW 缓存 |
| `/preview/*`、`/site-assets/*`、`/page-editor-preview/*` | 不拦截/不缓存 | 构建产物与站点素材不缓存（D3） |
| 同源静态 `GET`（`/js/*`、`/css/*`、`/page-editor/*`、`/favicon*`、`/icon-*`、manifest） | **network-first + 成功即缓存，失败回退缓存** | 本地服务在线时永远用最新文件；离线回退缓存。静态资源不带令牌（`index.html` 除外，已不缓存） |
| 非 GET / 跨域 | 不拦截 | 不向第三方转发/缓存 |

- **离线壳** `public/page-editor/offline.html`：静态、**无令牌**、无内联脚本；自带严格 CSP meta（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'`）；加载 `/page-editor/offline.js` 与编辑器离线模块（precache 列表显式维护，CI 校验列表完整）。离线壳读取 IndexedDB 中的 `sessions`/`drafts`/`pagesIndex`，提供"离线草稿编辑（最近打开的页面）"；顶部明确显示"离线（仅草稿）；保存/真实预览/模板导入不可用"。
- **precache 清单**：`CACHE_VERSION` + 显式 URL 列表（offline.html、offline.js 及其静态 import 的全部模块、编辑器 CSS、图标）；不使用构建生成（无构建），CI 脚本解析 import 图校验清单完整性；`install` 时 `addAll`，`activate` 清理旧版本缓存（只清理 `sf-pe-*` 缓存，不动其它）。
- **离线可编辑范围（D3/T7 已确认）**：最近打开过的页面（`sessions` 中有缓存的页面）+ 最近一次页面清单；未缓存页面离线时提示"需联网打开一次"；不做全站离线镜像；不缓存构建产物（骨架画布可由缓存的源码 + CSS 重建，不依赖构建产物）。
- **离线能力矩阵**：可做——打开离线壳、查看/编辑最近页面的区块与源码（骨架画布）、本地草稿与草稿历史；不可做——保存落盘、真实构建预览、模板导入/应用、重扫站点/切换站点、接管锁、服务端草稿镜像；不排队自动写盘（FR-71 / NFR-OFF-02）。
- **重连**：
  - 检测：`online` 事件 + 每 15 s `GET /api/health` 探活（离线壳的 `connect-src 'self'` 允许）；恢复后提示"已连接，重新载入以校验会话并保存草稿"。
  - 会话有效性：会话令牌每次服务启动变化；离线壳无令牌，重连后必须**重新导航到 `/`** 获取新令牌（丢弃离线壳内存状态，草稿在 IndexedDB 中）；若在线页面遇到 401 `SESSION_INVALID`（服务重启）→ 提示刷新（沿用现有 `onSessionInvalid` 行为），先确保草稿已写入本地。
  - **断网恢复保存**：回到在线编辑器后逐页面提示恢复草稿；重新拉取磁盘基线并比较 `baseSha`：未变 → 用户确认后正常保存；已变 → 进入冲突处理（6.6）；**不自动重试覆盖磁盘、不静默丢弃**（FR-72）。
- **安装（PWA）**：`public/page-editor/manifest.webmanifest`：`name`/`short_name`（"SiteForge 页面编辑器"）、`start_url: "/#/page-editor"`（打开仍需服务在线以获取令牌；离线时 SW 返回离线壳）、`scope: "/"`、`display: "standalone"`（或 `minimal-ui`）、`background_color`/`theme_color` 与纸感主题一致、`icons` 192/512（由现有 `icon-256.png`/`favicon.svg` 生成，静态资源）。安装提示放在编辑器设置/菜单（不强制）；Windows Edge/Chrome 为主，Firefox 仅保证离线壳与编辑器可用（其 PWA 安装支持有限）。
- **安全约束**：SW 缓存不包含 `/api` 响应、令牌、`secrets`、构建产物；`/` 不缓存；离线壳无令牌且 CSP 严格；SW 更新走 network-first，避免旧代码持久化；测试断言缓存键不含 `/api`、不含 `index.html`、不含令牌字符串。
- **Phase 0 验证**：报告 v1.0 实验 C1 以最小 SW 模型在 Chrome 158/Edge 159 验证了上述缓存策略方向（仅 5 个静态资源进入缓存；`/`、`/index.html`、`/api/*`、`/preview/*` 不进缓存；令牌不入缓存且在线重载轮换；服务不可达 reload 返回无令牌离线壳）；真实 `public/sw.js`（precache 完整性校验、SW 更新、IndexedDB 离线编辑、断网重连、多标签页）待 Phase 5 实现并补 E2E。
- **已知限制（需告知）**：安装后的 PWA 绑定安装时的 `origin:port`；若 SiteForge 因端口占用改到其它端口，原安装入口不可用（需重新安装/访问新端口）；浏览器清理站数据会清 IndexedDB（服务端草稿镜像可缓解，T7）。

---

## 7. 后端与安全

### 7.1 API 清单（复用优先 + 最小新增）

**复用现有接口（不改语义）**

| 接口 | 页面编辑器的用法 |
| :--- | :--- |
| `GET /api/bootstrap` | 进入编辑器前/刷新：站点列表、活动站点、版本、设置、主题（已有） |
| `POST /api/sites/activate` | 编辑器站点选择器切换站点时同步 SiteForge 活动站点（U4 单活动站点） |
| `GET /api/media`、`POST /api/media/upload`、`POST /api/media/delete` | 素材库/图片替换/背景图；沿用素材目录与原路径规则（FR-25） |
| `GET /api/jobs/:id?since=<seq>` | 预览构建进度/日志（编辑器自己轮询，不用 `watchJob`） |
| `GET /api/health` | 离线壳重连探活（无需令牌） |
| `GET /api/site/brand` | 只读参考（编辑器实际通过 `page/open` 与统一保存读取/写入 `brandFile`） |
| `POST /api/client-log` | 可选：编辑器错误上报到本机日志（已脱敏） |
| `GET /preview/<siteId>/…` | 现有正式产物预览（编辑器可提供"查看已保存版本"链接；不改） |
| `POST /api/build`、`/api/deploy/*`、`/api/servers/*`、`/api/github/*` | 页面编辑器**不调用**；部署与正式构建仍由用户回到 SiteForge 操作（U3） |

**新增接口（全部位于 `/api/page-editor/*`，自动继承令牌 + Host/Origin + JSON 写约束；M-11）**

| 方法 & 路径 | 用途与关键内容 | 写操作/锁要求 |
| :--- | :--- | :--- |
| `GET /api/page-editor/sites/:siteId/overview` | 项目识别与支持层级、契约/模板版本、页面清单摘要、可编辑范围、能力（blocks/tokens/source/css/preview/templates）、编辑锁与任务状态、模板库可用列表；首次调用可触发重扫；返回 `duplicateBlockIds`/warnings（B-01） | 只读 |
| `GET /api/page-editor/sites/:siteId/pages?rescan=1` | 页面/页面类型/布局清单（含 shared/impact/blockEditing/原因/siteImport/区块操作矩阵摘要）、可编辑文件与保护说明 | 只读 |
| `GET /api/page-editor/sites/:siteId/state` | 轻量状态轮询兜底：`{lock, task, cursor, contract}`（页面不可见/事件流不可用时） | 只读 |
| `POST /api/page-editor/sites/:siteId/page/open` | 请求 `{pageId}`；返回该页面全部相关文件（`.astro`/`.html`/CSS/`brandFile`）的 `{rel, kind, content, sha256, size, mtimeMs, eol, bom, frontmatterSpan, siteImport, rules}` 及基线、区块树（含操作矩阵/受保护原因/可替换标记）、服务端草稿镜像摘要、锁/任务状态；服务端校验页面与文件在白名单内 | 只读（可只读写会话） |
| `POST /api/page-editor/sites/:siteId/files/read` | 请求 `{paths:[…]}`；按需刷新源码/CSS/冲突差异内容与最新基线（≤ 16 个文件、总量 ≤ 4 MB） | 只读 |
| `POST /api/page-editor/sites/:siteId/save` | 请求 `{requestId, lockId, files:[{rel, kind, content, baseline:{sha256,size}}], mode:'normal'\|'overwrite', expected?:{rel:sha256}, note?}`；响应 `{ok, snapshotId, files:[新基线], unchanged, conflicts?}`；错误：400/403/409 `CONFLICT`/`SITE_BUSY`/`LOCK_LOST`/`FRONTMATTER_LOCKED`/`BLOCK_ID_DUPLICATE`/`MANAGED_CSS_BROKEN`/`IN_PROGRESS`、413 | **写**：需写锁 + 站点租约 + 幂等键 + 快照 + 事务 |
| `GET /api/page-editor/sites/:siteId/snapshots?limit=&before=` | 版本历史列表（时间/类型/标签/文件清单/大小） | 只读 |
| `GET /api/page-editor/sites/:siteId/snapshots/:snapshotId` | 快照详情（文件清单、哈希、大小） | 只读 |
| `GET /api/page-editor/sites/:siteId/snapshots/:snapshotId/file?rel=` | 读取快照中某文件内容（差异展示/手动合并用）；仅限快照记录的 rel，校验路径 | 只读 |
| `POST /api/page-editor/sites/:siteId/snapshots/plan` | 请求 `{snapshotId}`；返回回滚计划 `{planId, expiresAt, changes:[{rel, action, currentSha, targetSha, differs, blocked?}], warnings}` | 只读 |
| `POST /api/page-editor/sites/:siteId/snapshots/rollback` | 请求 `{snapshotId, planId, requestId, lockId, expected:{rel:currentSha}}`；回滚前自动再快照；走多文件事务 | **写**：写锁 + 租约 + 幂等 + 快照 + journal |
| `DELETE /api/page-editor/sites/:siteId/snapshots/:snapshotId` | 手动删除单个快照（不删最近 1 个；保留策略内置） | 写 |
| `POST /api/page-editor/sites/:siteId/lock` | 请求 `{op:'acquire'\|'heartbeat'\|'release'\|'takeover', clientId, lockId?, tabId?, holderLabel?}`；响应 `{granted, role:'write'\|'read', lockId?, holder?, expiresAt, reason?}`；`heartbeat` 的 `reason` 区分 `expired`（锁过期且无持有者，同 `clientId`/`tabId` 可立即静默重取）与 `taken_over`（被其他会话接管，转只读）；`acquire` 在无持有者/已过期时授予（含隐藏标签页恢复时的静默重取） | 锁管理（不写站点） |
| `GET /api/page-editor/sites/:siteId/events` | 文件监听/锁/任务事件流（需令牌；`fetch` 流式读取）；支持 `?poll=1` 退化为状态读取；见 6.5 | 只读；服务端按订阅启停 watcher |
| `POST /api/page-editor/sites/:siteId/preview-build` | 请求 `{requestId, pageId, files:[{rel, content}]}`；响应 `{jobId, previewId}`（previewId 可后取）；任务类型 `preview-build`（`meta.origin='page-editor'`）；按 T5-B 在隔离工作区准备依赖/构建/发布；结果 `{previewId, previewUrl, pagePath, files, size, duration, builtAt}`；失败 `DEPS_UNAVAILABLE` 等 | **写（间接）**：需写锁；占任务锁；隔离工作区；不写站点 |
| `POST /api/page-editor/sites/:siteId/preview-build/:jobId/cancel` | 取消进行中的预览构建（校验任务归属/类型/会话写锁）；杀进程树 | 需写锁 |
| `GET /api/page-editor/sites/:siteId/previews` | 列出最近可用的预览（previewId、时间、页面、大小）；`DELETE .../previews/:previewId` 清理（可选）；`DELETE .../preview/workspace` 清理工作区（可选 P1） | 只读/写 |
| `POST /api/page-editor/sites/:siteId/drafts`（镜像，T7） | 请求 `{pageId, rev, clientId, updatedAt, files:[{rel, kind, content, baseSha256}], label}`；按页面原子写 `drafts/<draftKey>.json`；校验大小与白名单类型 | 写锁（仅可写会话） |
| `GET /api/page-editor/sites/:siteId/drafts?pageId=` | 取服务端草稿镜像与 rev；无则 204 | 只读 |
| `POST /api/page-editor/sites/:siteId/drafts/delete` | 保存成功/用户放弃后清理镜像 `{pageId, rev?}` | 写锁 |
| `GET /api/page-editor/templates?siteId=` | 内置模板 + 已导入模板库（名称/版本/作者/许可/scope/兼容性/缩略图 URL） | 只读 |
| `POST /api/page-editor/templates/import` | 请求 `{package:{kind:'zip'\|'files'\|'folder', …}, siteId?}`（请求体 ≤14 MB JSON/base64，对应单包原始/解压 ≤10 MB，见 4.3）；服务端预检（含受保护类型/占位符/CSS 选择器）→ 原子入库；失败零写入；响应 `{template:{id,version,name,…}, warnings}`（支持 `dryRun:true` 只返回预检报告） | 写（模板库） |
| `GET /api/page-editor/templates/:templateId/:version/detail?siteId=` | 返回通过校验的片段/令牌/CSS（用于模板库详情与沙箱预览） | 只读 |
| `GET /api/page-editor/templates/:templateId/:version/asset?path=assets/thumbnail.png` | 缩略图（仅 `assets/` 下图片；校验路径/类型；`nosniff`） | 只读 |
| `DELETE /api/page-editor/templates/:templateId/:version` | 从模板库删除；不影响已应用到站点的文件 | 写（模板库） |
| `POST /api/page-editor/templates/plan` | 请求 `{siteId, templateId, version, scope:'site'\|'page', pageId?}`；返回改写清单/差异摘要/影响页面/警告（含 `SITE_PLACEHOLDER_INLINED`、`SKIPPED_PROTECTED` 等），`planId` 10 分钟有效 | 只读（需写锁才能申请） |
| `POST /api/page-editor/templates/apply` | 请求 `{siteId, planId, requestId, lockId, expected:{rel:sha256}}`；应用前快照 + 统一事务；错误 409 `PLAN_STALE`/`CONFLICT`/`LOCK_LOST`/`SITE_BUSY`、422 `TEMPLATE_NO_APPLICABLE_BLOCK` | **写**：写锁 + 租约 + 幂等 + 快照 + journal |
| `GET /page-editor-preview/:siteId/:previewId/*`（非 `/api`） | 隔离预览产物（HTML/CSS/图片等）；与 `/preview` 同等 sandbox CSP 与路径拦截；**无需令牌、只读**（沿用现有预览模型，M-11） | 只读；无状态变更 |

> 所有 `/api` 写接口仍强制 `application/json`（含 `previews/:id` 的 DELETE 等）。所有响应 `Cache-Control: no-store`（沿用 `sendJson`）。接口路径中的 `:siteId` 必须是 `config.json` 中的已知站点；不存在返回 404，不泄露站点路径以外的信息。

### 7.2 请求处理、鉴权与 CSRF

- **完全继承现有校验**：新接口不绕过 `handle()` 的 Host / Origin / 令牌 / JSON 校验；不新增监听地址/端口/独立服务（FR-01、NFR-SEC-01）。
- **令牌**：仅通过 `x-siteforge-token` 请求头（沿用 `api.js`）；**不放 URL/查询串**（事件流用 `fetch` 头而不是 `EventSource`）；令牌不写入前端日志、草稿、模板包、SW 缓存；错误信息不回显令牌/密钥。
- **鉴权口径（M-11）**：`/api/page-editor/*` 等所有新增 `/api/*` 接口令牌 + Host/Origin + JSON 校验；**预览输出路由** `/page-editor-preview/*` 沿用现有 `/preview` 的"无令牌只读 + CSP `sandbox` + Host 校验"模型（不新增写能力）；静态壳/`manifest.webmanifest`/`sw.js`/离线壳/图标按静态资源处理（无令牌、无敏感内容）。
- **CSRF/DNS rebinding**：跨源请求因无 CORS 头且需自定义头（预检不通过）被浏览器拦截；表单无法发 `application/json`；Host 白名单阻止 DNS rebinding；沿用现有模型即可。新增的只读预览路由不改变任何状态。
- **输入校验**：所有请求体 ≤ 限制（保存 2 MB、事件/锁小包、预览构建 2 MB、**模板导入 ≤ 14 MB JSON（base64 编码；对应单包原始/解压 ≤ 10 MB，计算见 4.3）**、读取 ≤ 4 MB）；字段白名单、类型检查、长度上限；拒绝未知顶层字段；错误统一为 `{error, code}`，详细堆栈只进服务端日志（`logError/logWarn` 已有路径脱敏）。
- **幂等**：`save`/`rollback`/`templates/apply` 用 `requestId`；`preview-build` 用 `requestId` 去重；`import` 以 `id@version` 冲突拒绝。
- **限流/单飞**：单用户本机，不做通用限流；关键操作单飞（同一站点保存/预览在同一时刻只允许一个事务：租约互斥；客户端按钮 loading 防连点）。

### 7.3 路径与文件安全（服务端唯一裁决）

1. **白名单函数** `editPolicy(site, project)`：按项目类型/`outDir`/契约版本/支持层级返回允许的 `rel` 匹配规则、扩展名、最大尺寸、`brandFile` 键白名单；客户端清单不可信，服务端每次实时计算。
2. **路径规范化**：只接受相对路径；统一 `/`；拒绝空段、`.`、`..`、绝对路径、盘符、UNC、`\\?\`、`:stream`（ADS）、`\0`、控制字符、首尾空白、尾部 `.`/空格、Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9，含带扩展名形式）；长度上限（如 260 字符以内相对路径）；Windows 比较用 `toLowerCase` 一致化 + 真实文件系统校验；拒绝隐藏文件/目录。
3. **越界与符号链接**：`path.resolve(root, rel)` 必须在 `root` 内（`safeJoin`）；再 `fs.realpath.native()` 校验最终真实路径在站点真实根内（Windows 用 `toLowerCase()` 前缀比较）；对目标文件及每一级父目录 `lstat`，**任一级为符号链接/junction 即拒绝**（写操作新建目录时确保父目录真实路径在站点内）；不存在文件的新建只允许在已存在的合法父目录下进行；不跟随任何重解析点（防止目录联接逃逸，Windows 尤其重要）。预览工作区同步同样不跟随站点符号链接。
4. **敏感与禁止目录**：`isSensitiveFile(rel)`（复用 `projects.mjs`）、`BLOCKED_PATH_PARTS`（`node_modules/.git/.siteforge/.ssh/.aws/.gnupg/.kube/.docker`）、`outDir` 及产物候选（按项目类型）、`.astro/.vercel/.netlify`、缓存/日志目录、`logs`、隐藏目录；命中一律 403/404（读与写相同）。
5. **内容规则**：
   - 仅 UTF-8 文本；拒绝 NUL/非法编码；大小上限（`.astro` 256 KB、`.css` 512 KB、`site.json` 128 KB；批量总量 2 MB）。
   - `.astro`：**frontmatter 区（文件开头 `---` 到闭合 `---`）必须与当前磁盘逐字节一致**（否则 409 `FRONTMATTER_LOCKED`）；`<script>`/`<style>` 可保留但编辑器不解析其内部；不做完整 Astro 语法校验（由真实预览构建把关；保存后引导预览验证并可回滚——TR-15）。
   - **区块标记校验（B-01/B-03/B-05）**：保存的 `.astro`/`.html` 中 `data-sf-block` 必须全局唯一、符合 ID 正则；区块属性（`data-sf-block-type`/`data-sf-required`/`data-sf-replaceable`）只允许在合法元素上；重复 ID → 409 `BLOCK_ID_DUPLICATE`；若保存内容删除/改坏了模板要求的 `[data-sf-block][hidden]` 规则所在 `sf:base` 段，由服务端在 `sf-custom.css` 中补齐（`global.css` 中模板规则被用户源码编辑删改属用户自有源码，由模板 v2 默认与测试保证）。
   - **托管 CSS 校验**：`sf-custom.css` 托管段开始/结束标记完整（缺失/损坏 → 409 `MANAGED_CSS_BROKEN`）；`sf:blocks` 内规则仅允许 `[data-sf-block="<id>"]` + 白名单属性/值；`sf:theme` 仅由模板应用写入（见 4.4）；`sf:base` 由服务端确保存在。
   - `brandFile`（`site.json`）：JSON 合法；只允许白名单键（`title/description/author/brand/nav/footer/github/email/about`）变化；`url` 等禁止变化（若变化 → 409 `FIELD_LOCKED`）；`nav` 数组规范化与 `writeBrand` 同规则（label ≤ 30、href 字符串）；`about` 字符串/数组按现有规则；保留未知字段（客户端不得删除）。
   - `.html`（L2b）：大小上限；不强制 frontmatter；允许保留站点脚本（用户自己的静态页）；模板包内容另有更严规则（4.4）。
   - 写入前内容级敏感扫描（`detectSensitiveContent`）：命中凭据模式时返回 `warnings`（例如用户把 Token 贴进页面）；**MVP 不阻断**（用户自己的站点源码，阻断可能误伤示例代码），但 UI 明显提示；模板导入则直接拒绝。
   - 禁止把 `secrets.json`/密钥内容通过任何读取接口返回；读取接口仅返回白名单文本文件。
6. **错误与日志**：对客户端只返回 `rel`、通用原因与错误码，不返回绝对路径/堆栈；服务端日志记录 `siteId/rel/op/结果`，不记内容与令牌。
7. **写后校验**：回读哈希；不通过触发事务回滚（6.2）。

### 7.4 预览、画布、模板沙箱与 CSP（不得削弱现有边界）

| 上下文 | 地址/方式 | 脚本 | 网络能力（CSP/沙箱） | 父页面可否访问 DOM | 说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 工作台 | `http://127.0.0.1:<port>/` | 自身脚本 | 现有 CSP：`script-src 'self'`、`connect-src 'self'`、`frame-src 'self'`、`img-src … https:` 等 | — | 不变；**不静态加 manifest link**（进入编辑器后动态注入） |
| 现有真实预览 | `/preview/<siteId>/…` | 站点脚本（sandbox 允许） | `sandbox allow-scripts allow-forms allow-popups allow-modals`（opaque origin） | 否 | **保持不变**；任何新需求不得移除 sandbox 或加 `allow-same-origin` / `allow-top-navigation` |
| 现有素材 | `/site-assets/<siteId>/…` | 否 | `sandbox`（无脚本） | 否 | 保持不变 |
| 新真实预览（隔离构建） | `/page-editor-preview/<siteId>/<previewId>/…` | 站点脚本 | **与现有 `/preview` 相同的 `PREVIEW_SANDBOX_CSP`**；HTML/SVG/XML 加 sandbox；路径拦截同 `isBlockedRelPath`；只读、无令牌（M-11） | 否 | 新路由必须过安全回归；不改现有路由行为；允许站点自身外链（T10/X4） |
| 编辑态画布（主方案） | 静态壳 `/page-editor/canvas.html` + `<iframe sandbox="allow-same-origin">`（**无 allow-scripts**）；父页面把经白名单清洗的骨架 DOM 写入**现有壳文档** `#sf-canvas-root`（**不用 `document.write/open`**） | **否**（sandbox 不含 allow-scripts + 壳页 CSP `script-src 'none'` + 清洗） | 壳页 CSP **同时以 `<meta>` 与 HTTP 响应头下发**：`default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'`；父页 CSP 与之取交集 | **是**（allow-same-origin，同源；**Phase 0 报告 v1.0 已验证：Chrome 158/Edge 159**；**Firefox 未测**） | 仅加载本机 `/preview/…`、`/site-assets/…`、`data:`、`blob:` 图片/字体；禁止远程请求（远端 0 命中）；不执行站点脚本（DOM 创建脚本/内联事件均 0 执行）；清洗：白名单标签/属性、去 `<script>/<iframe>/<object>/<embed>/<form>/<link>/<meta>/<base>/<style>`、去事件属性、**去 `href` 或拦截点击 `preventDefault`**、`javascript:`/`vbscript:`/`data:text/html` 拒绝、规避 `id`/`class` 冲突、内联样式保留但远程 `url()` 被 CSP 阻断；覆盖层在 iframe `scroll`/`resize` 重算；**iframe `load` 守护**：发现文档不再是 canvas.html 立即重建并记安全事件；若 Firefox 验证不通过 → 切 postMessage 桥（`allow-scripts`、不含 allow-same-origin、严格 CSP + `MessageChannel`/来源校验），**不得**去掉 sandbox |
| 模板库预览 | iframe `sandbox`（无 allow-same-origin、无 allow-scripts）+ `srcdoc` 或同源只读模板预览路由；CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:` | 否 | 不联网、不执行 | 否 | 模板内容已被校验；此层为纵深防御 |
| 离线壳 | `/page-editor/offline.html`（SW 缓存） | 自身脚本（`script-src 'self'`） | meta CSP：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'`；无令牌 | — | 不缓存入口注入页；离线壳只读本地 IndexedDB/草稿 |
| Service Worker | `/sw.js`（根作用域） | 自身脚本 | 只缓存同源静态与离线壳；不缓存 `/api`、`/` 注入页、`/preview`、`/page-editor-preview`、`/site-assets` | — | 令牌/敏感数据不进缓存 |

**不向第三方发送数据（T10/X4 已确认口径）**：

- **编辑器新增代码**不发起任何跨域请求（无遥测/统计/崩溃上报/远程字体/远程脚本/CDN）；模板导入不联网；画布壳页 CSP 阻断远程图片/字体/连接；离线壳 `connect-src 'self'`；测试以网络拦截断言编辑器壳/画布/模板预览运行期间 0 第三方请求（AC-13）。
- **真实预览**（现有 `/preview` 与新隔离预览）是**用户站点自己的产物**，允许加载用户站点源码自带的外部资源（图片/字体/脚本）；那是用户站点自身行为，编辑器不新增此类引用，不视为编辑器新增第三方请求（X4/FR-93）。若用户要求"连用户站点里的外链也一律阻断"，需另行评审（可能破坏既有站点），不在本期范围。

### 7.5 威胁模型与安全回归清单（新增）

| 威胁 | 缓解 | 验证 |
| :--- | :--- | :--- |
| 恶意模板包：路径穿越/绝对路径/Windows 保留名/ADS/大小写绕过/符号链接条目 | 包解析阶段逐条校验、拒绝未声明条目、大小写不敏感去重；不落盘前不信任任何路径；入库后路径校验 | 单测（10+ 恶意样例）+ E2E |
| 压缩炸弹（zip bomb）/超大文件/超多条目 | 条目/单文件/总量/压缩比上限；仅 store/deflate；拒绝嵌套归档 | 单测（构造高压缩比样本） |
| 模板 HTML/CSS 注入脚本/外链/表达式/任意类选择器 | 白名单标签属性、禁用脚本/事件/外链/`{…}`/`@import`/`url(http)`/`!important`/`[hidden]` 选择器；选择器限定 `[data-sf-block-type]`/`.sf-*`；`data:` 图片限额；只做字符串替换；沙箱预览 | 单测 + E2E（注入样本不执行请求） |
| **模板替换受保护/正文承载区块（B-05）** | 只有 `data-sf-replaceable` 且非 required/非受保护类型/非表达式内/不含 `<Content`/`<slot` 的区块可被替换；片段声明受保护类型直接拒绝；plan/apply 两次校验；受保护块保留 `<Content />` | 单测 + E2E 恶意模板零写入；模板应用后构建/预览仍含文章正文 |
| **模板占位符导致未定义表达式（B-04）** | 仅目标 `.astro` 已从 `brandFile` 导入 `site` 才转 `{site.<key>}`；否则按 `site.json` 值 HTML 转义内联；不补 import/不改 frontmatter；apply 后断言无残留 `{{site.` | 单测（404/列表/标签/关于/首页）+ 真实构建/E2E |
| **画布同框架导航被片段带离（Phase 0 T6）** | 清洗移除 `<a href>`、`<meta>`、`<base>`；iframe `load` 守护发现非壳页文档立即重建；壳页 CSP `form-action 'none'`、`frame-src 'none'` | E2E（锚点/meta refresh 样本）+ Phase 0 记录 |
| **画布壳文档被 `document.write` 重写（Phase 0 T7）** | 禁止 `document.write/open`；只写入现有壳文档 `#sf-canvas-root`；壳页 meta CSP 必须保留（T5b 显示无 CSP 远程图片会加载） | 代码评审 + E2E 网络断言 |
| 画布 iframe 逃逸 / XSS 到工作台 | sandbox 仅 `allow-same-origin`（无脚本）+ 壳页 CSP `script-src 'none'` + 清洗；iframe 仅加载同源壳页；不把原始构建 HTML 直接写入画布（只写解析后的骨架）；DOM 创建节点而非直接信任字符串 | E2E（含 `<script>`/`onerror`/`javascript:` 样本）+ 手动安全评审 |
| **隐藏规则被模板/样式覆盖（B-03）** | `sf-custom.css` 的 `sf:base` 锁定 `[data-sf-block][hidden]{display:none!important}`（服务端补齐）；模板 v2 `global.css` 同规则；模板 CSS 拒绝 `!important` 与 `[hidden]` 选择器；画布同注入 | 真实构建测试隐藏 `section-head`/`post-list`/`tag-cloud`/`site-nav`；单测校验器 |
| **区块 ID 重复导致跨页样式串页（B-01）** | 模板 v2 全局唯一 ID（`home-hero`/`notfound-hero`）；服务端校验重复并拒绝；`sf:blocks` 只按唯一 ID 写规则；共享布局提示全站影响 | 单测 + 真实构建/E2E（首页 vs 404、首页 vs 列表页） |
| 预览沙箱被削弱/绕过 | 复用现有 `PREVIEW_SANDBOX_CSP`；新路由只读无令牌、路径拦截、realpath；安全回归覆盖新路由 | `server.test.mjs` 扩展 + 新增用例 |
| 路径穿越/符号链接/Windows 目录联接逃逸读取密钥 | 白名单 + realpath + 逐级 `lstat` 拒绝链接 + 敏感/禁止目录 + 仅白名单扩展名 | 单测（symlink/junction、`..`、`%2e%2e`、ADS、保留名、大小写）+ E2E |
| 令牌泄露（URL/日志/SW 缓存/草稿/模板/错误信息） | 令牌仅请求头；事件流用 `fetch`；SW 不缓存 `/api` 与 `/`；日志脱敏；错误不回显；草稿/模板不含令牌 | 单测 + E2E 检查 Cache Storage/IndexedDB |
| CSRF / DNS rebinding | 现有 Host/Origin/JSON/自定义头模型；不新增 CORS | `server.test.mjs` 扩展 |
| 只读/过期会话写入、并发覆盖 | `lockId` 服务端校验 + 站点租约 + 基线哈希 + `expectedCurrentSha` 二次确认 + 幂等键 | 单测 + E2E（双标签页/双上下文） |
| 保存/模板应用/回滚中途失败或崩溃损坏源文件 | 保存前快照 + journal + 原子写 + 补偿 + 启动恢复；失败零残留半写文件 | 单测（故障注入：写失败/rename 失败/崩溃模拟）+ E2E |
| 预览构建污染站点源文件或依赖（T5-B） | 工作区副本 + 工作区独立依赖安装/报错；不在站点目录执行安装；不 junction 站点 `node_modules`；`updateSite:false`；`cwd=workspace`；不复制 `.env`/密钥 | 单测/E2E 预览前后站点目录哈希快照对比（源文件 + `node_modules` + `package.json` + lockfile 零变化） |
| 第三方请求/遥测 | 编辑器自身代码审计 + E2E 断言壳/画布/模板预览零跨域请求；真实预览仅出现站点自身引用 | E2E 网络拦截 |
| 新增命令执行面 | 不新增任何接受命令/路径执行的接口；预览构建仅在工作区执行站点已有 `buildCmd`；锁/保存/模板接口不接受命令/URL；无 `eval`/`Function` | 代码评审 + 安全回归 |
| 恶意站点内容在真实预览中攻击工作台 | 现有 sandbox（opaque origin）+ 不放宽；预览在新标签页打开，不带 opener | 现有 + 新增测试 |
| 日志/错误信息泄露站点绝对路径或内容 | 统一错误格式；日志只记 rel/哈希/结果；详细错误仅服务端日志 | 代码评审 + 单测 |

---

## 8. 工程与交付

### 8.1 目录结构与子应用边界

```text
siteforge/
├─ server.mjs                         # 仅加：导入/注册页面编辑器路由；抽取预览策略（行为等价）
├─ src/
│  ├─ page-editor/
│  │  ├─ routes.mjs                   # 路由注册与请求编排（薄层；调用下列模块）
│  │  ├─ policy.mjs                   # 项目类型→支持层级、可写白名单、文件大小/扩展名规则、页面发现
│  │  ├─ files.mjs                    # 安全路径解析、读取、内容校验、写事务、journal、补偿
│  │  ├─ contract.mjs                 # sf-contract@1 解析/校验：区块 ID 唯一性、操作矩阵、受保护/可替换、字段、siteImport
│  │  ├─ managed-css.mjs              # sf-custom.css 托管段解析/归并/规范化（sf:base/sf:blocks/sf:theme）
│  │  ├─ snapshots.mjs                # 内容寻址快照、保留策略、回滚计划/执行
│  │  ├─ locks.mjs                    # 编辑锁（TTL/心跳/接管）+ 与 jobs 的站点租约衔接
│  │  ├─ watcher.mjs                  # fs.watch/轮询降级、去抖、自身回声抑制、订阅计数
│  │  ├─ events.mjs                   # 事件流（fetch 可读流）与状态快照
│  │  ├─ templates/                   # 清单校验、HTML/CSS/tokens 消毒、占位符/受保护校验、zip 读取、库管理、plan/apply
│  │  │  ├─ manifest.mjs  sanitize.mjs  placeholders.mjs  zip-read.mjs  library.mjs  apply.mjs  builtin.mjs
│  │  ├─ preview/                     # 隔离工作区同步、依赖准备(T5-B)、runBuildAt 调用、取消、产物发布、预览注册表/路由处理
│  │  │  ├─ workspace.mjs  deps.mjs  build.mjs  registry.mjs
│  │  └─ drafts.mjs                   # 服务端草稿镜像（T7，P1 可分期）
│  ├─ jobs.mjs                        # + 站点租约；cancel 钩子（向后兼容）
│  ├─ build.mjs                       # + runBuildAt(root, …) 与 AbortSignal、updateSite（默认行为不变）
│  ├─ templates.mjs                   # 内置模板升级 v2（仅新站点；旧站点不变）
│  └─ util.mjs                        # + atomicWriteFile 可选重试/mode；安全路径辅助
├─ public/
│  ├─ index.html                      # 不改（manifest 动态注入）
│  ├─ sw.js                           # Service Worker（根作用域，仅编辑器注册）
│  ├─ page-editor/
│  │  ├─ manifest.webmanifest  offline.html  canvas.html  icons/…
│  │  └─ css/page-editor.css          # 编辑器样式（复用 app.css 变量/主题）
│  └─ js/
│     ├─ app.js                       # 仅加 navItems/views/meta 的懒加载视图项；离开守卫复用
│     ├─ views/page-editor.js         # 懒加载桥：render 壳 → import editor
│     └─ page-editor/                 # 编辑器前端（原生 ESM，无打包；纯逻辑模块可被 Node 单测导入）
│        ├─ editor.js                 # 挂载/布局/路由内状态
│        ├─ api.js                    # 封装现有 api + 事件流 fetch
│        ├─ source-model.js           # 标记解析/源码补丁/字节保真（纯逻辑）
│        ├─ contract.js               # 区块操作矩阵/受保护/可替换/siteImport 纯逻辑（与后端契约规则同源测试）
│        ├─ blocks.js  properties.js  canvas.js  outline.js
│        ├─ history.js                # 撤销/重做命令栈（纯逻辑）
│        ├─ drafts.js                 # IndexedDB 草稿/会话缓存（无 DOM 依赖可测）
│        ├─ conflict.js  diff.js      # 冲突状态机、行级 diff（纯逻辑）
│        ├─ templates-ui.js  preview-ui.js  status.js  a11y.js
│        ├─ leave-guard.js            # 应用内守卫 + beforeunload/pagehide（X3）
│        ├─ offline.js                # 离线壳入口（仅离线页加载）
│        └─ pwa.js                    # manifest 动态注入、SW 注册/更新（仅进入编辑器后调用）
├─ tests/
│  ├─ page-editor-*.test.mjs          # Node 单测（随 npm test 运行）
│  └─ e2e/                            # Playwright 规格（*.spec.mjs；不参与 node --test）
├─ scripts/
│  ├─ verify-page-editor.mjs          # 本地一键校验（单测 + 安全 + 可选 E2E/性能）
│  ├─ perf-page-editor.mjs            # 性能测量脚本（Playwright）
│  └─ check-sw-manifest.mjs           # 校验 SW precache 清单覆盖静态 import 图
├─ playwright.config.mjs
├─ docs/page-editor/…                 # 本文档、third-party.md（若引入第三方）
└─ package.json                       # 仅 devDependencies + scripts（dependencies 不变）
```

**边界**：页面编辑器是 SiteForge 仓库内的**同源子应用**（独立 `src/page-editor`、`public/js/page-editor` 目录与测试），不新增进程/端口/服务；只通过 `server.mjs` 注册路由与 `app.js` 的懒加载视图接入；不修改现有业务视图（`views/*.js`）与现有 API 行为；数据目录独立子目录；新增代码与文档沿用仓库 MIT 许可（M-12）。

### 8.2 服务端集成与最小改动

- `server.mjs` 末尾（路由注册区）：
  ```js
  import { registerPageEditor } from './src/page-editor/routes.mjs';
  ...
  registerPageEditor({ route, sendJson, sendText, baseHeaders, HttpError });
  ```
  路由模块直接复用 `store.mjs`（`findSite/requireSite/activeSite/getConfig`）、`jobs.mjs`、`util.mjs`、`projects.mjs` 的导出；`server.mjs` 仅多一次模块导入（解析耗时毫秒级，符合启动增量 ≤ 100 ms 预算；不启动任何 watcher/定时器，直到有订阅/请求）。**不修改现有 `handle()` 的鉴权/CSP/预览逻辑**；`PREVIEW_SANDBOX_CSP`、`isBlockedRelPath`、`rewritePreviewHtml/Css` 抽成可复用模块并保持输出等价（现有 `server.test.mjs` 回归）。
- `jobs.mjs`：新增 `acquireSiteLease(siteId, label)/releaseSiteLease(siteId, token)/isSiteBusy(siteId)`；`assertSiteFree` 同时检查运行中任务与租约（抛 `HttpError(409,…, 'SITE_BUSY')`）；`startJob` 在 `createJob` 前调用；租约释放放 `finally`。现有 `startJob` 对无租约场景行为不变（`tests/jobs.test.mjs` 回归）。
- `build.mjs`：抽出 `runBuildAt(root, site, job, { install, signal, updateSite = true })`，`runBuild` 调用 `runBuildAt(site.path, …)`；`execLogged` 增加 `signal` 监听（`abort` → `killProcessTree` → 标记 canceled）；`cancelJob` 触发注册的取消函数。**预览路径 `install` 恒为 `false`（依赖由 `preview/deps.mjs` 在 `workspaceRoot` 准备）且 `updateSite:false`**；`findOutDir` 等传入 `{...site, path: root}` 的浅拷贝以保持函数复用。
- `util.mjs`：`atomicWriteFile(file, data, mode=0o600, options={ retries: 0, preserveMode: false })`（默认与现有行为一致）；新增 `sha256OfFile`、`isPathInsideReal` 等小工具；**不改** `safeJoin` 语义。
- `templates.mjs`：模板 v2 仅影响新站点；`createSiteFromTemplate` 接口不变；旧模板资产保持可读（历史站点）。
- **画布壳页 HTTP 头 CSP**：`public/page-editor/canvas.html` 由静态服务额外附带 `Content-Security-Policy` 响应头（与文件内 meta CSP 相同：`default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'`），实现上可在 `serveAppFile` 对该路径特判或新增静态分发分支；不改动其它静态资源与工作台 `index.html` 的 CSP（Phase 0 报告 v1.0 §2.2 要求：双通道下发，不依赖 meta 节点）。
- 启动时不注册 SW/不创建预览工作区；首次进入编辑器/首次预览时按需创建（FR-01、性能）。

### 8.3 前端集成与按需加载

- `app.js`：`navItems()` 增加 `{ id: 'page-editor', icon: 'layout', label: '页面编辑器' }`；`meta` 增加 `page-editor: { kicker: 'PAGE EDITOR', title: '页面编辑器' }`；`views` 增加一个**懒加载视图对象**：

```js
const pageEditorView = {
  render() { return `<div class="pe-boot"><span class="spinner"></span><p>正在加载页面编辑器…</p></div>`; },
  bind(state, route) {
    import('./views/page-editor.js').then((m) => m.mount(document.getElementById('view'), state, route))
      .catch((e) => { /* 显示加载失败 + 重试；不抛到全局 */ });
  },
  destroy() { /* 卸载编辑器、释放事件/定时器；不调用未加载的模块 */ },
};
```

  - 现有 `rerender()` 保持同步；编辑器模块只在路由进入后动态加载；离开路由时 `destroy()` 清理监听/轮询/离开守卫（加载竞态：用 route ticket 检查当前路由仍是 `page-editor` 再挂载；`destroy` 在模块尚未加载完成时置标志，加载完成后不挂载）。
  - 图标在 [public/js/icons.js](../../public/js/icons.js) 增加一个（本地 SVG）；样式复用 `public/css/app.css` 的 `data-theme`、CSS 变量、按钮/表单/弹窗类；新样式放 `public/page-editor/css/page-editor.css`（按需 `<link>` 注入或由编辑器模块加载；未进入编辑器不加载）。
- **PWA 资源按需注入（M-09）**：进入编辑器后由 `pwa.js` 动态创建 `<link rel="manifest" href="/page-editor/manifest.webmanifest">` 并追加到 `<head>`（不修改 `public/index.html`；未进入编辑器不产生 manifest 请求/不加载任何编辑器脚本/CSS/图标）；`navigator.serviceWorker.register('/sw.js')` 也仅在首次进入且在线时调用。
- **离开保护（X3）**：编辑器 `setLeaveGuard(async () => { await flushDraft(); 返回用户确认结果; })`；切页面/切站点/离开编辑器统一走该守卫（沿用文章编辑器习惯）；`destroy()` 时 `clearLeaveGuard()`；同时按 6.4 注册/注销 `beforeunload` 与 `visibilitychange`/`pagehide` 草稿落盘监听。
- **主题**：复用 `data-theme` 与 `sf-theme`；编辑器所有浮层/弹窗用现有 `ui.js` 的 `openModal/confirmDialog/toast`；图标/状态用文字 + 颜色双通道。
- **API 封装**：`public/js/page-editor/api.js` 复用 `api.js` 的 `TOKEN` 与错误处理模式；对事件流用 `fetch(url, {headers:{'x-siteforge-token':TOKEN}, signal})` + `ReadableStream` 解析；`SESSION_INVALID` 走现有 `onSessionInvalid`（提示刷新；草稿已在 IndexedDB）。
- **未进入编辑器零开销**：不注册 SW、不打开 IndexedDB、不创建定时器、不加载编辑器 CSS/JS、不注入 manifest link（静态 `index.html` 不修改，无额外资源请求）。

### 8.4 构建、打包与依赖（T1、D5 已确认）

- **服务端**：继续保持零运行时第三方依赖、仅 Node 内置模块（`node >= 18.17.0`，`package.json` 的 `dependencies` 保持不存在）；新代码不使用 Node 20+ 专属 API（`fs.cp` 若用需检查 18.17 可用——建议手写复制循环避免兼容问题）；`AbortSignal` 等已存在。
- **前端**：继续无打包步骤、原生 ES Modules；MVP 不引入第三方运行时库。**若后续引入**（如 CodeMirror 6 / SortableJS，P1）：必须本地 vendor 到 `public/vendor/`（或懒加载 chunk 文件），不得 CDN/远程加载；记录版本、来源 URL、许可（MIT 等）到 `docs/page-editor/third-party.md` 与 `THIRD-PARTY-NOTICES`（若采用，M-12）；保留许可头；只在打开源码面板/需要时懒加载，不进入编辑器初始 chunk；包体计入 T10 独立预算；打包工具（如 esbuild）仅作 devDependency 且产物入库；**不要求运行 SiteForge 前执行 `npm install`**。
- **许可与文档（M-12）**：新增代码与文档沿用仓库 **MIT 许可**（仓库 `LICENSE`）；实现阶段更新 docs 索引（把 `docs/page-editor/` 纳入文档目录说明）；如引入第三方库，按上款登记版本/来源/许可，并前置 `THIRD-PARTY-NOTICES` 工程约定。
- **PWA 资源**：`manifest.webmanifest`、`sw.js`、`offline.html`、`canvas.html`、图标均为静态文件放 `public/`；SW precache 清单显式维护并由 `scripts/check-sw-manifest.mjs` 校验（CI 运行）；SW 版本常量随 `package.json` 版本/手工递增（不依赖构建）。
- **打包分发**：与现有 SiteForge 一起打包（整个仓库/目录拷贝，`public/` 与 `src/` 随包）；`启动织站.bat`、`start.sh`、`创建桌面快捷方式.bat` 不需要改动；`public/sw.js` 在静态目录下由现有静态服务自动提供（`Content-Type: text/javascript`，`Cache-Control: no-cache`）。
- **`package.json` 变化（建议）**：`devDependencies`: `playwright`（或 `@playwright/test`）、`axe-core`（可选）；`scripts`: `"test": "node --test"`（不变）、`"test:e2e": "playwright test"`、`"verify": "node scripts/verify-page-editor.mjs"`、`"perf": "node scripts/perf-page-editor.mjs"`；`engines` 不变。
- **CI（NFR-QA-03，**托管平台待确认**）**：仓库当前不是 git 仓库且无 `.github/`（C12）；团队建议托管后新增 `.github/workflows/ci.yml`，并配套本地 `npm run verify` 等价脚本；**CI 矩阵**：Windows + Ubuntu、Node 20/22，并**至少在 Node 18 运行 `npm test`**（与 `engines.node >= 18.17.0` 一致，M-10）；CI 需要 `npm ci` 安装 devDependencies（Playwright 浏览器缓存）；运行 SiteForge 本身仍不需要。CI 托管平台仍为待确认小项，不阻塞本地校验与实现。

### 8.5 Windows 优先与多浏览器（D8 已确认）

- **Windows**：路径规范化/保留名/ADS/大小写/符号链接与 junction（7.3）；原子写 rename 重试（6.2）；换行/BOM 保真（3.4）；含空格/中文/长路径（≤260 的相对路径限制 + Node 长路径前缀暂不启用；对超长路径给明确拒绝而不是静默失败）；**T5-B 工作区依赖安装不依赖 junction（已放弃站点 `node_modules` junction 复用；Phase 0 实测单 junction 会向站点 `node_modules` 写 14 个缓存条目）**；`fs.watch` 递归在 Windows 可用、OneDrive 目录降级轮询（A-05 **未在 Phase 0 验证**，Phase 1/6 验证）；`taskkill /T /F` 取消构建（复用 `killProcessTree`）。
- **浏览器矩阵（D8）**：Windows 10/11 上 Chrome/Edge 最新两个稳定版 P0；Firefox 最新稳定版 P1（核心流程必测）；Safari 与移动浏览器不承诺。所依赖的平台能力：`<iframe sandbox>` + 同源 `contentDocument`（A-01；**Phase 0 报告 v1.0 已验证 Chrome 158/Edge 159；Firefox 未安装未测，实现阶段合并前用 Playwright Firefox/本机 Firefox 复跑 canvas fixture 与核心 E2E**；备选 postMessage 桥仅兜底）、IndexedDB、Service Worker（`127.0.0.1` 为安全上下文）、`BroadcastChannel`、`fetch` 可读流、`AbortController`、`structuredClone`。不使用 `:has()`、CSS nesting 等新特性；`color-mix()` 仅用于站点 CSS（编辑器自身不依赖）。
- **PWA**：安装体验以 Windows Edge/Chrome 为主；Firefox 仅保证离线壳与编辑器可用；移动端不承诺。

### 8.6 测试策略

**单元测试（`node --test`，随 `npm test`，零第三方依赖）**

| 模块 | 用例要点 |
| :--- | :--- |
| `source-model.js` / `contract.js`（纯逻辑，Node 可导入） | 标记定位：嵌套同标签、属性含 `>`、`{…}` 表达式含 `<`/`>`/引号/嵌套大括号、`<script>/<style>` 原始文本、frontmatter、CRLF/LF/混合、BOM、中文/emoji、无末尾换行；字段文本替换的转义；排序/删除/复制的字节保真（未改区间逐字节相同）；解析失败降级；`data-sf-bind`/`data-sf-field`/`data-sf-image` 边界；**区块 ID 全局唯一校验（重复拒绝、新 ID 分配、复制重命名）**；**操作矩阵**（表达式内/受保护/静态/嵌套/相邻可调序组）；**受保护原因计算**（`data-sf-required`、保留类型、`<Content`、`<slot`）；**可替换判定**（`data-sf-replaceable` 且非受保护/非表达式内）；**siteImport 检测**（`import site from '<brandFile 相对路径>'`、别名/其他来源/缺失） |
| `managed-css.mjs` | 托管段解析（`sf:base`/`sf:blocks`/`sf:theme`）与缺失/损坏检测；`sf:base` 自动补齐；`sf:blocks` 归并/排序/白名单属性校验；`sf:theme` 模板 CSS 消毒（拒绝 `!important`、`[hidden]` 选择器、非 `[data-sf-block-type]`/`.sf-*` 选择器、远程 url、`@import`）；tokens 声明解析/替换；**跨页隔离：`home-hero` 规则不影响 `notfound-hero`** |
| 模板校验与占位符（`templates/*`） | 清单/路径/类型/大小/哈希/压缩炸弹/恶意 HTML/CSS/tokens 样本；**受保护类型片段拒绝**；`.astro`/JS/图片/字体/外链拒绝；**占位符转换**：有 `site` import → `{site.<key>}`（整元素时加 `data-sf-bind`）、属性整值 → `alt={site.<key>}`；无 `site` import → HTML 转义内联 + warning；静态 HTML → 内联；残留 `{{site.` 断言；空值 warning；plan 跳过 `SKIPPED_PROTECTED`、无有效变更 422；apply 重校验 `PLAN_STALE`/零写入 |
| `history.js` / `conflict.js` / `diff.js` | 撤销/重做栈上限、合并防抖、保存后清空；冲突状态机所有转移；行级 diff 正确性（空文件、CRLF、末尾换行） |
| `drafts.js`（纯逻辑部分：序列化/合并/rev 比较/配额） | 草稿按站点+页面隔离；共享文件合并；基线比较判定（未变/已变/删除）；IndexedDB 适配层用内存假实现测试；草稿保留策略 |
| `policy.mjs` / `files.mjs` | 各项目类型白名单（Astro/静态/Hexo/Hugo/VitePress 的 `public`/`outDir` 判定）；层级识别（L1/L1-old/L2a/L2b/L3/L4）；路径穿越（`..`、`%2e%2e`、反斜杠、绝对路径、盘符、UNC、ADS、保留名、尾部点/空格、大小写）；符号链接/junction 拒绝（临时目录构造）；敏感文件/禁止目录；frontmatter 不可变校验；`block ID` 全局唯一/重复 409；`site.json` 键白名单与未知字段保留；大小/UTF-8/二进制拒绝 |
| 快照与写事务 | 快照内容寻址/去重/保留策略/不删最近一个；保存前快照；rollback 先快照当前；新增文件回滚删除；写失败/rename 失败/回读哈希失败的补偿与 journal 恢复（failpoint 注入：可注入 fs 适配器或替换 rename 包装）；幂等重放；冲突零写入 |
| 锁与租约 | 获取/心跳/过期/接管/释放/旧 lockId 被拒；租约与 `startJob` 互斥（现有 `jobs.test` 语义不变）；租约释放后任务可启动；跨站点互不影响；预览/保存/模板/回滚缺写锁被拒；**隐藏/后台恢复（R-06）**：锁过期且无其他持有者时同一 `clientId`/`tabId` 静默重取为可写（新 `lockId`）；已被接管后恢复返回只读并拒绝写入；`visibilitychange`/`pageshow`/`focus` 恢复时立即补发心跳与状态对账（不依赖后台定时器）；锁丢失/被接管期间草稿不被清空 |
| 预览（T4/T5-B） | 工作区同步/排除规则（含 `.git`/`.env`/outDir/`node_modules` 不复制；**排除 `workspace/.astro`、`node_modules/.astro`、`node_modules/.vite`、`dist`、工作区 lockfile 且不回写站点**）；草稿叠加/新增文件；**依赖预检**（无 `node_modules`/悬挂 junction/链接目标指向站点/缺少关键 bin → 启动构建前 `DEPS_UNAVAILABLE`，不靠构建报错发现）；**工作区依赖准备**：无 package.json、缺依赖自动安装、安装失败 `DEPS_UNAVAILABLE`、`depsKey` 复用、锁文件/依赖只在工作区变更、工作区不放 junction 指向站点依赖；**预览前后站点目录（源文件 + `node_modules` + `package.json` + lockfile）逐文件哈希零变化**；无 `buildCmd` 静态特例；`runBuildAt` 在临时目录 + 假构建脚本（node 复制/失败/超时/取消）；不更新 `site.lastBuildAt`；产物发布/保留 2 个/清理；预览注册表与路由路径校验（不存在的 previewId、穿越、敏感路径、SVG/XML sandbox）；预览资源可访问（CSS/图片/草稿新增文件 200、缺失 404） |
| 服务/接口 | 用临时 `SITEFORGE_HOME` 与临时站点起真实 `server.mjs`（沿用 `tests/server.test.mjs` 方式）：新接口无令牌/坏 Origin/非 JSON → 401/403/415；Host 校验；保存/冲突/回滚/锁/模板/预览全链路；只读接口不泄露敏感文件；`/page-editor-preview/*` 无令牌只读模型与现有 `/preview` 等价 |
| 兼容 | 现有 101 项测试全过（见 8.9）；`templates.mjs` 模板 v2 新站点快照与 v1/v2 等价（Phase 0 A-06） |

**浏览器 E2E（Playwright，devDependency；`tests/e2e/*.spec.mjs`）**

- Fixture 策略：① 用 `POST /api/sites/create`（内置模板 v2）在临时目录生成 L1 站点；② 用"假构建"静态 fixture（纯 Node 构建脚本，无需网络/安装）验证预览构建的同步/增量/失败/取消/隔离/T5-B 依赖失败；③ 真实 Astro 构建用例作为**可选集成 job**（需 `npm install`，允许联网/缓存），验证模板 v2 真实构建预览、隐藏规则、占位符内联与受保护区块；④ 错误构建命令注入；⑤ 缺 `site` import 的 404/列表/标签页 fixture（内置模板天然覆盖）。
- 覆盖需求单 **AC-01–AC-21** 对应场景（含 v0.2 新增 AC-20/AC-21）：
  - 入口/懒加载/无额外进程；未进入编辑器无 manifest 请求/无编辑器资源；站点切换与草稿不丢。
  - 编辑 → 骨架即时反馈（同源画布，Chrome/Edge；Firefox 核心流程）→ 预览（隔离构建）→ 保存 → SiteForge 构建；源码与画布一致、保存字节保真（CRLF/中文/空格路径）；`.astro` frontmatter 保存前后字节不变。
  - 模板：合规 v1 包导入/应用（`scope=site` 与 `scope=page`）/快照回滚；非法包（含 JS/`.astro`/外链/站点资产/任意选择器/`!important`/`[hidden]`）零写入；受保护区块替换拒绝零写入且文章正文仍渲染（B-05）；未导入 `site` 页面应用占位符模板后真实构建成功、无未定义变量（B-04）；`scope=page` 不写 tokens/theme。
  - 作用域与显隐：首页 vs 404、首页 vs 列表页区块样式互不影响（B-01）；真实构建中隐藏 `.section-head`/`.post-list`/`.tag-cloud`/`.site-nav` 生效（B-03）；主题仅整站、无页面级主题入口（X1）。
  - 可信数据：刷新/崩溃恢复草稿（IndexedDB）；beforeunload 尽力提示为可选观察；离线编辑与恢复（`context.setOffline` + 离线壳）；外部文件改动冲突；构建/部署占用锁与预览互斥；预览构建失败/取消；**预览缺依赖/安装失败时报错且站点 `node_modules`/`package.json`/lockfile 不变（T5-B）**；保存失败注入（只读目录/占用）；无 `.git` 项目全流程；双标签页锁与接管。
  - 隐藏标签页锁恢复（R-06）：模拟标签页隐藏超过 TTL（或后台节流）后切回——无其他持有者时客户端立即心跳/静默重取可写并提示已恢复；已有其他会话接管时保持只读、展示持有者与"接管"入口、草稿保留且不自动抢占；双标签页 + 长隐藏 E2E 用例覆盖。
  - 分层：L1-old 降级（无区块/无模板且界面明示）、L2a 源码+CSS、L2b 无启发式区块、L3 只读且不读写、L4 不支持（AC-20）。
  - 安全：敏感路径拦截；**编辑器自身（壳/画布/模板预览）零第三方请求断言**；真实预览仅出现站点自身引用的外部资源（T10/X4）；模板脚本不执行；**画布沙箱 E2E（Chrome/Edge/Firefox 核心）**：注入样本（DOM 创建 `<script>`、内联事件属性、`javascript:`、表单、iframe/object/embed、远程图片/CSS）不执行且远端 0 命中、CSP violation 记录、同框 `<a href>`/表单/iframe 导航被阻断、iframe 意外导航重置、覆盖层随 iframe `scroll`/`resize` 重算、壳页 CSP 同时有 meta 与 HTTP 头；**SW 缓存键/令牌断言**（缓存不含 `/`、`/index.html`、`/api`、`/preview`，缓存文本不含令牌）；预览产物响应带 `/preview` 同款 sandbox CSP。
  - 界面：深浅主题；键盘主流程与 axe 检查；性能采样。
- 视口/浏览器：Chromium（Windows/Ubuntu）必跑；Firefox 核心用例；Safari 不承诺。

**CI / 本地校验**

- `npm run verify`（本地）：单测 → SW 清单校验 → 安全回归 →（可选）E2E Chromium → 性能记录；`npm test` 保持纯 Node。
- GitHub Actions（**托管平台待确认**；若暂不托管则本地 `npm run verify` 等价留痕）：矩阵 Windows/Ubuntu × Node 20/22，**并至少在 Node 18 运行 `npm test`**；单测+安全；E2E Chromium（Windows+Ubuntu）与 Firefox 核心；性能基线（超预算 20% 告警并记录，由用户决定是否阻塞）；真实 Astro 构建 job 可设 `continue-on-error` 或按标签触发；总时长目标 ≤ 15 分钟（NFR-QA-03）。
- 测试数据全部临时目录 + 隔离 `SITEFORGE_HOME`；不依赖真实网络（真实 Astro job 除外）；不触碰用户真实站点/数据目录。

### 8.7 性能预算（T10 已确认；可测指标、场景与口径）

**基准（沿用需求单 NFR-PERF 建议）**：Windows 11 本机、Node 20 LTS、Chrome/Edge 最新稳定版、内置模板 v2 站点（≤50 篇文章、≤300 个站点文件、依赖已安装）；5 次取中位数；CI 记录基线；超预算 20% 告警并记录（默认不阻塞，用户可改为阻塞）。

**T10 已确认口径**：① 编辑器初始懒加载 JS+CSS ≤ **120 KB gzip**（目标，首期以实际测量校准）；② 新增前端 JS+CSS 总量 ≤ **300 KB gzip**（硬上限，不含图片/字体）；③ 后续若引入 CodeMirror，单独懒加载 ≤ **220 KB gzip**（未实测）并须重裁总量；④ 真实预览不设时长上限；⑤ CI 超预算 20% 告警并记录；⑥ 真实预览允许用户站点代码自身外链（编辑器自身代码零第三方请求，X4）。下表其余细项阈值为团队建议，待首期实测校准。

| 指标 | 建议预算 | 场景与测量方式 |
| :--- | :--- | :--- |
| 编辑器初始资源（懒加载 chunk：JS+CSS，gzip） | **≤ 120 KB**（T10 目标；硬上限沿用 NFR 总新增 ≤ 300 KB） | 首次点击入口到 `page-editor.js` 加载完成；统计实际请求的编辑器文件 gzip 体积（`zlib.gzipSync` 或服务器压缩后大小）；不含浏览器缓存；**不含进入编辑器前的 manifest**（动态注入） |
| 编辑器视图首次可交互 | 冷启动 ≤ 2.0 s；再次进入 ≤ 1.0 s | Playwright：点击侧栏入口 → 页面/站点选择器可用（`performance.now()`）；冷=新 context，暖=同 context 二次进入 |
| 打开页面并呈现可编辑区块（骨架画布） | ≤ 1.5 s | `page/open` 往返 + 解析 + iframe 首帧可点击（不含任何真实构建）；L1 基准站点 |
| 选中区块 / 属性修改到画布更新 / 排序落定 | ≤ 100 ms / ≤ 200 ms / ≤ 300 ms | `PerformanceObserver` long task ≤ 50 ms；事件到下一帧绘制（rAF 打点） |
| 文件监听标记 | 事件到达后 ≤ 1.5 s | 测试脚本写盘 → 客户端进入"外部改动"状态的时间（含服务端去抖 150 ms + 事件流传输） |
| 草稿自动持久化 | 输入停顿后 ≤ 1.5 s 写入；单次写入 ≤ 100 ms | 防抖 600 ms 上限；`indexedDB` 事务耗时；页面隐藏立即触发 |
| 保存到站点（单页 ≤ 256 KB、一次 ≤ 5 文件） | 服务端 P95 ≤ 500 ms；界面反馈 ≤ 1 s（含快照） | 基准脚本 50 次请求；Playwright 点保存到成功提示 |
| 预览构建 | **无总时长上限**（T10）；沿用安装 10 分钟/构建 20 分钟超时；构建期间 UI 响应 ≤ 100 ms；必须显示阶段/耗时并可取消 | 假构建 fixture 测调度/取消/隔离/增量同步耗时；真实 Astro 构建与 T5-B 首次依赖准备另行记录供参考；不纳入通过/失败阈值 |
| 预览工作区同步（基准站点） | ≤ 300 ms（不含依赖安装/构建） | 基准脚本：同步+叠加草稿到调用构建前 |
| 内存 | 单标签页编辑 1 个页面 10 分钟，增量 ≤ 150 MB | Chrome 性能面板/`performance.memory` 采样；撤销栈上限 200 条；画布 iframe 切换页面时销毁重建 |
| 新增前端静态资源总量 | JS + CSS gzip ≤ 300 KB（硬上限，T10；不含图片/字体） | 静态文件 gzip 汇总（`scripts/check` 脚本）；第三方懒加载 chunk 单列（若引入 CodeMirror，≤ 220 KB gzip 且重裁总量，**未实测**） |
| 对 SiteForge 的影响 | 未打开编辑器：零额外运行时开销、零额外请求；冷启动增量 ≤ 100 ms；现有接口/构建/部署耗时无显著变化 | 启动到 `/api/health` 可用的时间与改动前基线对比；现有基准脚本回归；未进入编辑器网络面板无 manifest/编辑器资源 |
| 静态检查 | 初始 chunk 不含编辑器代码（`app.js` 静态导入图中无 `page-editor/*`）；`index.html` 不含静态 manifest link | 构建/CI 脚本断言 |

> 口径说明：① 骨架画布打开不触发真实构建，故 ≤ 1.5 s 可达；真实构建预览耗时由站点决定，单独计量、不设上限。② 包体按 gzip；若后续引入 CodeMirror，需把"初始 ≤120 KB"与"总新增 ≤300 KB"重新裁决（T10）。③ 阈值细项为团队建议，待首期实测校准并写入 CI 基线；**从 Phase 1 起持续记录前端初始/总包体（gzip）趋势；若初始包体超过 120 KB 目标，按 9.3 ④ 可裁减清单与用户协商，T10 已确认的 300 KB 硬上限不变（R-08）**。

### 8.8 可访问性阶段策略

- **阶段 1（随 MVP）**：语义化结构（地标/标题层级/表单 label）；键盘可完成主流程——侧栏入口 → 选站点/页面 → 用"结构大纲"面板选择区块（按钮/列表项）→ 上移/下移/删除/复制按钮 → 属性面板修改 → 源码面板（textarea 原生可访问）→ 保存/预览 → 冲突选项/对话框（复用 `ui.js` 的焦点管理）；Esc 关闭浮层、Enter/Space 激活；可见焦点样式；对比度满足 WCAG 2.2 AA（浅色暖纸 + 深色两套主题的编辑器控件）；状态用文字 + 图标/颜色双通道，`aria-live="polite"` 播报保存/冲突/离线/构建状态；画布 iframe 设 `title` 并在视觉上标注"鼠标操作画布；键盘请使用结构大纲"，画布本身不进入 Tab 序列（`tabindex=-1`），避免焦点陷阱；拖拽必须同时提供按钮替代（FR-20），不可操作区块禁用态需有可读原因；`prefers-reduced-motion` 可选；axe-core 在关键界面（编辑器主界面、属性面板、冲突弹窗、模板库、源码面板）无 serious/critical 问题（E2E 注入）。
- **阶段 2（下一阶段，明确后置）**：完整 WCAG 2.2 AA 审计与屏幕阅读器实测；画布/预览交互的可访问性增强；高对比度模式；动效减弱；快捷键自定义与帮助；可访问性说明文档。预览中的用户站点内容不属于编辑器界面范围（内置模板尽量基线）。

### 8.9 与现有 101 项测试 / API 的兼容性影响

| 现有资产 | 影响 | 回归与新增 |
| :--- | :--- | :--- |
| 101 项 Node 测试（18 文件） | 预期全部通过；`jobs.test.mjs` 的并发 409 语义保持（租约仅在新增操作中使用）；`server.test.mjs` 的预览/素材/令牌/Host/CORP 断言保持；`projects/content/ui/util/...` 不修改被测导出 | `npm test` 全量通过作为合并门槛；新增测试不改变旧断言 |
| 现有 `/api/*` 接口 | 不修改请求/响应/状态码；`/api/jobs/:id` 新增任务类型 `preview-build`（`meta.origin='page-editor'`）——SiteForge 的 `listJobs/recoverRunningJob` 过滤该 origin（小改动需回归 `core/ui` 相关纯函数测试） | 现有接口 smoke + 新增过滤函数单测 |
| `/preview`、`/site-assets` 路由 | 行为/CSP 不变；预览策略抽取为共享模块（等价）；新路由 `/page-editor-preview/*` 独立 | 现有安全回归 + 新路由安全用例（无令牌只读模型，M-11） |
| `config.json`/`secrets.json`/数据目录 | 结构不变；新增 `page-editor/` 子目录；不写入密钥 | `store` 测试不变；备份/回滚测试 |
| `public/` 前端与 `app.js` | 仅加导航项/视图/meta；`public/index.html` 不改（manifest 动态注入）；现有视图不改；未进入编辑器不加载编辑器资源 | 现有 UI 测试 + E2E 懒加载/无 manifest 请求断言 |
| `package.json` | `dependencies` 保持空；`engines` 不变；仅 devDependencies/scripts | CI 检查 `dependencies` 为空；`npm test` 不依赖安装 |
| 内置模板 `templates.mjs` | 升级为 v2（加 `data-sf-*` 标记、`data-sf-replaceable`/`data-sf-required`、字段标注、`sf-custom.css` import、`global.css` 隐藏规则）会改变**新建站点**的模板文件；旧站点不变（不自动升级）；现有模板相关测试（`content.test.mjs` 等）需按 v2 更新；`createSiteFromTemplate` 行为接口不变 | 新增模板 v2 快照/标记/操作矩阵测试；Phase 0 A-06 用 Astro 构建对比 v1/v2 DOM 与样式等价 |

---

## 9. 对比矩阵与结论

### 9.1 方案对比矩阵（团队评分，1–5 分，5 最优；权重同权，仅供决策参考）

| 维度 | A. GrapesJS 主引擎 | B. Puck / Craft.js（React） | **C. 自研标记契约 + 原生 ESM（推荐，已随 T1 确认）** | D. 混合（自研 L1 + GrapesJS L2） |
| :--- | :---: | :---: | :---: | :---: |
| 可行性（与源码事实源/现有架构契合） | 2（自有组件树，Astro 往返需另写映射层） | 1（React 组件 + JSON 文档模型，须改造站点渲染） | **5**（源码即文档；直接接现有原生前端与沙箱） | 3（两套模型并存） |
| 用户体验（可视化即时反馈、模板、源码联动） | 4（画布/样式/拖拽成熟） | 4（组件化编辑体验好，但只对 React 站点） | **4**（需自研交互，但贴合博客页面区块与属性；骨架画布动态区有差异） | 4（体验取决于两套实现的一致性） |
| 多框架覆盖 | 2（仅 HTML/CSS 型产物较顺） | 1（只对 React 组件站点） | **4**（L1 完整、L2 源码/CSS、L2b 仅源码/CSS（X5）、L3 只读） | 3（L2 静态 HTML 更顺，但 L3+ 仍无解） |
| 实现复杂度（分越高越简单） | 2（集成 + 源码映射 + 主题化 + 安全） | 2（引入 React/打包 + 模型错位） | **3**（自研前端量大，但路径直接、可增量交付） | 1（两套引擎 + 两套测试） |
| 性能 / 包体 | 2（仅核心 JS 286.5 KB gzip，超预算风险高） | 2（React + 主包 183 KB gzip + chunks + CSS） | **5**（初始 ≤120 KB gzip 目标；无第三方运行时） | 2 |
| 安全（供应链 + 沙箱控制） | 3（第三方旧依赖、清洗配置复杂） | 4（生态依赖多；但无自有画布 iframe 访问） | **5**（无第三方依赖；沙箱/白名单/令牌完全可控） | 3 |
| 维护性 | 4（社区活跃，但 286 KB 级依赖升级需回归） | 4（活跃；React 生态升级频繁） | **4**（自研需团队自维护，但边界清晰、代码量可控） | 2 |
| 交付周期 | 3（集成成本高，短期难落 L1） | 2（需引入构建链与 React，周期长） | **4**（分阶段可交付；Phase 0 去风险） | 2 |
| **合计（满分 40）** | **22** | **20** | **34** | **20** |

**结论**：选择 **C（自研原生 ESM 标记契约编辑器 + 隔离工作区真实构建预览）**（T1 已确认）。GrapesJS/Puck/Craft 均属"自有文档模型"编辑器，与"直接改写 Astro/HTML/CSS 源码且不引入构建步骤/不超包体"的核心约束冲突；混合方案只增加复杂度而不解决 L1 的源码事实源问题，且 X5 已确认 L2b 不做启发式区块编辑。

### 9.2 推荐结论与关键取舍（已确认，T1–T10、X1–X6、D1–D9）

1. **源码事实源 + 标记契约（T2、B-01）**：内置 Astro 模板升级 v2（`data-sf-*` 属性、一个内联 `<span>`、`sf-custom.css` 引入、`global.css` 隐藏规则、`<!-- sf-contract:1 -->` 文件标记（契约标识 `sf-contract@1`）；区块 ID 全站唯一）；页面可视化编辑只作用于标记区间与操作矩阵允许的动作；未标记/解析失败时降级为源码 + CSS 编辑，不猜测写入。旧模板站点（L1-old）默认降级为源码 + CSS + 预览 + 保存；"升级标记"列 P1。
2. **编辑态画布 = 骨架渲染（A-01）**：同源受控沙箱 iframe（`sandbox="allow-same-origin"` 无 `allow-scripts` + 严格壳页 CSP（meta + HTTP 头）+ 白名单清洗 + 导航守护）由源码 + CSS 即时生成；动态内容占位。Phase 0 报告 v1.0 已在 Chrome 158/Edge 159 验证通过；Firefox 未测，postMessage 桥仅兜底；不为画布放宽现有预览沙箱。
3. **真实构建预览 = 隔离工作区副本构建（T4、T5-B）**：正式源文件与站点依赖全程不被写入；依赖只在隔离工作区准备/安装（跨预览复用），缺失/失败报错提示；不再 junction 复用站点 `node_modules`；产物通过新路由 `/page-editor-preview/...` 提供（与现有预览同等 sandbox）；复用任务锁、可取消、不设总时长上限；MVP 新标签页打开，视口切换在编辑态画布（X2）。
4. **工程形态（T1、T9）**：服务端零运行时依赖；前端原生 ESM、无打包；MVP 不引入第三方编辑器库/CodeMirror，源码面板原生 `textarea` + 行号；Playwright/axe 仅 devDependencies；SiteForge 启动无需 `npm install`；未进入编辑器不加载任何编辑器资源/不注册 SW/不请求 manifest。
5. **数据可靠性（D7、D9/T6、X3）**：保存前快照 + 内容寻址存储 + 更新 journal + 原子写 + 补偿/启动恢复；基线哈希冲突检测（永不静默覆盖）+ 校验后的显式覆盖；编辑锁（TTL/心跳/接管）+ 站点租约；`beforeunload` 尽力提示 + 草稿实时落盘；无 `.git` 全流程可用且不触碰 `.git`；多实例跨进程锁不支持并明示。
6. **PWA/离线（D3/T7）**：根作用域 SW；入口注入页不缓存、离线壳无令牌；离线只编辑最近打开的页面草稿 + 最近页面清单；恢复后校验会话 + 冲突检查 + 用户确认保存，不自动覆盖、不静默丢弃。
7. **模板（T8、X1、X6、B-02/B-04/B-05）**：仅 SiteForge v1 受限本地模板包；本地 zip/文件夹；清单（`license`/`version` 必填、`author` 建议不强制）+ 中性 HTML 区块片段 + 令牌 + 受限 CSS；无 JS/`.astro`/外链/站点资产；不做 URL/市场/Git 抓取；任意网页主题不可直接导入；只替换 `data-sf-replaceable` 区块；占位符按目标页 `siteImport` 转换或内联；模板应用前自动快照、应用失败零写入；模板应用 `scope=page` 不含 tokens/theme（X1）。
8. **多框架（D4、T2、T3、X5）**：MVP 验收基准 L1（模板 v2）；L1-old 降级；L2a 源码 + CSS + 预览（自带契约才区块/模板）；L2b 仅源码 + CSS/token + 预览 + 保存；L3 仅识别 + 只读；L4 不支持；界面明示当前支持层级。

### 9.3 分阶段实现计划与粗略工作量（团队建议；含单测，含 20–30% 缓冲）

| 阶段 | 内容 | 产出 / 退出标准 | 估算（人日） | 依赖 |
| :--- | :--- | :--- | :---: | :--- |
| **Phase 0 原型验证（去风险）** | **已产出报告 v1.0（Go（有条件））**：验证 A-01/A-02（画布同源无脚本 iframe 与 CSP 网络隔离；Chrome 158/Edge 159）、A-04（T5-B 工作区独立依赖 + 真实 Astro 模板构建 + 站点零改动）、B-03 隐藏规则真实构建、模板 v2 最小样例（A-06 部分）、最小 SW 模型。**报告列明的未验证项转入后续阶段**：Firefox（Phase 2/6）、A-05（Windows `fs.watch`/OneDrive）、A-12 全页面/字段/操作矩阵（Phase 2）、B-04/B-05 占位符与受保护区块（Phase 4）、A-14 事件流（Phase 1）、真实 PWA 实现（Phase 5）、联网/冷缓存安装与 CI 跨平台（Phase 6） | 每条验证有结论；失败项触发备选（postMessage 桥/降级轮询/调整标记）；报告 v1.0 已交付，未验证项按阶段计划关闭 | 3–4（已完成，未验证项拆入 Phase 2–6） | 无 |
| **Phase 1 后端地基** | 预览策略抽取（等价重构）；`policy.mjs`（支持层级/白名单/页面发现）；`contract.mjs`（ID 唯一性/操作矩阵/受保护/可替换/siteImport）；`managed-css.mjs`；`files.mjs`（安全路径、读取、保存事务、journal、幂等）；`snapshots.mjs`；`locks.mjs` + jobs 租约；`watcher.mjs`/`events.mjs`；保存/冲突/锁/快照接口与单测；server 注册 | 单测覆盖路径安全/事务失败注入/冲突/锁/快照/区块 ID 唯一性；现有 101 测试通过；真实服务安全回归 | 6–9 | Phase 0 结论 |
| **Phase 2 编辑器核心前端** | 懒加载视图/导航/主题/离开保护（含 `beforeunload`/`pagehide`）；`source-model.js`/`contract.js`（解析/补丁/矩阵，先写单测）+ 模板 v2 落地；骨架画布（`canvas.html` + CSP + 清洗 + 导航守护 + 选中/高亮/视口）；属性面板（样式/字段/令牌/图片）；结构大纲（键盘替代）；排序/增删/复制/显隐（按 3.2.4 矩阵）；源码面板（textarea + frontmatter 只读）；撤销/重做；状态栏与冲突 UI；IndexedDB 草稿；L1 全流程；L1-old/L2a/L2b 降级 | AC-01～AC-04、AC-06 部分、AC-08 部分、AC-20、AC-21 可手工/自动化验证；编辑器主界面 axe 无严重问题 | 10–14 | Phase 1；模板 v2（可与 Phase 1 并行设计） |
| **Phase 3 真实构建预览（T4/T5-B）** | `preview/workspace.mjs`（同步/排除/草稿叠加）、`preview/deps.mjs`（工作区依赖准备/depsKey 复用/失败报错）、`runBuildAt` + 取消、产物发布/注册表/清理；`/page-editor-preview` 路由 + 安全回归；预览 UI（进度/日志/取消/失败重试/新标签打开）；静态无构建特例；站点目录零改动断言 | AC-03/AC-10 通过（假构建 fixture + 真实 Astro 可选 job）；源文件/`node_modules`/`package.json`/lockfile 零改动断言 | 5–7 | Phase 1（可先于 Phase 2 完成 API/E2E） |
| **Phase 4 模板功能（T8）** | `manifest/sanitize/placeholders/zip-read/library/apply`；受保护区块校验；占位符转换/内联；`scope=site/page`；templates API；内置模板 3–5 套；模板库/导入/预检/计划/应用/回滚 UI；模板沙箱预览；版权提示；测试样例集 | AC-05 通过；非法/恶意模板零写入；受保护区块零替换；占位符构建通过；模板应用可回滚 | 4–6 | Phase 1、Phase 2（需要标记区块） |
| **Phase 5 PWA/离线** | `manifest.webmanifest`（动态注入）、图标、`sw.js`、`offline.html`、`offline.js`、precache 校验；重连/会话失效/草稿恢复 UI；离线 E2E；SW 安全断言 | AC-07 通过；离线壳可用；令牌不进缓存；未进入编辑器零 manifest/资源请求 | 3–5 | Phase 2 |
| **Phase 6 质量与交付** | Playwright E2E 全量（Chromium/Firefox 核心、Windows/Ubuntu）；`npm run verify`；CI 工作流（若托管）；性能脚本与基线记录；axe 基线；Windows 中文/空格/CRLF/占用场景；Node 18 单测；文档（使用/安全/限制）；兼容性回归 | AC-01–AC-21 所需证据齐备；`npm test` + E2E + 性能记录交付 | 5–7 | Phase 1–5 |
| **小计** | — | — | **36–52** | — |
| **合计（含 20–30% 缓冲）** | — | 单人约 9–14 周；2 人前后端并行约 5–8 周（需协调接口冻结） | **约 43–68 人日** | — |

> **估算假设与说明（M-10）**：① 以 1 名熟悉本仓库的全栈开发为基准，含单测，不含用户审阅等待与真实 Astro 构建在 CI 中的网络等待；② 需求单 D1–D9、T1–T10、X1–X6 已按推荐确认，范围按 v0.2 定稿口径（X1 页面级主题移出 MVP、X5 L2b 不做启发式区块、T5-B 工作区独立依赖）；③ 已计入 20–30% 缓冲（相对 36–52 人日小计）；④ **可裁减/可分期到 P1 的范围**（时间紧张时与用户协商，均不改变已确认硬约束）：服务端草稿镜像（按 T7 可 P1 落地）、CodeMirror/SortableJS 增强、内嵌预览与预览内视口切换（X2 已列 P1）、页面级主题覆盖（X1 已列 P1）、L2b 启发式区块与模板（X5 已列 P1）、模板资产写入（T8 备选）、L1-old 升级标记（T2 已列 P1）、恢复出厂模板（X6 已列 P1）、另存为模板；⑤ Phase 0 报告 v1.0 已产出（Go（有条件）；Chrome 158/Edge 159 画布、T5-B 工作区构建、隐藏规则、模板最小样例、最小 SW 模型已验证），未验证项（Firefox、联网安装、完整标记契约、真实 PWA、事件流、fs.watch 等）已拆入 Phase 2–6，若 Firefox 画布失败改 postMessage 桥或 T5-B 联网安装遇阻，Phase 2/3 各 +1–2 人日；估算为粗略量级，实现前应按团队实际校准。⑥ **预算与工期偏紧提示（R-08，复核建议）**：Phase 2 核心前端（10–14 人日，覆盖解析器、骨架画布、属性面板、大纲、排序/增删/复制/显隐、源码面板、撤销/重做、冲突 UI、IndexedDB、L1 与 L1-old/L2a/L2b 降级、axe）与 Phase 5 真实 PWA/离线（3–5 人日，覆盖 precache 完整性校验、SW 更新、IndexedDB 离线编辑、断网重连、多标签页与 E2E）相对偏紧；T10 的初始 ≤120 KB gzip 为**目标值**（需首期实测校准，300 KB gzip 为硬上限）。执行要求：从 Phase 1 起按阶段持续记录**实际工时**与**前端包体（gzip）**；若 Phase 2 超出 10–14 人日、初始包体超出 120 KB 目标或 Phase 5 超出 3–5 人日，按本条 ④ 可裁减/可分期 P1 清单与用户协商分期或追加人日，并在规划评审中校准；**不改变 T10 已确认的 120 KB 目标与 300 KB 硬上限，不静默缩小已确认范围**（A-12/A-16/A-17、真实 PWA 等未验证项仍须在对应阶段关闭）。

### 9.4 风险与缓解

| 编号 | 风险 | 概率/影响 | 缓解 | 关联阶段 |
| :--- | :--- | :--- | :--- | :--- |
| TR-01 | 标记契约需升级内置模板；旧模板站点（已创建的站点）默认不能区块编辑，用户预期落差 | 高/中 | 新建站点用 v2；旧站点自动降级并明确告知（L1-old）；可选"升级标记"工具（P1，先快照）；需求单 U2 已授权可不兼容旧站点，但默认仍兼容 | Phase 0/2 |
| TR-02 | 自研编辑器交互质量（拖拽、撤销、属性覆盖、可访问性）不足 | 中/中 | 交互原型先行评审；键盘替代路径（结构大纲 + 按钮）为一等公民；命令栈/解析器纯逻辑单测；axe 基线；Phase 2 分批交付 | Phase 2/6 |
| TR-03 | 画布同源无脚本 iframe 在 Firefox/不同浏览器存在差异；画布导航/注入风险 | 中/高 | **Phase 0 报告 v1.0 已验证 Chrome 158/Edge 159 主方案（含注入防护、同框锚点导航缺口与 CSP 双通道要求）**；Firefox 未安装未测 → 实现阶段合并前用 Playwright Firefox/本机 Firefox 复跑 canvas fixture 与核心 E2E；备选 postMessage 桥（`origin=null`，需 MessageChannel/来源校验）；清洗去 `href`/`meta`/`base`、拦截点击 + iframe load 守护 + 壳页 CSP（meta+HTTP 头）；禁止去 sandbox | Phase 0（Chrome/Edge 已验）/ Phase 2/6（Firefox） |
| TR-04 | 隔离工作区构建与真实项目差异（绝对路径配置、`.git` 依赖、插件写源目录、环境文件缺失） | 中/高 | **Phase 0 报告 v1.0 已验证内置 Astro 模板工作区构建成功且产物与就地构建逐字节一致、站点零写入**；未验证：其他框架（VitePress/Hugo/Hexo/静态）、依赖 `.git`/硬编码绝对路径的站点、联网安装、异常场景 → 明确限制并在 UI 报错；不提供就地写入回退；失败日志与重试；不修改正式源文件；Phase 6 扩展真实构建 job | Phase 0（内置模板已验）/ Phase 3/6 |
| TR-05 | 首次预览构建耗时长（T5-B 工作区安装依赖）且占用任务锁，阻塞 SiteForge 部署 | 中/中 | 明确提示首次可能较慢；分阶段进度/耗时/可取消；工作区依赖跨预览复用；构建期间不阻塞编辑；仅同一站点互斥、不同站点可并行 | Phase 3 |
| TR-06 | T5-B 工作区独立依赖占用额外磁盘/时间，离线或安装失败时预览不可用；误用站点 `node_modules` junction 可能回写站点依赖 | 中/中 | 仅在 `workspace/` 内安装（`cwd=workspace`），不写站点任何文件、不 junction 站点 `node_modules`；构建前依赖预检（缺依赖/悬挂 junction/链接指向站点直接报错）；失败报 `DEPS_UNAVAILABLE` 并提示重试/回 SiteForge 构建、保留工作区供重试；`depsKey` 复用；同步排除工作区缓存/锁文件；提供清理工作区入口与磁盘提示；站点目录零改动断言。**Phase 0 报告 v1.0 已验证 T5-B 独立安装+构建成功、dist 与官方一致、站点零改动，且单 junction 确会写入站点 `node_modules` 14 个缓存条目** | Phase 3/6 |
| TR-07 | 保存/模板应用/回滚中途崩溃或断电造成源文件半写/混合状态 | 低/高 | 快照 + journal + 原子写 + 补偿 + 启动恢复；混合/陌生状态不自动覆盖，提示用户；故障注入单测；E2E 模拟 | Phase 1 |
| TR-08 | Windows 文件被占用导致 rename 失败、OneDrive/网络盘监听不可靠、大小写/保留名/长路径/中文路径 | 中/高 | rename 重试 + 保留原文件 + 清晰报错；监听降级轮询 + 手动刷新；保存前哈希校验兜底；路径规范化/realpath/保留名测试；E2E Windows 场景 | Phase 1/6 |
| TR-09 | 令牌泄露/旧令牌页面被缓存：SW 缓存入口 HTML、URL 带令牌、日志泄露 | 低/高 | 入口 `/` network-first 不缓存；离线壳无令牌；事件流用请求头；日志脱敏；安全测试断言 Cache Storage/IndexedDB/日志不含令牌 | Phase 5/6 |
| TR-10 | IndexedDB 被清理/隐私模式导致草稿丢失 | 中/中 | 服务端草稿镜像（T7，建议开启，可 P1）；草稿历史副本；保存前快照；写入失败明确提示并引导保存/复制；不把草稿当唯一保存 | Phase 2 |
| TR-11 | "检查基线 → rename"之间极短窗口被外部程序并发写覆盖 | 低/中 | 租约内立即写 + rename 前再次校验哈希 + 写后监听/回读；文档明示该理论边界；快照可回滚 | Phase 1/6 |
| TR-12 | 恶意模板/压缩炸弹/路径穿越/外链注入/任意选择器/`!important` | 中/高 | 4.4 校验清单 + 沙箱预览 + 事务（失败零写入）+ 恶意样例测试集；模板 v1 受限格式 | Phase 4 |
| TR-13 | 引入第三方库后包体/许可/安全超预算 | 中/中 | MVP 不引入；后续仅本地 vendor + 懒加载 + 许可登记 + 预算复核（T10）；CI 包体检查 | Phase 2/6 |
| TR-14 | 多实例 SiteForge 共用数据目录导致锁失效/并发写 | 低/中 | 明示不支持（T6）；启动探测同端口实例已有；后续评估数据目录锁文件；冲突检测仍能拦住部分外部写入 | Phase 1/6 |
| TR-15 | 源码面板允许编辑 `.astro` 模板主体/`<script>`，用户保存了无法构建的源码，保存后站点构建失败 | 中/中 | `.astro` frontmatter 只读；保存前不强制构建（D6）；保存前快照；预览构建可即时发现错误；UI 提供"保存并预览验证"建议；一键回滚；真实构建失败不损坏已保存内容（仅说明构建失败） | Phase 1/2 |
| TR-16 | 现有 SiteForge `POST /api/site/brand` 等非事务写入与编辑器并发（设置页不感知编辑锁） | 中/低 | 文件监听 + 保存冲突检测兜底；建议 P1 把 `writeBrand` 改用原子写并接受可选基线（不改现有调用）；保存前展示磁盘版本冲突选项 | Phase 1/6 |
| TR-17 | 标记解析器边界（嵌套同标签、表达式含 `>`、混合 EOL）出错导致误改源码 | 中/高 | 解析失败即降级只读/源码模式；纯逻辑大量单测（含 fuzz/样例）；服务端 frontmatter 字节校验；未改区间字节校验；保存前回读比对 | Phase 2 |
| TR-18 | Node 18.17 与开发工具链（Playwright 等）版本要求冲突 | 低/中 | 运行时零依赖、不使用 Node 20+ API；devDependencies/CI 用 Node 20/22；`engines` 保持 `>=18.17.0`；**CI 至少增加 Node 18 运行 `npm test`** | Phase 1/6 |
| TR-19 | 预览路由被误配置导致安全回归（沙箱/路径拦截失效） | 低/高 | 复用同一策略模块与测试；新路由只读无令牌；安全回归列为合并门槛；代码评审 | Phase 3/6 |
| TR-20 | 博客站点使用非 `/` 的 `base`（GitHub Pages 项目页）时预览样式缺失（沿用现有预览限制） | 中/低 | L1 默认 `BASE_PATH='/'`；检测到非根 base 时提示"预览可能缺少样式"；后续统一根路径改写策略（不属本期验收） | Phase 3 |
| TR-21 | 页面级区块样式串页或区块 ID 重复（B-01） | 中/高 | 模板 v2 全站唯一 ID；服务端唯一性校验（409 `BLOCK_ID_DUPLICATE`）；`sf:blocks` 只按唯一 ID 写规则；共享布局提示；跨页隔离真实构建/E2E 测试 | Phase 1/2/6 |
| TR-22 | 模板替换受保护/正文区块或占位符生成未定义变量（B-04/B-05） | 中/高 | `data-sf-replaceable` + 受保护集合 + `<Content`/`<slot` 扫描；片段受保护类型拒绝；plan/apply 两次校验；占位符按 `siteImport` 转换/内联并断言无残留；真实构建与恶意模板测试 | Phase 0/4/6 |
| TR-23 | 隐藏规则被模板/站点 CSS 覆盖导致真实构建中"隐藏无效"（B-03） | 中/中 | `sf:base` 锁定 `[data-sf-block][hidden]{display:none!important}` + 模板 v2 `global.css` 同规则 + 服务端补齐；模板 CSS 拒绝 `!important`/`[hidden]` 选择器；画布同注入；**Phase 0 报告 v1.0 已验证真实构建 CSS 含规则且 Chrome 内置站点 `.section-head`/`.post-list` 隐藏/恢复生效**；`tag-cloud`/`site-nav`/Firefox/真实预览路由断言在实现阶段补齐 | Phase 0（部分已验）/ Phase 2/6 |
| TR-24 | **隐藏标签页定时器节流导致心跳超 TTL 丢锁（R-06）**：Chrome/Edge 后台标签页约 5 分钟后定时器降至约 1 次/分钟，10 s 心跳/30 s TTL 可能过期，切回后被擅自转只读 | 中/中 | 隐藏时不降频（保持 10 s 心跳，不再采用 20 s 降频）；`visibilitychange→visible`/`pageshow`/`focus`/重连时立即补发心跳并 `GET state` 对账；服务端权威判定：锁过期且无持有者时同 `clientId`/`tabId` 静默重取可写，已被接管则只读 + 提示 + 接管入口，**不自动抢占他人锁**；锁丢失期间草稿保留、不自动保存；双标签页/长隐藏 E2E 用例（6.7、8.6） | Phase 2/6 |
| TR-25 | **工期/包体预算偏紧（R-08）**：Phase 2（10–14 人日）覆盖面大、Phase 5 真实 PWA/离线（3–5 人日）偏紧；初始 JS+CSS ≤120 KB gzip 为目标值、首期需实测校准 | 中/中 | 从 Phase 1 起按阶段记录实际工时与 gzip 包体；优先保障已确认 P0 与 T10 的 300 KB 硬上限；超期或超 120 KB 目标时按 9.3 ④ P1 可裁减清单与用户协商分期/追加人日并校准估算，不静默缩小已确认范围、不改 T10 已确认目标/上限；Phase 2 开工即实测包体基线 | Phase 1–6 |

### 9.5 已确认技术决策 T1–T10 与 X1–X6（定稿口径，按推荐）

> 用户已于 2026-12-16 确认「按推荐」：采纳推荐技术路线与全部推荐默认值（D1–D9、T1–T10、X1–X6）。以下为回填后的定稿口径（状态：**已确认**），后续文档不得删改，只能细化。其中 T5 按审查建议采纳 **T5-B**。

| 编号 | 决策点 | 定稿口径（已确认） |
| :--- | :--- | :--- |
| **T1** | 前端工程形态与依赖 | 原生 ESM、无打包、零第三方运行时库；服务端保持零运行时依赖；SiteForge 启动仍无需 `npm install`；MVP 源码面板用原生 `textarea` + 行号；仅 E2E/axe 作为 devDependencies（Playwright/axe-core）；后续 CodeMirror 6/SortableJS 作为可选、本地 vendor、懒加载增强（需重裁 T10 预算）。 |
| **T2** | 模板 v2 标记契约与旧模板站点 | 新建站点使用模板 v2（`data-sf-*` 标记、区块 ID 全站唯一、`data-sf-replaceable`/`data-sf-required`、`sf-custom.css` 引入与 `sf:base` 隐藏规则）；旧模板站点（L1-old）自动降级为源码 + CSS + 预览 + 保存（不区块、不模板），界面明示；可选"升级标记"列 P1（升级前先快照）。 |
| **T3** | L3 MVP 范围 | 仅识别 + 只读说明（不读写任何站点文件）；P1 再评估主题 CSS/源码编辑。 |
| **T4** | 预览构建隔离方式 | 隔离工作区副本构建；正式源文件与站点依赖全程不写；产物经 `/page-editor-preview/...` 提供并与现有 `/preview` 同 `sandbox`；不做就地写入回退；Phase 0 验证工作区构建（原 A-03 junction 方案已随 T5-B 不采用）。 |
| **T5** | 预览依赖安装位置 | **T5-B**：只在预览隔离工作区准备/安装依赖（工作区自有 `node_modules`，可跨预览复用，首次更慢；站点正式构建仍需再装一次）；缺失或准备失败时预览直接报错并提示；**不写站点 `node_modules`、`package.json`、lockfile，不 junction 复用站点 `node_modules`**。 |
| **T6** | 站点锁模型 | 内存编辑锁（TTL 30 秒、心跳 10 秒、可接管、只读会话）+ 站点租约（与任务锁共享互斥）；保存/模板应用/回滚/预览构建要求有效写锁；**不支持多实例跨进程锁并在界面/文档明示**。 |
| **T7** | 草稿存储与离线范围 | IndexedDB 为主 + 服务端草稿镜像（数据目录、按站点/页面、不参与构建、不含令牌；建议默认开启，可按 P1 落地，需求保留）；离线仅编辑最近打开的页面草稿 + 最近页面清单；不做全站镜像、不缓存构建产物。 |
| **T8** | 模板包 v1 格式与资产策略 | 仅 **SiteForge v1 受限本地模板包**：中性 HTML 区块片段 + `tokens.json` + `theme.css` + `manifest.json`（`license`/`version` 必填、`author` 建议不强制）；无 JS、无 `.astro` 源码、无外链（仅 `data:` URI）、无站点资产写入（仅 `assets/thumbnail.*` 展示）；本地 zip/文件夹导入；单包 ≤10 MB；受限 CSS 选择器（`[data-sf-block-type="…"]`/`[data-sf-block="…"]`/`.sf-*`，禁止 `!important`/`[hidden]`/远程 url）；**不做 URL/在线市场/Git 抓取，任意网页主题不可直接导入**；模板自带图片/字体资产写入列 P1。 |
| **T9** | 源码面板与 frontmatter 保护 | `.astro` frontmatter 只读（UI 只读 + 服务端字节校验，保存前后字节不变）；源码面板可修改模板主体与 CSS；MVP 原生 `textarea` + 行号；CodeMirror 后置；保存后引导预览验证并提供一键回滚兜底。 |
| **T10** | 性能预算口径与预览外链策略 | 编辑器初始懒加载 JS + CSS ≤120 KB gzip（目标）、新增前端总量 ≤300 KB gzip（硬上限）；后续 CodeMirror 单独懒加载 ≤220 KB gzip（未实测）并须重裁总量；真实预览不设时长上限；CI 超预算 20% 告警并记录（默认不阻塞，用户可改为阻塞）；**真实预览允许用户站点源码自身引用的外部资源**（沿用现有 `/preview`，编辑器自身代码不新增任何第三方请求）。 |

| 编号 | 事项 | 定稿口径（已确认，X1–X6） |
| :--- | :--- | :--- |
| **X1** | 页面级样式/主题是否属于 MVP | MVP 主题令牌/主题模板仅整站生效；「仅当前页面」只做标记区块替换（不含 tokens/theme）；页面级主题覆盖移出 MVP（P1）；区块样式必须按页面作用域生效（全局唯一区块 ID + 跨页隔离测试，B-01）。 |
| **X2** | 真实预览的打开方式与视口切换 | MVP 以新标签页打开独立真实预览（`noopener`）+ 编辑态画布承担视口切换；内嵌预览与预览内视口切换列 P1。 |
| **X3** | 刷新/关闭浏览器的离开保护 | 浏览器原生 `beforeunload` 尽力提示 + 草稿实时落盘 + 重开恢复；不承诺拦截后退/刷新。 |
| **X4** | 真实预览加载用户站点外链 | 允许（沿用现有 `/preview` 行为，避免破坏用户站点）；编辑器自身代码严格零第三方请求；AC-13 只测编辑器自身。 |
| **X5** | L2b 静态 HTML 区块编辑是否进 MVP | MVP 只做源码 + CSS/token + 预览 + 保存；启发式区块编辑与模板应用列 P1。 |
| **X6** | 小项 | 产品名继续暂用「页面编辑器」；模板 manifest 必填 `license`/`version`，`author` 建议必填、暂不强制；「恢复出厂模板」列 P1；快照仅存数据目录，MVP 不做站点内可携带副本。 |

**与需求单 D1–D9 的对应（修正 M-02）**：D1 → 3.6 / T2；D2 → 第 4 节 / T8；D3 → 6.9 / T7；D4 → 3.6 / T2、T3、X5；D5 → 2.6、8.4 / T1、T5-B、T10；D6 → 5.1、5.3 / T4；**D7 → 6.3（快照与保留策略；无对应 T 项）**；D8 → 8.5（无技术改动，沿用推荐）；D9 → 6.7 / T6；X1 → 3.2.1、4.5、9.5；X2 → 5.1、5.4；X3 → 6.4、8.3；X4 → 7.4；X5 → 3.6；X6 → 4.2、6.3。若用户对 D 项的选择与本文推荐不同，第 3/4/5/6 节对应设计需同步修订并更新版本号。

**剩余待确认小项（不阻塞 v0.2 复核与实现）**：① 产品正式名称与侧栏图标（继续暂用「页面编辑器」）；② CI 托管平台（团队建议 GitHub Actions 或等价本地校验脚本 `npm run verify`）。

### 9.6 Phase 0 验证结论、未验证范围与验证计划

> **Phase 0 正式报告状态（已产出并纳入）**：[Phase 0 关键技术假设验证报告 v1.0](phase0/validation-report.md)（PE-PHASE0-001，**验证完成**，2026-12-16）已产出；结论 **Go（有条件）**。配套的可复现验证 fixtures 见 `phase0/fixtures/README.md`；原始本地验证结果（canvas/workspace/pwa/contract 四组记录）不随公开仓库发布，关键实测结论已汇总于验证报告与下文摘要。实测环境：Windows 11（`win32 10.0.22631`）、Node v22.23.4 / npm 10.9.9、Chrome 158.0.8127.88 与 Edge 159.0.4402.55（CDP 无头；Playwright MCP 补充旁证）、Astro 5.18.2（本机 npm 缓存离线安装）；**Firefox 未安装未实测**。以下结论来自该报告；报告明确列出的未验证范围（联网安装、完整标记契约、真实 PWA 实现、Firefox、其他框架、异常场景等）仍待后续阶段验证（见下表与 §9.3 阶段计划）。

**Phase 0 画布验证摘要（报告 v1.0 实验 A；Chrome 158 / Edge 159，Windows 11；Firefox 未测）**

| 用例 | 观察结果（两浏览器一致/略有差异处以 JSON 为准） | 对方案的影响 |
| :--- | :--- | :--- |
| T1 同源无脚本 iframe 父页 DOM 访问（A-01） | `sandbox="allow-same-origin"`（无 `allow-scripts`）下父页可读 `contentDocument`/`contentWindow`、读取壳页 title 与 `#sf-canvas-root`，`contentWindow.origin` 为主源 | **A-01 成立（Chrome/Edge）**；Firefox 未测；实现阶段补三浏览器 E2E |
| T2 父页写入骨架 DOM/CSS | 父页写入 4 个区块、字段值、绑定标题、图片（`/site-assets/…`、`/preview/…`）均加载成功；`metaCspStillInDom:true`；`cspViolations:[]` | 骨架写入现有壳文档可行 |
| T3 CSS/媒体查询/隐藏规则/覆盖层 | 视口宽度变化使媒体查询生效（padding 48→12px 等）；`[data-sf-block][hidden]` 规则使 `display:flex → none → flex`；覆盖层需在滚动/缩放时由父页按 `getBoundingClientRect` 重算 | 隐藏基础规则与视口切换机制可行；覆盖层须父页重算 |
| T4 选中与字段更新 | 点击命中 `hero`/`section-head`；父页更新字面字段与绑定标题后读回正确 | 父页事件委托/双向更新可行 |
| T5 原始注入防护 | 壳页 CSP 阻断远程 CSS/图片/子框架/object、内联脚本；DOM 创建脚本、事件属性未执行；`payload.js` 未被请求 | 清洗 + 壳页 CSP 纵深防御有效；`innerHTML` 插入脚本本就不执行，测试须覆盖 DOM 创建与事件属性 |
| T5b 仅 sandbox 无 CSP | 无 CSP 时远程脚本仍不加载/不执行（缺 `allow-scripts`），但**远程图片会加载** | **壳页 CSP 是网络隔离必需**，不可省略 |
| T6 meta refresh 与锚点导航 | 同框 `<a href="/evil-target.html">` 点击**发生导航**（iframe 变为 EVIL TARGET，即使有壳页 CSP）；`target="_top"` 顶层导航被 sandbox 阻止；静态/动态 meta refresh 在 Chrome 158/Edge 159 **未触发导航** | **清洗必须移除 `href`（或点击 `preventDefault`）**；剔除 `<meta>`/`<base>` 作纵深防御；iframe load 守护检测并重建；见 2.5/7.4/7.5 |
| T7 `document.write` 重写文档 | `document.open/write` 后 meta CSP 节点从 DOM 消失，但 sandbox 标志与 meta/header CSP 仍阻断远程图片与脚本 | **不采用 `document.write/open`**；写入现有壳文档；见 2.5 |
| T8 postMessage 桥兜底 | `sandbox="allow-scripts"`（opaque origin）下 5 种变体：桥可完成握手/渲染/选中/点击转发；父页读 DOM 为 `null`、`event.origin === "null"`；有 CSP 时无远程命中，无 CSP 时远程图片加载 | **仅作兜底**；须用 `event.source === iframe.contentWindow` + `MessageChannel` 私有端口 + 严格消息 schema 校验；壳页脚本成为信任边界且 CSP 不可省 |
| T9 `srcdoc` 备选 | `srcdoc` + `sandbox="allow-same-origin"` 在父页 `frame-src 'self'` 下可读；内联脚本未执行；无远程命中 | 备选可行，不作为默认 |

**Phase 0 其他验证摘要（报告 v1.0 实验 B / C1 / C2；原始结果文件不随公开仓库发布，以下为报告中的实测摘要）**

| 实验记录 | 观察结果 | 对方案的影响 |
| :--- | :--- | :--- |
| 实验 B 实测摘要（隔离工作区与 T5-B；真实内置 `astro-journal` 模板 21 文件 + Astro 5.18.2；**耗时为本地实测值**） | **T5-B 独立安装**：在 `workspace/` 内 `npm install --offline --no-audit --no-fund --ignore-scripts`（热缓存 **5,387 ms ≈ 5.4 s**、277 包、约 138.6 MB）+ `npm run build` 成功（**3,928 ms ≈ 3.9 s**、`dist` 11 文件）；产物与就地构建（**3,809 ms**）**逐文件 sha256 全同**；草稿叠加生效（首页含草稿标题、`/sf-draft.txt` 200、缺失 404）；预览路由同 `/preview` sandbox CSP；**站点源文件/lockfile diff=0、站点 `node_modules` diff=0、站点无 `dist`**。**单 junction 对照**：构建成功（**3,898 ms**）但向站点 `node_modules` 写入 **14 个缓存条目**（`.astro/data-store.json`、`.vite/deps/*` 等）→ **不采用**。**浅 junction 农场**（246 个顶层目录 junction + 1 文件复制 `.package-lock.json`；挂载 **126 ms**，构建 **3,999 ms ≈ 4.0 s**）站点零写入、产物一致，但**按 T5-B 定稿不采用，仅记为未来可选优化**。**缺依赖/悬挂 junction**：构建 exit 1（无依赖 **497 ms ≈ 0.5 s**；悬挂 junction 可创建成功、构建 **471 ms**，错误 `'astro' 不是内部或外部命令…`）→ **必须做依赖预检** | **A-04 成立**；单 junction 不可承诺"不写站点 `node_modules`"；必须增加依赖预检、同步排除工作区缓存/锁文件；浅农场不作当前方案 |
| 实验 C2 实测摘要（模板标记最小样例；真实 Astro 5.18.2 构建 + Chrome 158） | v1、v2-marked、v2-hidden 三种构建均成功；**标记属性保留在 `dist/index.html`**（hero/tag-cloud/section-head/post-list/title 各 1 处）；剥离 `data-sf-*` 后 v2 首页 HTML 与 v1 **逐字节一致**（均 2,972 B；v2 原始 3,217 B）；表达式内动态区块仍渲染（标签链接 2/2、文章行 1/1）；`sf-custom.css` 打包进构建 CSS（`about.3cvEIaCm.css`）含 `[data-sf-block][hidden]{display:none!important}`；Chrome 158 加载构建产物：`.section-head` `flex→none→flex`、`.post-list` `grid→none→grid` | **A-06 最小样例成立**；**A-15 隐藏规则在真实构建生效**；仅首页 5 处标记，其余页面/`data-sf-field`/`data-sf-image`/`data-sf-slot`/`data-sf-required`/操作矩阵/模板应用与回滚未验证（A-12 待 Phase 2 逐页验证） |
| 实验 C1 实测摘要（Service Worker 最小模型；Chrome 158 / Edge 159） | SW 受控；缓存仅 5 个静态资源（`/css/app.css`、`/js/app.js`、`/page-editor/editor.js`、`/page-editor/offline.html`、`/page-editor/offline.js`）；`/`、`/index.html`、`/api/*`、`/preview/*` 均不在缓存；缓存中无令牌；在线重载令牌轮换后缓存仍干净；服务不可达 reload 返回无令牌离线壳（标题「离线 · SiteForge 页面编辑器」，无 token meta，显示"离线（仅本地草稿）；保存、真实预览与模板导入在离线时不可用"） | **A-10 最小模型成立（Chrome/Edge）**：入口注入页不缓存、令牌不进缓存、离线壳可服务；真实 `public/sw.js` 的 precache 完整性校验、SW 更新、IndexedDB 离线编辑、断网重连、多标签页未验证（Phase 5）；真实断网行为待 E2E（本次离线用关闭本地服务模拟） |

> **Phase 0 数字口径**：本文引用的 Phase 0 耗时统一采用实验 B 的本地实测记录（毫秒值；原始记录不随公开仓库发布，摘要见验证报告），正文约数按四舍五入到 0.1 s 标注；例如 T5-B 安装 5,387 ms≈5.4 s、构建 3,928 ms≈3.9 s，浅农场构建 3,999 ms≈4.0 s、挂载 126 ms，单 junction 构建 3,898 ms，就地构建 3,809 ms，缺依赖 497 ms，悬挂 junction 471 ms。

**假设验证状态与验证计划（Phase 0 报告 v1.0 回填）**

| 编号 | 假设 | 状态 / 证据 | 不成立时的影响 | 验证方式 / 阶段 |
| :--- | :--- | :--- | :--- | :--- |
| A-01 | `<iframe sandbox="allow-same-origin">`（不含 `allow-scripts`）加载同源 `canvas.html` 时，父页面可访问 `contentDocument` 并注入骨架 HTML/CSS，iframe 内脚本不执行 | **已验证（Chrome 158/Edge 159；报告 v1.0）**：可读写 DOM、注入骨架/CSS/图片、事件委托与字段读回；脚本/内联事件 0 执行。**Firefox 未测** | 画布方案改为 postMessage 桥（Phase 2 +1–2 人日；T8 验证桥可行但 `origin=null`，需 MessageChannel/来源校验） | 实现阶段合并前用 Playwright Firefox 或本机 Firefox 复跑 canvas fixture + 核心 E2E |
| A-02 | 壳页 CSP 与父页 CSP 叠加后，画布只能加载本机 `/preview`、`/site-assets`、`data:`、`blob:` 资源；远程图片/字体/连接/表单/子框架被阻断 | **已验证（Chrome 158/Edge 159；报告 v1.0）**：远端 0 命中；无 CSP 时远程图片会加载（T5b）→ CSP 不可省；壳页 CSP 须 **meta + HTTP 头**双通道；T6 同框锚点可导航 → 去 `href`/点击拦截 + load 守护；T7 禁止 `document.write`。**Firefox 未测** | 调整 CSP 或改用内联 style/图片代理 | 实现阶段 E2E 网络断言（Chrome/Edge/Firefox 核心） |
| A-03 | （原）Windows `fs.symlink(..., 'junction')` 复用站点 `node_modules` | **不采用（报告 v1.0 实测）**：单个 `workspace/node_modules → site/node_modules` junction 会让 Astro/Vite 把 14 个缓存条目写进站点真实 `node_modules`（`.astro/data-store.json`、`.vite/deps/*`）；浅 junction 农场实测零写入但按 T5-B 定稿仅记为未来可选优化；改为工作区独立安装（见 A-04） | — | 若未来启用浅农场：跳过 `.astro/.vite/.cache`、校验目标存在、依赖升级重建链接、保持站点零写入断言 |
| A-04 | 隔离工作区（排除 `.git`/outDir/敏感/依赖）中，T5-B 在工作区独立安装依赖并执行模板站点 `npm run build` 可成功、产物完整，且站点目录零改动 | **已验证（报告 v1.0 实验 B；耗时以 evidence JSON 为准）**：真实内置 Astro 模板 + Astro 5.18.2；T5-B 独立离线安装 **5,387 ms ≈ 5.4 s**（热缓存）/约 138.6 MB + 构建 **3,928 ms ≈ 3.9 s**；`dist` 11 文件与就地构建（3,809 ms）逐字节一致；站点源文件/lockfile/`node_modules` 零写入、站点无 `dist`；缺依赖（497 ms）/悬挂 junction（471 ms）构建失败 → 需依赖预检。限制：联网安装、Node 18、其他框架、超大站点/异常场景未测 | 对受影响项目回退为限制说明/仅静态特例；或要求用户先正式构建 | 实现阶段站点目录哈希断言/E2E；Phase 6 真实构建/联网 job |
| A-05 | Windows `fs.watch(..., {recursive:true})` 在普通盘可用；OneDrive 上降到轮询后仍满足 1.5 s 提示（轮询间隔 1.5–2 s 时以手动刷新兜底） | 待验证（Phase 0 报告未覆盖 `fs.watch`/OneDrive/网络盘；其限制清单列为未测） | 全部改轮询或放宽监听预算 | Phase 1 实现验证 + Phase 6 Windows/OneDrive 场景 E2E |
| A-06 | Astro 保留模板中的 `data-sf-*` 属性且不影响渲染/CSS；模板 v2 构建产物与 v1 在 DOM 结构/样式上等价 | **最小样例已验证（报告 v1.0 实验 C2）**：首页 5 处标记保留、剥离 `data-sf-*` 后与 v1 `index.html` 逐字节一致、表达式内动态区块正常渲染；**全部页面/全量标记的渲染等价未验证**（Phase 2 模板 v2 实现时逐页验证） | 调整标记位置（不包容器）或接受经评审的微调 | Phase 2 模板 v2 快照测试 + 真实构建对比（每页） |
| A-07 | `node --test` 不发现 `tests/e2e/*.spec.mjs`；Playwright 作为 devDependency 不被 `npm test` 需要 | 待验证（低风险） | 调整命名/路径或测试脚本 | Phase 1/6 |
| A-08 | 第三方包体数据（bundlephobia 2026-12-16）与实际 gzip 量级一致；CodeMirror 6 全量（基础+HTML/CSS）合并后约 200–260 KB gzip | 待实测 | 若需引入，实际测量后再定 T10 预算 | 引入前 spike 实测 |
| A-09 | Node 18.17 支持方案使用的全部运行时能力（`fs.realpath.native`、`AbortSignal`、`fs.watch` 递归 Windows 等；`fs.cp` 在 18.17 可用但建议手写复制） | 待验证（Phase 0 环境为 Node 22.23.4；报告明确 Node 18 未测） | 调整实现，保持 `engines` 兼容 | CI 增加 Node 18 运行 `npm test`；实现阶段验证 |
| A-10 | `127.0.0.1` 上 Service Worker/IndexedDB/BroadcastChannel 在 Chrome/Edge 可用；Firefox 支持 SW 与离线壳（安装提示有限） | **最小模型已验证（Chrome 158/Edge 159；报告 v1.0 实验 C1）**：SW 受控、缓存仅 5 个静态资源、入口/API/预览不进缓存、令牌不进缓存且在线重载轮换、服务不可达返回无令牌离线壳。**真实实现（precache 完整性校验、SW 更新、IndexedDB 离线编辑、断网重连、多标签页）与 Firefox 未验证** | PWA 仅保证 Chromium 系；离线壳仍可用 | Phase 5 真实实现 + E2E（真实断网/重连/离线编辑）；实现阶段补 Firefox 核心 |
| A-11 | 真实 Astro 模板在 CI（Windows/Ubuntu、Node 20/22）可安装依赖并构建；预览工作区构建结果与站点正式构建一致 | **本地已验证（报告 v1.0 实验 B/C2）**：Windows 11 + Astro 5.18.2 离线缓存安装；T5-B 工作区产物与就地构建逐文件一致；v1/v2/v2-hidden 构建成功。**CI 跨平台、联网安装、新 Astro 5.x/6/7、Node 18 未验证** | 真实构建用例降级为手工/可选 job；不影响核心验收（假构建 fixture 覆盖逻辑） | Phase 6 CI 真实构建 job；联网/多平台验证 |
| A-12 | 模板 v2 的标记契约能覆盖内置模板全部目标页面（首页、文章详情、关于、404、列表、标签）；操作矩阵与字段清单可行；动态区块只做样式/显隐不破坏原逻辑 | **最小样例已验证（首页 5 处标记；报告 v1.0 实验 C2）**；**其余页面（文章详情/关于/404/列表/标签）、`data-sf-field`/`data-sf-image`/`data-sf-slot`/`data-sf-required`、表达式区块操作矩阵、模板应用与回滚未验证**，待 Phase 2 模板 v2 实现逐页验证 | 缩减/调整可编辑区块与字段清单并在 UI 明示；矩阵按实际标记调整（规则不变） | Phase 2 模板 v2 全页面标记/字段/操作矩阵测试 + 真实构建 |
| A-13 | 保存前/写入瞬间的外部并发修改窗口限制可被用户接受（有快照/监听/冲突兜底） | 接受（文档说明） | 无更优方案（可加短期文件锁但外部程序不遵守），需文档说明 | 评审确认 |
| A-14 | 事件流用 `fetch` + 请求头在现有 CSP（`connect-src 'self'`）下可用；服务端普通 HTTP 响应可分块流式写出 | 待验证（Phase 0 报告未覆盖事件流） | 退化为状态轮询（1.5–2 s） | Phase 1 实现验证 |
| A-15 | 隐藏强制规则 `[data-sf-block][hidden]{display:none!important}` 在真实 Astro 构建与真实预览中使 `.section-head`/`.post-list`/`.tag-cloud`/`.site-nav` 隐藏（B-03） | **已验证（部分；报告 v1.0 实验 A T3 + C2）**：构建 CSS 含隐藏规则；Chrome 158 加载构建产物 `.section-head` `flex→none→flex`、`.post-list` `grid→none→grid`；画布 iframe 内同规则生效。**`tag-cloud`/`site-nav`、Firefox 与真实预览路由下隐藏断言待实现阶段 E2E 补测** | 调整规则位置/选择器并补模板 v2 样式 | Phase 2/6 真实构建 + E2E（`tag-cloud`/`site-nav`/真实预览） |
| A-16 | 模板占位符在未导入 `site` 的页面内联为字面值后，目标页面（404/列表/标签/关于）真实构建成功且无未定义表达式（B-04） | 待验证（Phase 0 报告明确：模板包应用/占位符未在 Phase 0 验证） | 改为仅允许应用到已导入 `site` 的页面或跳过该片段并提示 | Phase 4 实现：单测 + 真实构建/E2E（AC-05） |
| A-17 | 受保护区块规则（`data-sf-required`/保留类型/`<Content`/`<slot`/`data-sf-replaceable`）可拦截恶意模板替换并保持应用后构建成功（B-05） | 待验证（规则已定稿，3.2.3/4.5；Phase 0 报告明确：模板包应用/回滚未在 Phase 0 验证） | 收紧可替换集合/拒绝更多片段并在 UI 说明 | Phase 4 实现：恶意模板样例 + 真实构建/E2E（AC-05） |

### 9.7 参考链接（调研日期 2026-12-16；版本/许可来自 npm registry；包体来自 bundlephobia，仅作量级参考）

**第三方库/工具**

- GrapesJS 0.23.9（BSD-3-Clause；JS 约 286.5 KB gzip）：[npm](https://www.npmjs.com/package/grapesjs)、[文档](https://grapesjs.com/docs/)、[bundlephobia](https://bundlephobia.com/package/grapesjs@0.23.9)
- grapesjs-preset-webpage 1.0.3（BSD-3-Clause）：[npm](https://www.npmjs.com/package/grapesjs-preset-webpage)
- Puck：`@puckeditor/core@0.24.3`（MIT；主包约 183 KB gzip；需 React 18/19、Node ≥20）；旧包 `@measured/puck@0.20.2` 已 deprecated：[npm](https://www.npmjs.com/package/@puckeditor/core)、[文档](https://puckeditor.com/docs)、[旧包](https://www.npmjs.com/package/@measured/puck)、[bundlephobia](https://bundlephobia.com/package/@puckeditor/core@0.24.3)
- Craft.js `@craftjs/core@0.2.12`（MIT）：[npm](https://www.npmjs.com/package/@craftjs/core)、[文档](https://craft.js.org/)
- CodeMirror 6：`codemirror@6.0.2`（MIT；约 118.8 KB gzip）、`@codemirror/lang-html@6.4.12`（MIT；约 161.6 KB gzip）、`@codemirror/lang-css@6.3.1`（MIT；约 94.1 KB gzip，共享模块合并量级未实测）：[npm](https://www.npmjs.com/package/codemirror)、[文档](https://codemirror.net/docs/)、[lang-html](https://www.npmjs.com/package/@codemirror/lang-html)、[lang-css](https://www.npmjs.com/package/@codemirror/lang-css)
- SortableJS 1.15.7（MIT；约 18.3 KB gzip）：[npm](https://www.npmjs.com/package/sortablejs)
- Astro 编译器 `@astrojs/compiler@4.0.0`（MIT；Go+WASM，解压约 5.3 MB）：[npm](https://www.npmjs.com/package/@astrojs/compiler)
- 浏览器平台：[MDN iframe sandbox](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/iframe#sandbox)、[MDN Content-Security-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP)、[MDN Service Worker API](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API)、[MDN IndexedDB API](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)
- Node.js：[fs.watch](https://nodejs.org/api/fs.html#fswatchfilename-options-listener)、[fs.symlink（含 Windows junction）](https://nodejs.org/api/fs.html#fssymlinktarget-path-type-callback)

**仓库内依据（只读）与项目文档**

- [需求确认单 v0.2](requirements.md)（PE-REQ-001，待复核）
- [Phase 0 验证报告 v1.0](phase0/validation-report.md)（PE-PHASE0-001，验证完成，结论 Go（有条件））；`docs/page-editor/phase0/fixtures/`（`README.md` 说明复现方式）；原始本地验证证据不随公开仓库发布
- [server.mjs](../../server.mjs)、[src/jobs.mjs](../../src/jobs.mjs)、[src/build.mjs](../../src/build.mjs)、[src/store.mjs](../../src/store.mjs)、[src/projects.mjs](../../src/projects.mjs)、[src/templates.mjs](../../src/templates.mjs)、[src/util.mjs](../../src/util.mjs)、[src/frontmatter.mjs](../../src/frontmatter.mjs)、[src/paths.mjs](../../src/paths.mjs)
- [public/index.html](../../public/index.html)、[public/js/app.js](../../public/js/app.js)、[public/js/core.js](../../public/js/core.js)、[public/js/api.js](../../public/js/api.js)、[public/js/ui.js](../../public/js/ui.js)、[public/css/app.css](../../public/css/app.css)
- [README.md](../../README.md)、[docs/安全与数据.md](../安全与数据.md)、[tests/server.test.mjs](../../tests/server.test.mjs)、[package.json](../../package.json)

---

## 10. 设计问题处置对照（v0.2）

> 本节汇总 v0.2 对 v0.1 审查意见的处置与落点；原型侧的修改在原型 v0.2 中同步，需求侧的修改在需求确认单 v0.2 中同步。

### 10.1 阻断项（6 项全部关闭）

| 编号 | 处置结论 | 本文落点 | 验证方式 |
| :--- | :--- | :--- | :--- |
| **B-01** 页面级样式/主题作用域 | 按 X1：主题令牌/主题模板仅整站；页面级主题覆盖移出 MVP；区块 ID 全站唯一（`home-hero`/`notfound-hero` 等），`sf:blocks` 只按唯一 ID 写规则；共享布局提示全站影响；重复 ID 服务端拒绝 | 3.2.1、3.2.6、3.3、4.5、7.3、9.5（X1） | 单测（ID 唯一/跨页隔离）+ 真实构建/E2E（AC-21） |
| **B-02** 模板包口径不一致 | 统一为 T8「SiteForge v1 受限本地模板包」；明示外部模板 ≠ 任意网页主题/现有主题直接导入；兼容示例包端到端样例与选择器规则；应用语义统一为仅替换 `data-sf-replaceable` 区块；扩展路径列 P1 | 4.1、4.2、4.4、4.5、4.6、4.8、9.5（T8） | 预检/应用单测 + 合规/违规示例包 E2E（AC-05） |
| **B-03** hidden 显隐规则 | `hidden` 属性 + `sf-custom.css` 锁定 `sf:base` 段 `[data-sf-block][hidden]{display:none!important}`（服务端补齐）+ 模板 v2 `global.css` 同规则；模板 CSS 禁 `!important`/`[hidden]` 选择器；画布同注入；真实构建测试 | 3.2.2、3.2.6、4.2、4.4、7.4、7.5、9.6（A-15） | 真实构建/E2E 隐藏 `section-head`/`post-list`/`tag-cloud`/`site-nav`（AC-21） |
| **B-04** 占位符在未 import site 页面 | 仅当目标 `.astro` 从 `brandFile` 导入 `site` 才转 `{site.<key>}`（整元素时加 `data-sf-bind`）；否则按当前 `site.json` 白名单值 HTML 转义内联 + warning；不补 import/不改 frontmatter；静态 HTML 一律内联；apply 后断言无残留 `{{site.` | 4.5、4.6、7.5、9.6（A-16） | 单测（404/列表/标签/关于/首页）+ 真实构建/E2E（AC-05） |
| **B-05** replace-block 保护正文/受保护区块 | 仅显式 `data-sf-replaceable` 且非 `data-sf-required`、非受保护类型、非表达式内、不含 `<Content`/`<slot` 的区块可替换；片段出现受保护类型直接拒绝；plan 跳过并 warning；无有效变更 422 零写入；apply 二次校验 | 3.2.3、4.2、4.4、4.5、7.5、9.6（A-17） | 恶意模板单测/E2E 零写入，应用后 `prose`/`<Content />` 仍在（AC-05） |
| **B-06** T5-A 与写入边界冲突 | 采纳 T5-B：依赖只在隔离工作区安装/准备，缺失/失败报错提示；不写站点 `node_modules`/`package.json`/lockfile；不 junction 复用站点 `node_modules`；数据安全验证清单 | 5.2.1、5.2.2、7.5、9.5（T5/T4）、9.6（A-04） | 单测/E2E 预览前后站点目录哈希零变化、缺依赖报错（AC-10） |

### 10.2 重要项（8 项全部处理）

| 编号 | 处置结论 | 本文落点 |
| :--- | :--- | :--- |
| **I-01** 画布机制与原型差异 | 明确原型以 postMessage 桥演示交互、不代表最终实现；最终主方案为同源无脚本 iframe（A-01），桥为兜底；**Phase 0 报告 v1.0 已纳入**（Chrome 158/Edge 159 验证通过；Firefox 未测；postMessage 桥 `origin=null` 仅兜底）；画布清洗/导航硬化 + 壳页 CSP meta+HTTP 双通道 | 2.5、2.6、7.4、9.6 |
| **I-02** L1-old 降级与 L3 收窄 | 按 T2/T3 定稿：L1 仅模板 v2；L1-old 降级源码 + CSS + 预览 + 保存（不区块/不模板且界面明示）；L3 仅识别 + 只读；L2a/L2b 按 D4/X5；删除 L2b 启发式区块 | 3.6、9.2、9.5 |
| **I-03** 表达式内动态区块操作边界 | 定义表达式内区块、静态可移动区块、可调序组；给出内置模板 v2 逐区块操作矩阵（`tag-cloud`/`post-list` 仅样式 + 显隐；受保护块禁调序/复制/删除/替换；嵌套块仅样式/显隐）；不可操作时 UI 禁用并说明 | 3.2.4、3.3、7.5 |
| **I-04** FR-52 视口切换 | 按 X2：MVP 新标签页打开独立预览（`noopener`）+ 编辑态画布承担视口切换；内嵌预览与预览内视口切换列 P1 | 5.1、5.4、8.3 |
| **I-05** 刷新/关闭离开保护 | 按 X3：应用内 `setLeaveGuard` + 刷新/关闭 `beforeunload` 尽力提示 + `visibilitychange`/`pagehide` 立即落草稿 + 重开恢复；不承诺拦截后退/刷新；E2E 覆盖强制刷新草稿恢复 | 6.4、8.3、8.6 |
| **I-06** 第三方网络请求口径 | 按 T10/X4 定稿：编辑器自身代码零第三方请求（网络断言）；真实预览允许用户站点自身外链；AC-13 只测编辑器自身 | 7.4、7.5、8.6 |
| **I-07** 可编辑字段范围 | L1 文案编辑 = 站点视觉信息（`site.json` 白名单）+ 显式标记字面文本（`data-sf-field`）；首批字段标注清单；循环/文章数据/表达式不在文案编辑范围；原型中标注为交互示意 | 3.2.5、3.2、3.3 |
| **I-08** L2b 样式落盘与作用域 | 按 X5：L2b 移出启发式区块编辑与模板应用（MVP 仅源码 + CSS/token + 预览 + 保存）；P1 前需先补样式落盘/页面作用域设计 | 3.6、3.7、9.2 |

### 10.3 次要项（与本文/实现相关者）

| 编号 | 处置结论 | 本文落点 |
| :--- | :--- | :--- |
| **M-01** 文档时序/元信息 | 元信息更新为 v0.2 定稿回填；统一交付关系与文档状态说明 | 文首元信息、§0 |
| **M-02** D7 映射错误 | 修正为 D7 → 6.3（无 T 项） | 9.5 |
| **M-03** 数据目录路径 | 统一 `~/.siteforge/page-editor/sites/<siteId>/snapshots/`（含 drafts/preview/cache 等），与需求 FR-92 一致 | 6.1、3.2、4.1 |
| **M-04** "`url`/hero 之外字段不开放"笔误 | 改写为"`url` 等部署相关字段不开放；Hero 等文案通过 `data-sf-bind`/`data-sf-field` 编辑" | 3.3、3.2.5、1.4 |
| **M-05～M-08、M-13** 原型侧事项 | 属于原型 README/界面/演示范围，已在原型 v0.2 中处理；技术侧已在 3.2.1（页面级主题移出）、4.2（T8 示例）、3.6（L1-old/L3 说明）、6.9（真实 PWA 边界）给出实现口径 | 3.2.1、3.6、4.2、6.9 |
| **M-09** manifest 静态请求 | 不修改 `public/index.html`；进入编辑器后由 `pwa.js` 动态注入 `<link rel="manifest">`；未进入编辑器零 manifest/编辑器资源请求，性能口径同步 | 1.3、1.5、6.9、8.3、8.7、8.9 |
| **M-10** 工作量缓冲/CI/Node 18 | 阶段小计 36–52 人日，含 20–30% 缓冲约 43–68 人日；列出可裁减 P1 项；CI 矩阵至少增加 Node 18 运行 `npm test` | 9.3、8.4、8.6 |
| **M-11** `/api/*` 与预览输出路由鉴权口径 | 所有新增 `/api/*` 接口令牌 + Host/Origin + JSON；`/page-editor-preview/*` 沿用 `/preview` 无令牌只读 + CSP sandbox + Host 校验；静态壳/manifest/SW 按静态资源处理 | 7.1、7.2、7.4、5.4、1.5 |
| **M-12** MIT 许可与文档 | 新增代码与文档沿用仓库 MIT 许可；实现阶段更新 docs 索引；引入第三方库时登记版本/来源/许可与 `THIRD-PARTY-NOTICES` | 1.5、8.1、8.4、9.7 |

### 10.4 X1–X6 与仍未决项

- **X1–X6**：全部按审查建议定稿并写入 9.5；技术落点见 3.2.1（X1）、5.1/5.4（X2）、6.4/8.3（X3）、7.4（X4）、3.6（X5）、4.2/6.3（X6）。
- **仍未决（不阻塞 v0.2 复核与实现）**：
  1. 产品正式名称与侧栏图标（继续暂用「页面编辑器」，X6）；
  2. CI 托管平台（团队建议 GitHub Actions 或等价本地校验脚本 `npm run verify`）；
  3. **Phase 0 报告 v1.0 已产出并纳入**（`docs/page-editor/phase0/validation-report.md`，结论 Go（有条件））：已验证画布主方案（Chrome/Edge）、T4/T5-B 隔离工作区与独立依赖、隐藏规则真实构建生效、模板 v2 最小样例、最小 SW 模型；**报告明确的未验证范围仍需在后续阶段关闭**：Firefox（P1 浏览器）、联网安装与冷缓存耗时、完整标记契约（其余页面/字段/操作矩阵/模板包应用与回滚，A-12/A-16/A-17）、真实 PWA 实现（precache 完整性、SW 更新、IndexedDB 离线编辑、断网重连、多标签页）、Windows `fs.watch`/OneDrive、事件流（A-14）、Node 18（A-09）、其他框架/超大站点/异常场景。这些作为 Phase 2–6 的实现验证项（9.3、9.6），不阻塞 v0.2 复核。

---

## 11. 与需求确认单的对应关系（摘要）

| 需求范围（requirements v0.2） | 本文落点 | 状态/说明 |
| :--- | :--- | :--- |
| 入口、内嵌、站点上下文、复用鉴权（FR-01–05） | 1.3、7.1、8.2、8.3 | T1、D5 已确认；版本号/图标、CI 平台待确认 |
| 页面发现与支持层级（FR-10–12） | 3.6、7.1 | D4、T2、T3、X5 已确认 |
| 可视化/属性/源码/样式令牌/站点视觉信息/素材/画布/撤销/视口（FR-20–28） | 2.3–2.6、3.2–3.4、7.4、8.8 | T1、T2、T9、X1、X2 已确认；I-03/I-07 细化 |
| 模板选择/库/导入/视觉层边界（FR-30–33） | 第 4 节 | T8、D2、X1、X6 已确认；B-02/B-04/B-05 关闭 |
| 自动草稿/状态/保存/版本回滚/恢复/离开保护（FR-40–45） | 6.2–6.4、6.6、8.3 | T7、D7、X3 已确认；I-05 关闭 |
| 真实预览/隔离与锁/打开方式/保存与构建边界（FR-50–53） | 第 5 节 | T4、T5-B、T10、X2、X4 已确认；B-06 关闭 |
| 文件监听/冲突/站点锁/无 `.git`（FR-60–64） | 6.5–6.8 | T6、D9 已确认 |
| PWA/离线/重连保存（FR-70–72） | 6.9 | D3、T7 已确认；M-09 动态 manifest |
| 主题与视觉（FR-80–81） | 8.3、8.8 | 沿用 SiteForge 视觉/主题 |
| 新增接口与安全白名单（FR-90–93） | 7.1–7.5、6.1 | M-11、M-12、第三方请求口径（T10/X4）落位 |
| NFR-SEC / DATA / PERF / PLAT / OFF / QA / A11Y | 7、6、8.7、8.5、6.9、8.6、8.8 | T10 已确认；M-10 缓冲与 Node 18 已纳入 |
| AC-01–AC-21（v0.2 新增 AC-20 分层、AC-21 作用域与渲染正确性） | 8.6 测试映射、9.3 阶段退出标准、10.1 关闭对照 | 测试计划覆盖 AC-20/AC-21（B-01/B-03/B-04/B-05） |

---

## 12. 变更记录

| 版本 | 日期 | 变更内容 | 编写 / 状态 |
| :--- | :--- | :--- | :--- |
| v0.1 | 2026-12-16 | 初稿：现有架构只读评估；GrapesJS / Puck / Craft.js / 自研 / 混合路线对比与包体/许可调研；标记契约 v1 与页面数据模型；L1–L4 多框架落地与白名单；模板包 v1 与校验/应用/回滚；隔离工作区真实构建预览；数据持久化/冲突/锁/PWA 离线；API 与安全模型；工程/测试/性能/可访问性计划；分阶段工作量、风险、T1–T10 决策点与未验证假设 | SiteForge 项目组 · 初稿 |
| **v0.2** | 2026-12-16 | 按用户 2026-12-16 确认「按推荐」与需求单 v0.2 更新为定稿回填：① **锁定决策** T1–T10（含 T5-B、T8 口径、T9、T10 性能与外链口径）、X1–X6（X1 页面级主题移出、X2 新标签预览、X3 beforeunload 尽力 + 草稿恢复、X4 预览外链、X5 L2b 收窄、X6 小项）与 D1–D9 对应（修正 D7 映射，M-02）；② **关闭 6 项阻断**：B-01（全站唯一区块 ID + 页面作用域样式 + 跨页隔离测试）、B-02（统一 T8 受限模板包 + 合规示例包 + 外部模板限制与扩展路径）、B-03（`sf:base` 锁定隐藏规则 + 模板 v2 `global.css` + 模板 CSS 禁用 `!important`/`[hidden]` + 真实构建验证）、B-04（占位符按目标页 `siteImport` 转表达式或按 `site.json` 内联，不改 frontmatter）、B-05（`data-sf-replaceable` + 受保护区块/正文承载区块永不替换 + 拒绝规则）、B-06（T5-B 工作区独立依赖安装/缺依赖报错、不写站点 `node_modules`/`package.json`/lockfile、不 junction 站点依赖 + 数据安全验证）；③ **处理重要项/次要项**：I-01（画布主方案 + Phase 0 验证 + 导航硬化，原型桥为演示）、I-02（L1-old/L3/L2b 定稿）、I-03（动态/表达式区块操作矩阵与可调序组）、I-04（X2）、I-05（X3 离开保护）、I-06（第三方口径）、I-07（可编辑字段范围与首批字段清单）、I-08（L2b 移出区块，X5）、M-01/M-03/M-04/M-09（manifest 动态注入）/M-10（缓冲 43–68 人日、可裁减 P1、CI Node 18）/M-11（鉴权口径）/M-12（MIT 与第三方登记）；④ **Phase 0 报告 v1.0 纳入**（`phase0/validation-report.md`，PE-PHASE0-001，验证完成，结论 **Go（有条件）**）：画布主方案 Chrome 158/Edge 159 验证通过（父页读写骨架 DOM/CSS/媒体查询/隐藏/选中覆盖层/事件委托；注入 0 执行、远端 0 命中；配套要求：壳页 CSP meta+HTTP 头双通道、去 `<a href>`/拦截点击、剔除 meta/base、禁止 `document.write`、覆盖层 scroll/resize 重算、iframe 意外导航重置；postMessage 桥仅兜底且 `origin="null"`）；工作区构建 T5-B 独立离线安装+真实 Astro 5.18.2 构建成功、`dist` 与就地构建逐字节一致、站点源文件/lockfile/`node_modules` 零写入，单 junction 会写站点 `node_modules` 14 条目故不采用，浅农场仅记未来可选优化，新增依赖预检与工作区缓存/锁文件同步排除；模板标记最小样例（标记保留、去标记与 v1 输出逐字节一致、表达式区块仍渲染、`sf-custom.css` 隐藏规则真实构建生效）；最小 SW 模型（仅 5 个静态资源、入口/API/预览不进缓存、令牌不入缓存）；**Firefox 未安装未测，联网安装、完整标记契约、B-04/B-05、真实 PWA 仍未验证**（列入 9.3/9.6 后续阶段）；更新 A-01～A-17 状态与 9.4 风险；⑤ 新增「10. 审查问题关闭对照」并把原对应关系/变更记录顺延为 11/12；预估工作量由 32–48 人日调整为小计 36–52 人日、含缓冲约 43–68 人日；保留 v0.1 全文结构与对比依据 | SiteForge 项目组 · v0.2 |
| **v0.2（复核修订）** | 2026-12-16 | 按进一步复核意见修订（仅修改本文）：**R-03** 以 Phase 0 实验 B 的本地实测记录为准统一全部 Phase 0 耗时并新增数字口径说明（T5-B 安装 5,387 ms≈5.4 s、构建 3,928 ms≈3.9 s、单 junction 3,898 ms、浅农场挂载 126 ms/构建 3,999 ms≈4.0 s、就地构建 3,809 ms、缺依赖 497 ms、悬挂 junction 471 ms；不改 Phase 0 报告）；**R-04** 统一区块 ID 命名规则（`<pageKey>-<type>`；`<type>` 以 `<pageKey>-` 开头时直接使用 `<type>`，如 `about-card`/`article-head`/`article-foot`；矩阵改为 `posts-page-head`/`posts-post-list`，受保护/字段清单与测试同步），并在 3.2 开头写明 `sf-contract@1`（契约标识）与 `<!-- sf-contract:1 -->`（文件标记）的区别与统一写法；**R-06** 在 6.7 补充隐藏/后台标签页定时器节流导致心跳超 TTL 的风险与实现要求（隐藏时保持 10 s 心跳不再降频、`visibilitychange→visible`/`pageshow`/`focus`/重连立即补发心跳并 `GET state` 对账、锁过期且无持有者时同 `clientId`/`tabId` 静默重取可写、被接管则只读+提示+接管入口且不自动抢占、锁丢失期间草稿保留），同步 8.6 单测/E2E 与新增 TR-24（不改变 T6 已确认参数）；**R-07** 统一模板导入大小口径（单包原始/解压 ≤10 MB、base64 后约 13.4 MB、请求体上限 14 MB=14,680,064 字节，4.3/4.4/7.1/7.2 同步）；**R-08** 补充工期/包体偏紧提示（9.3 ⑥、8.7 ③、新增 TR-25，不改 T10 已确认 120 KB 目标/300 KB 硬上限），并在 6.3 明确快照清理判定（同时超出最近 20 个且超过 30 天才清理，永不删最近 1 个） | SiteForge 项目组 · v0.2 复核修订 |

---

*本文档为技术方案对比 v0.2（定稿回填 + 复核修订，待复核）：用户已确认需求（U1–U11）与推荐决策（D1–D9、T1–T10、X1–X6）；【团队建议】与【待确认】内容不构成实现承诺，待复核或确认后再补充。本版已按进一步复核意见修订上述各项口径与设计细节。Phase 0 已验证结论引用 [validation-report.md v1.0](phase0/validation-report.md)（PE-PHASE0-001，验证完成；Chrome 158/Edge 159、Windows 11、Astro 5.18.2；Firefox 未测），其明确列出的未验证范围仍按 9.3/9.6 在 Phase 2–6 关闭。实现阶段若发现需要突破需求确认单已确认范围或本文定稿口径，必须回到文档更新并请用户确认，不得以"技术需要"为名擅自扩大范围。*
