# SiteForge 页面编辑器 · Phase 0 关键技术假设验证报告

| 项目 | 内容 |
| :--- | :--- |
| 文档编号 | PE-PHASE0-001 |
| 版本 / 状态 | v1.0 · **验证完成** |
| 日期 | 2026-12-16 |
| 执行 | SiteForge 项目组 |
| 输入依据 | [technical-options.md](../technical-options.md) §5.2/§7.4/§9.6（A-01/A-02/A-03/A-04/A-06/A-11/A-12 等）；[requirements.md](../requirements.md) 的 NFR-DATA / NFR-OFF-04 口径 |
| 执行范围 | 仅新增/编辑 `docs/page-editor/phase0/` 下文件与系统临时目录测试数据；未修改应用代码、依赖、配置、现有 docs 或用户真实数据；临时目录、临时服务与浏览器进程已全部清理 |
| 资产 | 可复现 fixture 见 [fixtures/](fixtures/README.md)；原始本地验证结果文件不随公开仓库发布 |

> **一句话结论**：**Go（有条件）**。推荐路线的三项关键假设（同源无脚本沙箱画布、隔离工作区真实构建、T5-B 独立工作区依赖准备）在 Windows Chrome 158 / Edge 159 上实测成立；但发现一处必须修正的设计细节——**单个 `node_modules` junction 会让 Astro/Vite 把缓存写进站点真实 `node_modules`**，需改为「浅 junction 农场」或 T5-B 独立 `node_modules`；另有若干实现级约束（依赖预检、清洗白名单、桥接的 `origin=null`）见正文。

---

## 0. 结论速览

| 编号 | 假设 / 议题 | 结论 | 关键证据 | 对设计的影响 |
| :--- | :--- | :--- | :--- | :--- |
| A-01 / TR-03 | `sandbox="allow-same-origin"`（不含 `allow-scripts`）+ 严格 CSP 壳页，父页面可读写 iframe DOM 并完成选中/高亮/样式/媒体查询/事件桥 | **成立**（Chrome 158、Edge 159） | `contentDocument` 可读；4 个 `data-sf-block` 骨架写入成功；令牌/媒体查询/隐藏规则/覆盖层/点击委托全部通过；脚本与内联事件 0 执行 | 维持主方案 `canvas.html` + `sandbox="allow-same-origin"`；壳页同时下发 meta CSP 与 HTTP 头 CSP；清洗白名单必须剔除 `<meta>/<base>/href>/<script>/<iframe>/<object>/<embed>/<form>/<link>` 等；**不放宽 `/preview`** |
| A-02 | 壳页 CSP 阻断远程图片/字体/连接；只允许 `/preview`、`/site-assets`、`data:`、`blob:` | **成立**（Chrome 158、Edge 159） | 远程图片/CSS/@import/iframe/object 探测：远端服务器 0 次命中；本地 `/site-assets/site/pixel.svg`、`/preview/site/cover.svg` 正常加载（naturalWidth 8/64） | 维持 CSP；`T5b` 证明无 CSP 时远程图片可加载，因此壳页 CSP 不可省 |
| A-02 补充 | postMessage 桥（`sandbox="allow-scripts"`，opaque origin）是否可行 | **可行但仅作兜底**（Chrome 158、Edge 159） | 5 种 CSP 变体：外部脚本在 meta/HTTP 头 `script-src 'self'` 与 nonce 内联下均运行；握手/渲染/选中/点击转发全部工作；远程图片在 CSP 下 0 命中、无 CSP 时命中 | 父页不能访问 DOM，且 `event.origin` 恒为 `"null"`（无法用 origin 校验来源）；需 `event.source` + MessageChannel + 严格消息校验；成本与暴露面高于主方案 |
| A-03 / A-04 | Windows 隔离工作区真实构建（真实内置 Astro 模板 + 真实 Astro 5.18.2） | **成立，但 junction 方式需修正** | 浅农场、单 junction、T5-B 三种模式均构建成功（~3.9–4.0s），草稿生效，产物与就地构建 11 个文件逐字节一致；**单 junction 向站点 `node_modules` 写入 14 个缓存条目**（`.astro/data-store.json`、`.vite/deps/*`）；浅农场与 T5-B 零写入 | T4 采用隔离工作区；`workspace/node_modules` 不得用单个 junction；改为 T5-B 独立安装（推荐默认）或浅 junction 农场复用；依赖必须预检；工作区缓存目录（`.astro`、`node_modules/.astro`、`node_modules/.vite`）不回写站点、不参与同步 |
| A-03 / T5-B | 依赖缺失时行为与工作区内独立安装（T5-B） | **T5-B 可行**；缺依赖必须预检 | T5-B：离线安装 5.6s（热缓存）、约 138.6 MB、构建成功、站点零写入、产物一致；缺依赖：`npm run build` exit 1 / ~0.5s（`'astro' 不是内部或外部命令`）；悬挂 junction 也可创建并同样失败 | 默认 T5-B；若站点已有 `node_modules` 需复用，使用浅农场（246 个 entry / 130ms）；预览构建前显式检查依赖存在且非悬挂 |
| B-03（画布侧） | `[data-sf-block][hidden]{display:none!important}` 能否覆盖内置模板的 `display:flex/grid` | **成立** | 画布内 `.section-head` flex→none→flex；真实构建产物（含 `sf-custom.css` 被打包进 `about.*.css`）中 `.section-head`、`.post-list` 均为 flex/grid→none→恢复 | 在模板 v2 的 `sf-custom.css` 托管段/`global.css` 固化该规则（草稿验证已用真实 CSS 通过） |
| A-06 / A-12（最小样例） | Astro 保留 `data-sf-*`、标记不改变 DOM 结构、表达式内动态区块仍渲染 | **最小样例成立** | `index.astro` 加 5 处标记后构建成功；剥离 `data-sf-*` 后 `index.html` 与 v1 逐字节一致（2972 B）；标签链接 2/2、文章行 1/1 不变 | 模板 v2 方向可行；**全部页面/全部字段/可操作矩阵仍未验证**（见 §5） |
| NFR-OFF-04（C1） | 根作用域 SW 不缓存入口注入页、API、预览产物；缓存不含令牌；离线回退无令牌壳页 | **最小模型成立** | Chrome/Edge：缓存仅 5 个静态资源；`/`、`/index.html`、`/api/*`、`/preview/*` 未进缓存；令牌未出现在缓存；在线重载令牌轮换；服务不可达 reload 返回无令牌离线壳 | 实现按此模型落地 `public/sw.js` 与 `offline.html`；E2E 断言缓存键与令牌 |
| T1 | 前端/工具工程形态 | **无影响** | Phase 0 fixture 与 runner 只用 Node 内置模块（`http`/`fs`/`child_process`/全局 `WebSocket`/`fetch`），未安装任何新依赖 | 维持零运行时依赖、MVP 无打包；Playwright/axe 仍仅 devDependencies |

---

## 1. 环境、方法与边界

### 1.1 实测环境

| 项 | 值 |
| :--- | :--- |
| 操作系统 | Windows 11（`win32 10.0.22631`） |
| Node.js / npm | `v22.23.4` / `10.9.9` |
| 浏览器 | Chrome `158.0.8127.88`（系统安装版，CDP 无头）、Edge `159.0.4402.55`（系统安装版，CDP 无头）；补充用 Playwright MCP（`HeadlessChrome/158.0.0.0`，Chrome 158）复跑实验 A，结果一致（未单独落盘） |
| Firefox | **未安装，未实测**（环境仅有 Chrome/Edge） |
| Astro | `5.18.2`（从本机 npm 缓存 `npm install --offline` 获取，非网络安装；内置模板 `package.json` 声明 `astro: ^5.0.0`） |
| 依赖安装 | 全程无网络安装；实验 B/C2 使用本机 npm 缓存离线安装（277 个包，约 8s） |
| 验证结果 | 原始本地结果记录（canvas / workspace / pwa / contract 四组）不随公开仓库发布；关键实测数据汇总于本报告，复现脚本见 [fixtures/](fixtures/README.md) |

### 1.2 方法

- 所有 fixture 在系统临时目录（`os.tmpdir()`）物化/构建/安装，结束后删除；`docs/page-editor/phase0/` 仅存放测试页、脚本与证据 JSON。
- 实验 A 用同源 CSP 模拟 SiteForge 工作台（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data: blob: https:; font-src 'self' data:`），独立端口启动第二个「远端」服务器记录跨源请求是否发生；测试页自动执行全部用例，headless CDP runner 收集 `window.__PHASE0_RESULTS__`。
- 实验 B 从 `src/templates.mjs` 读取真实内置模板（21 个文件）物化到临时站点，执行一次离线安装作为「站点已有依赖」的准备状态并记录基线；随后对站点源文件、`package-lock.json`、`node_modules` 做逐文件 sha256/大小/条目快照，比较每次工作区构建前后的差异；最后以同输入的就地构建对比 `dist/`。
- 实验 C 为可选最小模型（PWA 简化 SW、模板标记最小样例），用于验证方向而非完整实现。
- **重要边界**：所有实验只在临时站点/最小 fixture 上进行，未触碰用户真实站点、仓库 `server.mjs` / `src/` / `public/` / `package.json` 或既有文档。

---

## 2. 实验 A：编辑态同源沙箱画布

### 2.1 假设与测试设计

对应 A-01/A-02/TR-03：验证主方案是否成立、有哪些必须由清洗/实现兜底的缺口，并评估备选 postMessage 桥。

测试页 `fixtures/canvas/public/index.html` 加载自己的 module 脚本，依次创建 iframe 执行 T1–T9（完整逻辑见 [canvas-cases.js](fixtures/canvas/public/js/canvas-cases.js)；文件名避开 Node 默认测试发现模式 `*-test.js` / `test-*.js`，避免 `npm test` 误执行 fixture）：

1. **T1**：`<iframe sandbox="allow-same-origin" src="/page-editor/canvas.html">`，壳页为静态页，`<meta http-equiv="Content-Security-Policy">` 采用技术方案 §7.4 的严格指令（`default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'`）。
2. **T2**：父页面通过 `contentDocument.getElementById('sf-canvas-root').innerHTML = ...` 写入骨架 HTML + `<style>`（作者样式 + `:root` 令牌 + 媒体查询 + 托管规则 `[data-sf-block][hidden]{display:none!important}`、`[data-sf-hover="true"]`），验证 DOM、本地图片加载、CSP 与样式表数量。
3. **T3**：读取 `--accent` 与计算样式；把 iframe 宽度 900px → 375px → 900px，验证媒体查询下 `padding-block` 48px → 12px → 48px；给 `.section-head` 加 `hidden` 验证 flex→none→flex；加 `data-sf-hover` 验证 outline；在 iframe 文档内创建绝对定位选中覆盖层，对比 `getBoundingClientRect`，再 `scrollTo` 验证覆盖层不会自动跟随（父页需在 scroll/resize 时重算）。
4. **T4**：父页面在 iframe `document` 上 `addEventListener('click', ..., true)`，用 `h1.click()` / `h2.click()` 触发跨文档事件委托，读取 `closest('[data-sf-block]')`；父页修改 `[data-sf-field]` 与 `[data-sf-bind]` 的 `textContent` 并回读。
5. **T5 / T5b**：不做任何清洗地向壳页注入原始 HTML 与 DOM 创建脚本（`innerHTML` 方式与 `createElement('script')` 方式）、内联事件属性、`javascript:` 链接、表单提交、`<iframe>/<object>/<embed>`、远程图片/CSS/`@import`；统计远端服务器请求命中与 `securitypolicyviolation` 事件；另用无 CSP 壳页对照组验证「仅靠 sandbox」的边界。
6. **T6**：导航向量：静态 meta refresh 页、动态向 `<head>` 插入 `<meta http-equiv=refresh>`、body `innerHTML` 注入 meta refresh、点击站内 `<a href="/evil-target.html">`、`target="_top"` 链接。
7. **T7**：`document.open(); document.write(...); document.close()` 替换壳页文档后，分别对「meta CSP 壳页」与「HTTP 头 CSP 壳页」检查远程图片/`payload.js` 请求与内联脚本是否仍被拦截。
8. **T8**：postMessage 桥 5 个变体（`sandbox="allow-scripts"`，不含 `allow-same-origin`）：meta `script-src 'self'`+外链、HTTP 头 `script-src 'self'`+外链、meta nonce+内联、无 CSP 外链对照、`canvas.html`（无 `allow-scripts`）对照；测试握手、ping/pong、渲染、选中覆盖层、点击转发与远程图片阻断，并记录 `event.origin` 与父页 DOM 访问异常。
9. **T9**：`sandbox="allow-same-origin"` + `srcdoc`（内嵌 meta CSP）在父页 `frame-src 'self'` 下加载/访问/隔离情况。

### 2.2 结果（Chrome 158 与 Edge 159 一致）

**T1 同源访问（主方案）**

| 检查 | 结果 |
| :--- | :--- |
| `iframe.contentDocument` 可读 | ✅（标题、meta CSP、`#sf-canvas-root` 均可读） |
| `iframe.contentWindow.location.href` / `.origin` | ✅ 与父页同源（`http://127.0.0.1:<port>`） |
| 壳页 `hasMetaCspInShell` | ✅ |

**T2 写入骨架与资源**

- `blocks = ["site-nav","hero","section-head","post-list"]`（4 个）；`data-sf-field` / `data-sf-bind` 读取正常；`styleSheets.length = 2`；注入后 shell meta CSP 仍在 DOM 中。
- 本地图片加载成功：`/site-assets/site/pixel.svg` `naturalWidth=8`；`/preview/site/cover.svg` `naturalWidth=64`。
- CSP 违规记录为空（骨架与本地资源均在允许范围）。

**T3 样式、媒体查询、隐藏、覆盖层**

| 检查 | Chrome 158 | Edge 159 |
| :--- | :--- | :--- |
| `--accent` 解析值 | `rgb(180, 83, 9)` | 同 |
| iframe 宽度 900px → `padding-top` | `48px`（iframe `innerWidth` 711，受 fixture 页 `max-width:100%` 限制） | `48px`（`innerWidth` 703） |
| 宽度 375px → `padding-top` | `12px`（`innerWidth` 375） | `12px` |
| 恢复 900px → `padding-top` | `48px` | `48px` |
| `.section-head` 计算 `display`：隐藏前 / 加 `hidden` / 移除后 | `flex` → `none` → `flex` | 同 |
| `data-sf-hover` outline-style | `dashed` | 同 |
| 选中覆盖层 vs 区块 rect（滚动前） | 区块 `x=0,y=38,w=696,h=320.875`；覆盖层 `w=696,h=321` | 区块 `w=688`；覆盖层 `w=688,h=321` |
| `scrollTo(0,150)` 后 | `scrollY=33`（页面内容较短）；区块 y 38→5，覆盖层不自动移动 | 同 |

> 结论：媒体查询随 iframe 宽度实时生效（视口切换可按设计实现）；覆盖层定位可用 `getBoundingClientRect`，但需父页监听 iframe 的 `scroll`/`resize` 重算（或用 `ResizeObserver`/滚动监听）。`[data-sf-block][hidden]{display:none!important}` 覆盖了 `.section-head` 的作者 `display:flex`，验证 B-03 修复在画布内有效。

**T4 事件与文本**

- 点击 `hero` 内 `H1` → 选中 `hero`；点击 `section-head` 内 `H2` → 选中 `section-head`（父页挂在 iframe 文档上的捕获监听生效）。
- 父页更新 `[data-sf-field="hero-note"]` → `"已由父页面更新的字面文本"`；更新 `h1[data-sf-bind="title"]` → `"草稿标题 · Phase0"`，读回一致。

**T5 原始注入防线（保留壳页 CSP + 无 `allow-scripts` sandbox）**

所有脚本执行标志均为 `false`（父页与 iframe 内均未置位）：`parentPayload`、`parentInline`、`parentRawInnerHtmlScript`、`parentOnErrorAttr`、`parentJsUrl`、`framePayload`、`frameDomInline`、`frameOnErrorAttr`。

| 指标 | Chrome / Edge |
| :--- | :--- |
| 新增同源请求 | `/page-editor/canvas.html`、`/site-assets/site/pixel.svg`、`/does-not-exist-404.png`（用于触发 onerror 的本地 404） |
| `/js/payload.js` 是否被 iframe 请求 | 否（`script-src` 回落 `default-src 'none'`，请求前即被阻断） |
| `/evil-target.html` 是否被表单/iframe/object 触发 | 否 |
| 远端服务器命中 | `[]`（0 次） |
| 记录的 CSP violation | `style-src-elem` ×3（远程 CSS/`@import`/head link）、`script-src-elem`（inline）、`img-src`（远程图片）、`frame-src`、`object-src` ×2 |
| 本地图片 | 正常加载（`naturalWidth=8`） |

**T5b 无 CSP 对照组（仅 sandbox 无 `allow-scripts`）**

- 所有脚本执行标志仍为 `false`；外部脚本请求未发出（`payloadRequestedByIframe=false`，沙箱禁用脚本后连抓取也未发生）；但远程图片请求**发生**（`/remote/nocsp-beacon.png` 命中）。
- 结论：**sandbox 负责阻止脚本执行，壳页 CSP 负责阻断远程网络与额外向量，二者缺一不可**。

**T6 导航向量**

| 向量 | Chrome / Edge 观测 |
| :--- | :--- |
| 静态页面 `<meta http-equiv="refresh" content="0;url=/evil-target.html">`（带 `sandbox="allow-same-origin"`） | **未发生导航**（`navigatedTo=/page-editor/meta-refresh.html`） |
| 加载完成后动态向 head 插入 meta refresh / body `innerHTML` 注入 meta refresh | **未发生导航** |
| 点击同框 `<a href="/evil-target.html">` | **发生导航**：iframe 变为 `/evil-target.html`（EVIL TARGET） |
| `<a target="_top" href="/evil-target.html">` | 顶层未导航（父页仍在测试页） |

> 结论：同框链接导航是真实缺口（CSP 与 sandbox 都不拦同框用户手势导航），**清洗白名单必须移除 `href`（或保留文本但阻止默认行为）**；建议同时监听 iframe 意外加载并用 `event.source === iframe.contentWindow` 的消息通道校验。meta refresh 在本次测试的 Chromium 未触发，但仍应剔除 `<meta>`/`<base>` 作为纵深防御；Firefox 未测，不排除差异。

**T7 `document.open()/write()` 替换文档**

| 壳页 CSP 方式 | 写后标题 | meta 节点仍在 DOM | 本地图片 | 远端命中 | `payload.js` 被请求 | 内联脚本执行 | payload 执行 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| meta CSP（`canvas.html`） | `after-write-meta` | 否 | ✅ | `[]` | 否 | 否 | 否 |
| HTTP 头 CSP（`canvas-header.html`） | `after-write-header` | 否 | ✅ | `[]` | 否 | 否 | 否 |

> 结论：在 Chrome/Edge 中 `document.open/write` 后 sandbox 标记与两种来源的 CSP 仍保持生效（meta 元素被移除但策略列表保留）。不过实现仍应**写入壳页已有文档**（`#sf-canvas-root.innerHTML` / DOM API）而不是 `document.write`，并把 CSP 同时作为 `canvas.html` 的 HTTP 响应头下发（纵深防御，不依赖 meta 节点）。

**T8 postMessage 桥（`sandbox="allow-scripts"`，opaque origin）**

所有变体父页读 DOM 结果：`contentDocument = null`；访问 `contentWindow.location.href` 抛 `SecurityError`；消息 `event.origin === "null"`。

| 变体 | 壳页脚本是否运行 | 握手/pong | 渲染 blocks | 选中覆盖层 | 点击转发 | 远程图片命中 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| meta CSP `script-src 'self'` + 外链脚本 | ✅ | ✅ | 2 | ✅ | `hero` | `[]` |
| HTTP 头 CSP `script-src 'self'` + 外链脚本 | ✅ | ✅ | 2 | ✅ | `hero` | `[]` |
| meta CSP nonce + 内联脚本 | ✅ | ✅ | 2 | ✅ | `hero` | `[]` |
| 无 CSP 外链对照 | ✅ | ✅ | 2 | ✅ | `hero` | **命中**（`/remote/bridge-beacon-no_csp_external.png`） |
| `canvas.html`（无 `allow-scripts`）对照 | 否（无消息） | — | — | — | — | — |

> 评估：**备选桥可行**（Chrome/Edge），但：
> 1. 父页无法验证消息来源 origin（恒为 `"null"`），只能依赖 `event.source === iframe.contentWindow`；若 iframe 被诱导导航到其它文档（清洗遗漏），新文档仍可向父页发消息。必须清洗掉 `href`/`form`/`meta`，并用 `MessageChannel` 在加载后先建立私有端口、仅通过该端口通信，且对消息做严格 schema 校验、不发送任何未净化内容。
> 2. 渲染、选中、覆盖层、滚动/视口反馈都必须在壳页脚本内实现，壳页成为信任边界；`allow-scripts` + 同源静态脚本需要 CSP 精确放行（`script-src 'self'` 或 nonce；无 CSP 时远程图片会被加载，不能省 CSP）。
> 3. 相比主方案（无脚本、父页直接操作 DOM），桥接实现量更大、需要双份渲染/清洗逻辑。**维持主方案为推荐；桥仅作兜底并在实现阶段保留接口抽象。**

**T9 `srcdoc` 备选**

- 在父页 `frame-src 'self'` + `sandbox="allow-same-origin"` 下 `srcdoc` iframe **加载成功**（`loadEventFired=true`、`contentDocument` 可读、标题 `srcdoc-canvas`）；本地 `/site-assets` 图片加载；内联脚本与 `payload.js` 均未执行；远程图片命中 `[]`（父页 CSP 与 srcdoc 内 meta CSP 取交集）。
- 结论：`srcdoc` 可作为不新增静态壳页路由的备选；但内容仍需清洗且需自带 meta CSP（`srcdoc` 继承父页 CSP，父页 `img-src` 允许 `https:`，不能依赖父页 CSP 收紧图片），且 `about:srcdoc` 在 `frame-src 'self'` 下的行为已在本环境验证但 Firefox 未测。建议仍用静态 `canvas.html` 壳页（职责更清晰、CSP 可经 HTTP 头下发）。

### 2.3 实验 A 结论与限制

- **主方案成立**：`sandbox="allow-same-origin"`（不含 `allow-scripts`）+ 严格 CSP 壳页，父页面可安全读写骨架 DOM、注入样式/令牌/高亮/块标记、绑定点击事件与编辑文本，媒体查询随视口生效；不需要放宽现有 `/preview` 的 `PREVIEW_SANDBOX_CSP`（本次未修改，仅 fixture 中按同值模拟）。
- **必须实现的配套约束**：
  1. 壳页 CSP 同时用 `<meta>` 与 HTTP 响应头（`canvas.html` 由服务端静态路由额外加头，或在 `serveAppFile` 特判）；不改父页 CSP（`frame-src 'self'` 已足够）。
  2. 骨架/模板渲染前必须经白名单清洗：剔除 `<script>/<iframe>/<object>/<embed>/<form>/<meta>/<base>/<link>/<style>` 之外的危险标签与事件属性、`javascript:`/`vbscript:`/`data:text/html`、`href`（或拦截点击）、元素 id/class 冲突；只允许契约内标签属性与 `data-sf-*`、`style`（远程 `url()` 由 CSP 阻断）。
  3. 只写入壳页已有文档（禁止用 `document.write` 直接替换文档）；覆盖层在 iframe `scroll`/`resize` 时重算；对 iframe 意外导航做重置/校验。
  4. 选中事件委托挂在 iframe `document` 上；同时监听链接点击阻止默认导航。
- **限制**：Firefox 未安装未实测（P1 浏览器，建议实现阶段首次合并前补三浏览器 E2E）；Safari/移动端未测；T6 的 meta refresh 观测仅代表 Chromium 158/159；Playwright MCP 仅作补充旁证。

---

## 3. 实验 B：隔离工作区真实构建与 T5-B

### 3.1 方法与 fixture

脚本 [run-workspace-experiment.mjs](fixtures/workspace/run-workspace-experiment.mjs) 在系统临时目录执行（完整实测数据记录于原始本地验证结果，不随公开仓库发布；关键数据见下文）：

1. 从 [src/templates.mjs](../../../src/templates.mjs) 的 `TEMPLATES[0].files(...)` 物化真实内置 `astro-journal` 模板（21 个文件）到临时「站点」`site/`。
2. 在站点执行 `npm install --offline --no-audit --no-fund --ignore-scripts`（一次，模拟站点已有依赖的准备状态；Astro 5.18.2，277 个包，8,051ms）。安装后站点基线：22 个源文件（含 `package-lock.json`）、`node_modules` 11,155 个条目 / 137,807,770 字节（约 131.4 MiB）；无 `dist/`。
3. 每次工作区用例：复制可构建源文件（排除 `node_modules/dist/.astro/.vite/.git/.siteforge` 等）到 `ws-<mode>/` → 建立依赖链接 → 叠加草稿（改 `src/data/site.json` 标题为 `草稿标题 · Phase0`、追加 `src/pages/about.astro` 注释、新增 `public/sf-draft.txt`）→ 在 `ws-<mode>` 执行站点自身 `npm run build`（`astro build`）。
4. 构建前后对站点源文件、`node_modules` 全树做逐文件 sha256/大小/目录条目快照并 diff；解析 `dist/` 文件清单与 sha256；启动本地静态服务器（HTML/SVG/XML 带 `sandbox allow-scripts allow-forms allow-popups allow-modals`，与现有 `/preview` 相同）验证首页、引用资源、草稿新文件可访问与草稿标题进入 HTML。
5. 最后用「同样源文件 + 同样草稿 + 同样依赖」的就地构建（`official/`，非真正用户站点）与三个工作区产物逐文件对比。

### 3.2 结果

#### 3.2.1 模式 A：浅 junction 农场（推荐复用方式）

`workspace/node_modules/` 为真实目录；对站点 `node_modules` 的每个顶层目录建 junction（跳过 `.astro`/`.vite`/`.cache` 缓存目录），普通文件（`.package-lock.json`）复制。

| 指标 | 结果 |
| :--- | :--- |
| 源同步 | 22 个文件 / 223,361 字节 / 28 ms |
| 依赖挂载 | 246 个顶层目录 junction + 1 个文件复制，skipped=0，130 ms |
| 工作区 `node_modules` 大小 | 937,139 字节（约 0.89 MiB；只含链接、复制文件与构建产生的 `.astro/`、`.vite/` 缓存） |
| 构建 | exit 0，3,929 ms；`dist/` 11 个文件（含 `sf-draft.txt`、`_astro/about.CJrO6RqK.css`、7 个页面 + rss + favicon） |
| 站点源文件（含 lockfile）diff | 0 新增 / 0 删除 / 0 修改 / 0 mtime 变化 |
| 站点 `node_modules` diff | **0 新增 / 0 删除 / 0 修改 / 0 mtime 变化** |
| 工作区缓存落点 | `ws-shallow/.astro/`、`ws-shallow/node_modules/.astro/`、`ws-shallow/node_modules/.vite/`（均在数据目录内） |
| 草稿生效 | `dist/index.html` 含 `草稿标题 · Phase0`；`/sf-draft.txt` 200 |
| 预览校验 | `/` 200 且响应头 `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals`；8 个引用（`favicon.svg`、`rss.xml`、`_astro/about.CJrO6RqK.css`、及 `/posts/`、`/about/`、`/tags/开始/`、`/tags/示例/`、`/posts/welcome/`）全部 200；缺失路径 404 |
| 与就地构建对比 | `dist/` 11 个文件逐文件 sha256 全同（`identical: true`） |

#### 3.2.2 模式 B：单个 `node_modules` junction（原技术方案写法）

| 指标 | 结果 |
| :--- | :--- |
| 挂载 | `workspace/node_modules` 为 junction，指向 `site/node_modules` |
| 构建 | exit 0，3,979 ms；草稿生效；预览校验通过；`dist/` 与就地构建逐文件一致 |
| 站点源文件 diff | 0 / 0 / 0（未写源文件与 lockfile） |
| 站点 `node_modules` diff | **新增 14 个条目、0 修改**：`.astro/data-store.json`、`.vite/deps/astro___aria-query.js(.map)`、`astro___axobject-query.js(.map)`、`astro___cssesc.js(.map)`、`chunk-BUSYA2B4.js(.map)`、`package.json`、`_metadata.json`、`.astro`/`.vite` 目录 |
| 结论 | **单个 junction 不能承诺「不写站点 node_modules」**；Astro/Vite 缓存会穿过 junction 落进真实站点依赖目录 |

> 用例结束后已从临时站点删除上述 `.astro`/`.vite` 缓存目录（恢复基线后继续后续用例；最终站点与基线零差异）。

#### 3.2.3 模式 C：T5-B 工作区内独立安装

| 指标 | 结果 |
| :--- | :--- |
| 工作区安装 | `npm install --offline --no-audit --no-fund --ignore-scripts` exit 0，5,614 ms（本机热缓存；`--ignore-scripts`） |
| 工作区 `node_modules` | 真实目录（非符号链接），138,588,696 字节（约 132.2 MiB）；工作区生成自己的 `package-lock.json` |
| 构建 | exit 0，3,955 ms；`dist/` 11 个文件；草稿标题生效；预览校验通过（8 个引用资源 200、`/sf-draft.txt` 200、缺失 404） |
| 站点源文件 / `node_modules` diff | 均 0 新增 / 0 删除 / 0 修改 / 0 mtime 变化 |
| 与就地构建对比 | `dist/` 11 个文件逐文件 sha256 全同 |

#### 3.2.4 缺依赖与悬挂 junction 行为

| 场景 | 结果 |
| :--- | :--- |
| 工作区无 `node_modules` 直接 `npm run build` | exit 1，497 ms；stdout `> phase0-site@0.1.0 build` / `> astro build`；stderr `'astro' 不是内部或外部命令，也不是可运行的程序或批处理文件。` |
| `workspace/node_modules` 为指向不存在目标的悬挂 junction | `fs.symlinkSync(..., 'junction')` **仍成功创建**（`isSymlink=true`，目标不存在）；随后构建 exit 1，471 ms，同样报 `'astro' 不是内部或外部命令…` |

> 实现对 T5 的启示：不能只靠构建失败来发现依赖缺失；预览任务开始前应检查 `node_modules` 存在、目标可解析、关键 `.bin`/包可读，否则直接给出明确提示（引导 T5-B 安装或回 SiteForge 安装）。创建 junction 后也应校验目标存在。

#### 3.2.5 就地构建对比与最终完整性

- `official/` 就地构建 exit 0，3,845 ms，`dist/` 11 个文件。
- 三种工作区模式与就地构建的 `dist/` 文件清单与 sha256 **全部一致**（`shallowVsOfficial`、`singleVsOfficial`、`t5bVsOfficial` 均 `identical: true`）。
- 所有用例结束后最终站点快照：源文件 diff 0/0/0，`node_modules` diff 0/0/0，无 `dist/` 目录；临时目录已删除（`cleanup.removed=true`）。

### 3.3 实验 B 结论与限制

- **T4 隔离工作区构建可行**：真实内置 Astro 模板可在隔离副本中完成依赖解析、构建、草稿叠加与预览访问；产物与同输入就地构建逐字节一致；正式站点源文件与 lockfile 全程零写入。
- **设计修正**：
  1. 推荐默认 **T5-B**：每个站点工作区持有自己的真实 `node_modules`，工作区安装依赖（不写站点任何文件；本次热缓存 5.6s，真实网络/缓存冷启动会更慢，UI 必须提示并可取消）。
  2. 若站点已有 `node_modules` 且希望复用，必须使用**浅 junction 农场**（实测 246 个顶层 entry / 130ms，站点 `node_modules` 零写入、构建成功），不得使用单个 `node_modules -> ...` junction；实现需跳过缓存目录（`.astro/.vite/.cache`）并在依赖升级后重建链接。
  3. 同步算法排除工作区缓存：`workspace/.astro`、`workspace/node_modules/.astro`、`workspace/node_modules/.vite`、`workspace/dist`、`workspace/package-lock.json`（T5-B 生成）不应回写站点或混入站点源清单；删除/重建工作区时一并清理。
  4. 依赖预检：开始构建前验证 `node_modules` 可用（含悬挂 junction 检测）；T5-B 安装失败时保留工作区以便重试，不影响站点。
  5. lockfile：预览构建本身不改站点 `package-lock.json`（所有模式实测 diff 为 0）；T5-B 安装只改工作区自己的 lockfile。
- **限制**：只在 Windows 11 + Node 22.23.4 + npm 10.9.9 + Astro 5.18.2（本地 npm 缓存、`--ignore-scripts`）下验证内置模板；未验证网络安装、最新 Astro 5.x/6/7、Node 18、`sharp` 等需要安装脚本的依赖、VitePress/Hugo/Hexo 等其他框架、依赖 `.git` 或硬编码绝对路径的站点、含符号链接的站点 `node_modules`、超大站点与磁盘/杀毒软件干扰；`.git` 按设计不复制。T5-A（在站点目录安装）未做实验且与 NFR-DATA-01/07 的口径冲突仍成立。

---

## 4. 实验 C（可选）：PWA 缓存策略与模板标记契约最小样例

### 4.1 C1：Service Worker 缓存策略（Chrome 158 / Edge 159）

模型见 [fixtures/pwa/](fixtures/pwa/) 与 [sw.js](fixtures/pwa/public/sw.js)：入口 `/` 每次响应注入随机令牌；SW 根作用域；导航 `/` 与 `/index.html` network-first 且不写缓存、失败回退 `/page-editor/offline.html`；`/api/*`、`/preview/*` 不拦截；静态资源 network-first 成功即缓存；离线壳无令牌且仅静态脚本。

| 检查 | Chrome 158 | Edge 159 |
| :--- | :--- | :--- |
| SW 已控制页面 | ✅ | ✅ |
| 缓存名 / 缓存键 | `sf-phase0-sw-v1`；仅 `/css/app.css`、`/js/app.js`、`/page-editor/editor.js`、`/page-editor/offline.html`、`/page-editor/offline.js` | 同 |
| `/`、`/index.html`、`/api/*`、`/preview/*` 进入缓存 | 否 | 否 |
| 缓存内容包含当前令牌 | 否（`tokenFoundInCache: false`） | 否 |
| `caches.match('/')`、`caches.match('/index.html')`、`caches.match('/api/health')` | 均未命中 | 均未命中 |
| 在线重新导航 | 令牌 `TOKEN_2_…` → `TOKEN_3_…` 轮换，缓存仍干净 | 同（`TOKEN_2_…` → `TOKEN_3_…`） |
| 服务不可达（关闭本地服务）后 reload | 返回离线壳：标题 `离线 · SiteForge 页面编辑器`，`hasTokenMeta=false`，`offlineMarker=true`，`pathname=/` | 同 |
| 服务端请求日志 | `/api/health`、`/preview/site/index.html` 被请求但未缓存；`/sw.js` 正常获取 | 同 |

> 结论：最小模型验证了 NFR-OFF-04 的缓存策略方向（入口不缓存、无令牌离线壳、API/预览不缓存、令牌不入缓存、离线回退可用）。仍属简化 fixture，不是最终 `public/sw.js`：真实实现的 precache 清单完整性校验、SW 更新、IndexedDB 离线编辑、重连恢复、401 处理、多标签页等未验证。另：CDP 的离线网络模拟对 Service Worker 的 `fetch` 不稳定，本次离线用「关闭本地服务」模拟服务不可达；真实断网行为需在实现阶段 E2E 补测。

### 4.2 C2：模板标记契约最小样例（真实 Astro 构建）

在真实内置模板的 `index.astro` 上添加 5 处标记：`section.hero` → `data-sf-block="hero" data-sf-block-type="hero"`、`h1` → `data-sf-bind="title"`、`.tag-cloud`（位于 `{tags.length > 0 && (...)}` 表达式内）→ `data-sf-block="tag-cloud"`、`.section-head` → `data-sf-block="section-head"`、`.post-list`（位于三元表达式内）→ `data-sf-block="post-list"`。变体：`v1`（未标记）、`v2-marked`（仅属性）、`v2-hidden`（再加 `src/styles/sf-custom.css` 的 `[data-sf-block][hidden]{display:none!important}` 并在 `Base.astro` 引入）。

| 检查 | 结果 |
| :--- | :--- |
| 构建（Astro 5.18.2） | v1 4,274ms / v2-marked 3,839ms / v2-hidden 4,079ms，均 exit 0；离线安装 7,946ms |
| 标记保留在 `dist/index.html` | hero / tag-cloud / section-head / post-list / title 各 1 处 |
| 结构等价 | 剥离 `data-sf-*` 属性后，v2-marked `index.html` 与 v1 **逐字节一致**（均 2,972 B；v2 原始 3,217 B） |
| 表达式内动态区块 | 标签链接 2/2、文章行 1/1，与 v1 相同（标记在 `{...}` 表达式内仍正常输出） |
| `sf-custom.css` 进入构建 CSS | ✅ 打包进 `about.3cvEIaCm.css`，含 `[data-sf-block][hidden]` 与 `display:none!important` |
| 浏览器验证（Chrome 158 加载 `v2-hidden/dist`） | `.section-head` `flex → none → flex`；`.post-list` `grid → none → grid`；页面含 4 个 `data-sf-block` |

> 结论：标记契约「只加属性、不改结构、Astro 保留、表达式区块可标记」在最小样例上成立；B-03 的隐藏修复用真实构建产物 + 真实 CSS 验证有效。限制：仅覆盖首页 5 处标记；未覆盖文章详情/关于/404/列表/标签页、`data-sf-field`/`data-sf-image`/`data-sf-slot`/`data-sf-required`、调序/复制/删除/显隐表达式区块的操作矩阵、模板 v2 全量渲染等价（A-12/A-06 完整验证仍待实现阶段）。

---

## 5. 对 T1/T4/T5-B 等决策的影响与文档回填建议

| 决策 / 章节 | 建议 |
| :--- | :--- |
| **T1** | 维持「原生 ESM、无打包、零第三方运行时库」。Phase 0 的 fixture/runner 也只依赖 Node 内置能力，未引入新依赖；Playwright 仍只作为后续 devDependency。 |
| **T4 预览构建隔离** | 维持「隔离工作区副本构建、不写正式源文件、产物经新路由同 `/preview` sandbox」。需在技术方案 §5.2 写明：① `workspace/node_modules` 禁止单个 junction，推荐 T5-B 独立 `node_modules`；若复用站点依赖，使用浅 junction 农场（顶层目录逐项 junction，跳过 `.astro/.vite/.cache`）并校验目标存在；② 工作区缓存目录（`.astro`、`node_modules/.astro`、`node_modules/.vite`、`dist`、工作区 lockfile）不得回写站点或进入源同步清单；③ 依赖预检（缺失/悬挂 junction 时在启动构建前失败并提示）；④ 构建输出与就地构建一致（内置模板已验证）；⑤ 新增安全/隔离回归：站点源文件、lockfile、`node_modules` 快照 diff 断言为零（或按模式明确断言）。 |
| **T5 依赖安装位置** | **推荐默认 T5-B**（工作区内独立安装），与「不写站点」硬约束一致；T5-B 实测可行（热缓存 5.6s、~138.6MB、可复用工作区）。若站点已有 `node_modules` 且需节省时间/磁盘，可用浅农场复用（130ms 挂载、站点零写入），作为 T5-B 的优化而非 T5-A；若 v0.2 已定稿为「T5-B 且不 junction 复用站点依赖」，浅农场结果仅记为未来可选优化，不改变定稿。T5-A 仍不推荐（本次未验证，且与 NFR-DATA 冲突）。UI 需提示首次安装耗时与磁盘占用。 |
| **A-01 / A-02（§9.6）** | 状态改为「已验证（Chrome 158 / Edge 159）」；注明 Firefox 未验证。要求壳页 CSP 同时下发 HTTP 头（`canvas.html` 路由）与 meta；清洗白名单剔除 `<meta>/<base>/<link>/<script>/<iframe>/<object>/<embed>/<form>/<style>`、事件属性、`javascript:`、`href`；禁止 `document.write` 替换文档；覆盖层需在滚动/缩放时重算；链接点击必须 `preventDefault`。 |
| **A-03 / A-04（§9.6）** | A-03 改为「浅农场/T5-B 已验证；单 junction 缓存写入站点 node_modules（14 条目）——不采用」；A-04 改为「内置 Astro 模板工作区构建已验证，产物与就地构建逐字节一致」。 |
| **A-06 / A-12（§9.6）** | 标注「最小样例已验证（首页 5 处标记、结构等价、隐藏规则生效）；全页面/全字段/动态区块操作矩阵仍未验证，需在 Phase 2 模板 v2 实现时逐页验证」。 |
| **B-03 修复** | 将 `[data-sf-block][hidden]{display:none!important}` 固化在模板 v2 的 `sf-custom.css` 托管段（或 `global.css`），并用真实构建 + 浏览器断言（`.section-head`/`.post-list` 等 `display:flex/grid` 区块）；画布也需加载同一规则（已在 T3 验证）。 |
| **B-06 / NFR-DATA-01/07** | T5-B 使预览构建对站点零写入（源文件、lockfile、`node_modules` 均 0 diff），无需为「依赖准备」开例外；T5-B 安装只影响数据目录内工作区。 |
| **T7 / NFR-OFF-04** | 最小 SW 模型验证缓存策略可行；实现阶段按该策略落地并补真实 E2E（断网、重连、IndexedDB 草稿、多标签页）；E2E 断言缓存键不含 `/`、`/index.html`、`/api`、`/preview` 且缓存文本不含令牌。 |
| **测试策略（§8.6）** | 建议新增：① 画布沙箱单测/E2E（Chrome/Edge/Firefox，含注入样本、CSP violation 与零远程请求断言、同框链接/表单/iframe 阻断）；② 工作区隔离测试（真实模板或假构建 fixture：站点源文件 + lockfile + node_modules 零写入、浅农场挂载、缺依赖预检、悬挂 junction、草稿覆盖与增量同步）；③ 隐藏规则真实构建断言；④ SW 缓存键/令牌断言；⑤ 产物可预览（沙箱 CSP 头、资源 200、缺失 404）。 |
| **需求 / 验收** | AC 可把「预览构建不写站点」明确为「源文件、lockfile、node_modules 均不被写入」，并注明依赖准备在数据目录工作区进行（T5-B）；PWA 验收保留「入口注入页/令牌不进缓存、离线壳无令牌」。 |

---

## 6. 未验证事项与残余风险

1. **Firefox**：环境未安装，A/B/C 均未在 Firefox 实测（P1 浏览器；建议实现阶段合并前用 Playwright Firefox 或本机 Firefox 复跑 canvas fixture 与核心 E2E）。
2. **Safari / 移动端**：不在支持矩阵，未测。
3. **真实网络安装**：B/C2 的 `npm install --offline` 依赖本机 npm 缓存（Astro 5.18.2）；未验证真实联网安装、registry 故障、镜像/代理、CI 环境；T5-B 在冷环境下的耗时与失败恢复待实现阶段验证。
4. **Astro 版本**：仅 5.18.2；模板 `^5.0.0` 在联网环境可能解析到更高 5.x，需在 CI 验证；`--ignore-scripts` 下未覆盖需要安装脚本的依赖（如 `sharp` 图片优化）。
5. **其他框架/项目**：VitePress/Hugo/Hexo/Gatsby/静态项目、依赖 `.git`、硬编码绝对路径、自定义 `outDir`/`base` 的项目未测；`buildCmd` 为任意 shell 命令时的行为未测。
6. **完整标记契约**：仅首页最小样例；全部页面、`data-sf-field`/`data-sf-image`/`data-sf-slot`/`data-sf-required`、表达式内区块操作矩阵、模板包应用与回滚未由本 Phase 0 验证（A-12 仍待 Phase 2）。
7. **PWA 真实实现**：fixture SW 为简化模型，未验证 precache 清单完整性 CI、SW 更新、IndexedDB 离线编辑、断网重连、多标签页；离线测试用关闭服务模拟（非真实断网）。
8. **T5-A**：未做实验（与 NFR-DATA 冲突，仍不推荐）。
9. **浏览器行为差异**：T6 meta refresh 在 Chrome 158/Edge 159 未触发导航，但 Firefox 可能有差异；T7 `document.write` 后 CSP 保留行为为 Chromium 实测，不代表规范或 Firefox 行为，因此实现要求写入已有文档而非依赖该行为。
10. **大规模/异常场景**：超大站点同步耗时、磁盘满/断电时工作区恢复、杀毒软件锁定文件、OneDrive/网络盘、Windows 长路径/中文路径（本次模板含中文标签路径，构建/预览 200 通过）等未测。

---

## 7. 复现方式与资产索引

所有命令在仓库根目录执行；细节见 [fixtures/README.md](fixtures/README.md)。

> **说明**：原始本地验证结果（canvas / workspace / pwa / contract 四组 JSON）包含运行机器的本地环境信息，**不随公开仓库发布**；下面的复现命令把结果写到本地输出目录 `docs/page-editor/phase0/evidence/`（该目录已被 `.gitignore` 排除，生成文件仅用于本机核对）。报告正文保留了关键实测摘要，随仓库发布的资产为可复现的 fixtures。

```bash
# A. 画布沙箱（Chrome + Edge；约 25s）
node docs/page-editor/phase0/fixtures/canvas/run-cdp.mjs \
  --out docs/page-editor/phase0/evidence/canvas-cdp-results.json

# B. 隔离工作区真实 Astro 构建（需本机 npm 缓存有 astro 5.x；约 45s）
node docs/page-editor/phase0/fixtures/workspace/run-workspace-experiment.mjs \
  --out docs/page-editor/phase0/evidence/workspace-results.json

# C1. PWA 缓存策略（Chrome + Edge）
node docs/page-editor/phase0/fixtures/pwa/run-pwa.mjs \
  --out docs/page-editor/phase0/evidence/pwa-results.json

# C2. 模板标记契约最小样例（需本机 npm 缓存有 astro 5.x）
node docs/page-editor/phase0/fixtures/contract/run-contract-experiment.mjs \
  --out docs/page-editor/phase0/evidence/contract-results.json
```

| 资产 | 内容 |
| :--- | :--- |
| [fixtures/canvas/](fixtures/canvas/) | 画布沙箱 fixture（`server.mjs`、`public/`、`run-cdp.mjs`） |
| [fixtures/workspace/](fixtures/workspace/) | 隔离工作区真实构建 fixture（`run-workspace-experiment.mjs`） |
| [fixtures/pwa/](fixtures/pwa/) | PWA 最小模型（`server.mjs`、`public/`、`run-pwa.mjs`） |
| [fixtures/contract/](fixtures/contract/) | 模板标记契约最小样例（`run-contract-experiment.mjs`） |

原始本地验证结果（不随公开仓库发布）的记录范围：canvas 组为 Chrome 158 / Edge 159 的 T1–T9 结果、CSP violation、服务器请求日志与远端命中；workspace 组为站点基线、浅农场/单 junction/T5-B 三模式、缺依赖、悬挂 junction、就地构建对比、预览校验与清理记录；pwa 组为 Chrome/Edge 的 SW 缓存键、令牌轮换、离线壳与服务器日志；contract 组为 v1/v2-marked/v2-hidden 构建、HTML 对比、打包 CSS 与无头 Chrome 隐藏规则结果。这些汇总已体现在上文各节。

---

## 8. 清理与合规声明

- 仅新增 `docs/page-editor/phase0/` 下的文件；未修改 `server.mjs`、`src/`、`public/`、`package.json`、`tests/`、现有 `docs/` 交付物或任何工作区外用户数据。
- 实验 B/C2 的模板站点、依赖安装、工作区、就地构建对比均在系统临时目录内完成，并在结束时删除（脚本记录 `cleanup.removed=true`）；实验 A/C1 的 fixture 服务器只在运行期间监听 `127.0.0.1` 随机端口，浏览器使用临时 profile 目录，结束后关闭并删除；临时后台服务进程已终止并确认端口释放。
- 原始本地验证结果（4 份 JSON）不随公开仓库发布：记录包含运行机器的本地环境信息。公开仓库仅保留汇总后的验证结论与可复现 fixtures。
