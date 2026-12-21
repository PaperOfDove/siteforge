# Phase 0 验证 fixture 使用说明

本目录是 [validation-report.md](../validation-report.md) 中实验 A/B/C 的可复现资产。所有脚本只写入系统临时目录（`os.tmpdir()`）并在结束时清理；`--out` 仅写出结果 JSON。不会改动仓库内任何应用代码、依赖、配置或已有文档。原始本地验证结果包含运行机器的环境信息，不随公开仓库发布。

环境前提：

- Windows 10/11 + Node.js ≥ 22（脚本使用 Node 内置 `WebSocket` 与 `fetch`，无第三方依赖）。
- 实验 A/C1/C2 的浏览器 runner 会探测本机 Chrome 与 Edge；也可用 `--exe` 指定其它 Chromium 浏览器。
- 实验 B/C2 需要本机 npm 缓存中存在 `astro@5.x` 及其依赖（`npm install --offline`，不联网）。本次环境缓存为 `astro@5.18.2`。

## A. 编辑态画布沙箱（`canvas/`）

```bash
# 在仓库根目录执行：启动 Chrome + Edge 无头实测并写出证据
node docs/page-editor/phase0/fixtures/canvas/run-cdp.mjs \
  --out docs/page-editor/phase0/evidence/canvas-cdp-results.json

# 只测某一个浏览器 / 指定浏览器可执行文件
node docs/page-editor/phase0/fixtures/canvas/run-cdp.mjs --browser chrome
node docs/page-editor/phase0/fixtures/canvas/run-cdp.mjs --exe "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

也可手动交互检查：`node docs/page-editor/phase0/fixtures/canvas/server.mjs --port 8791`，浏览器打开 `http://127.0.0.1:8791/`，页面下方 `<pre id="report">` 会显示全部结果。

测试项（`public/js/canvas-cases.js`；命名避开 Node 默认测试发现模式 `*-test.js` / `test-*.js`，防止 `npm test` 误执行）：

| 测试 | 内容 |
| :--- | :--- |
| T1 | `sandbox="allow-same-origin"` 同源壳页：父页面能否读取 `contentDocument` / `contentWindow` |
| T2 | 父页面向壳页已有 DOM 写入骨架 HTML + 托管 CSS；本地 `/site-assets`、`/preview` 图片加载 |
| T3 | CSS 令牌、媒体查询随 iframe 宽度变化、`[data-sf-block][hidden]` 覆盖 `display:flex`、悬停标记、选中覆盖层定位 |
| T4 | 父页面在 iframe 文档上事件委托选中区块、更新字面文本与绑定文本 |
| T5 | 原始注入防线：DOM 创建的 `<script>`、内联事件属性、`javascript:`、表单、iframe/object/embed、远程图片/样式/@import；并记录 CSP violation |
| T5b | 无 CSP 对照组：仅靠 sandbox（无 `allow-scripts`）能否阻止脚本、是否仍可加载远程图片 |
| T6 | 同框导航向量：静态/动态 meta refresh、站内链接点击、`target=_top` 顶层导航 |
| T7 | `document.open()/write()` 后 meta/HTTP 头两种 CSP 是否仍生效、sandbox 标记是否保持 |
| T8 | 备选 postMessage 桥（`sandbox="allow-scripts"`，opaque origin）：meta/HTTP 头 `script-src 'self'`、nonce 内联、无 CSP 对照组；握手、渲染、选中、点击转发、远程图片阻断 |
| T9 | `srcdoc` + `sandbox="allow-same-origin"` 在父页 `frame-src 'self'` 下是否可用及 meta CSP 是否生效 |

## B. 隔离工作区真实构建（`workspace/`）

```bash
node docs/page-editor/phase0/fixtures/workspace/run-workspace-experiment.mjs \
  --out docs/page-editor/phase0/evidence/workspace-results.json
```

脚本流程：

1. 从 `src/templates.mjs` 物化内置 `astro-journal` 模板到临时「站点」，执行一次 `npm install --offline --no-audit --no-fund --ignore-scripts`（模拟站点已有依赖的准备步骤），记录源文件与 `node_modules` 基线快照。
2. 复制可构建源文件（排除 `node_modules/dist/.astro/.vite/.git` 等）到隔离工作区，叠加草稿（改 `src/data/site.json` 标题、追加 `src/pages/about.astro` 注释、新增 `public/sf-draft.txt`），在副本执行站点自身 `npm run build`。
3. 对比构建前后站点源文件、`package-lock.json`、`node_modules` 的逐文件 sha256/大小/条目差异；验证草稿进入产物；用静态服务器按 `/preview` 相同 sandbox CSP 提供 `dist/` 并抓取首页、引用资源与草稿新文件。
4. 依次测三种依赖策略：A 浅 junction 农场（工作区 `node_modules/` 真实目录 + 顶层包逐项 junction）；B 单个 `node_modules` junction；C T5-B 工作区内独立离线安装。
5. 测缺依赖构建与悬挂 junction 的行为；最后用「与工作区相同输入的就地构建」对比 `dist/` 逐文件 sha256。

## C1. PWA 缓存策略（`pwa/`）

```bash
node docs/page-editor/phase0/fixtures/pwa/run-pwa.mjs \
  --out docs/page-editor/phase0/evidence/pwa-results.json
```

最小模型：入口 `/` 每次响应注入新令牌（`<meta name="sf-token">`）、根作用域 `sw.js`（入口 network-first 不缓存，离线回退无令牌 `offline.html`；`/api/*` 与 `/preview/*` 不拦截；静态资源 network-first 成功即缓存）、受控后检查 Cache Storage；在线重载验证令牌轮换且缓存仍干净；**关闭服务**后 reload 验证返回无令牌离线壳（CDP 网络模拟对 Service Worker fetch 不稳定，故用服务不可达模拟离线）。

## C2. 模板标记契约最小样例（`contract/`）

```bash
node docs/page-editor/phase0/fixtures/contract/run-contract-experiment.mjs \
  --out docs/page-editor/phase0/evidence/contract-results.json
```

用真实 Astro 构建三个变体：`v1`（未标记）、`v2-marked`（在 `src/pages/index.astro` 的 `hero`/`tag-cloud`/`section-head`/`post-list` 与 `h1` 上加 `data-sf-block`/`data-sf-bind`）、`v2-hidden`（再加 `src/styles/sf-custom.css` 的 `[data-sf-block][hidden]{display:none!important}` 并在 `Base.astro` 引入）。对比 `dist/index.html`、检查标记保留与动态区块渲染、并用无头 Chrome 加载构建产物验证隐藏规则。

## 本地结果输出（不随公开仓库发布）

上述命令默认把结果写到 `docs/page-editor/phase0/evidence/`（脚本会自动创建目录）。该目录已被 `.gitignore` 排除；生成的原始结果包含本机环境信息，不随公开仓库发布，也不应提交。本地核对时可在该目录查看以下文件：

- `canvas-cdp-results.json`：Chrome 158 + Edge 159 的完整 canvas 测试结果与请求日志。
- `workspace-results.json`：隔离工作区三种模式、缺依赖、产物对比与预览校验的完整结果。
- `pwa-results.json`：Chrome/Edge 的 SW 缓存、令牌轮换与离线壳结果。
- `contract-results.json`：标记契约样例的构建与浏览器结果。
