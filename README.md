# SiteForge · 织站工坊

> 本地优先的静态博客建站与部署工作台。写内容、构建、上传服务器、发布 GitHub Pages，都在一个窗口里完成。

SiteForge 把「个人 Astro 网站搭建及部署指南」里的三条部署路线做成了独立功能，并把原本绑定单个站点的本地编辑器改造成通用工具：

- **任意静态项目**：Astro、Hexo、Hugo、VitePress、Vite、普通 HTML 目录都能导入；自动识别文章目录、构建命令与产物目录。
- **三条部署路线**：本地构建 → 直连服务器（多服务器）、本地构建 → GitHub Pages、Actions 构建 → 服务器。
- **登录可选**：不登录 GitHub 也能完整使用「本地构建 + 直连服务器」；登录后解锁 Pages 与 Actions。
- **零运行时依赖**：只需要 Node.js，不需要安装任何 npm 包即可启动工具本身。

![SiteForge 工作台](docs/images/dashboard.png)

---

## 快速开始

### 环境要求

- **Node.js ≥ 18.17**（推荐 20 LTS 或 22 LTS）
- Windows 10+ / macOS / Linux
- SSH 部署需要系统自带 `ssh`（Windows 10+ 已内置 OpenSSH Client）
- 构建站点需要对应项目的包管理器与依赖（首次构建时工具会提示安装）

### 启动

**Windows**：双击 `启动织站.bat`。第一次可以再双击 `创建桌面快捷方式.bat` 在桌面生成快捷方式。

**macOS / Linux**：

```sh
sh start.sh
# 或者
node server.mjs
```

启动后浏览器会自动打开 `http://127.0.0.1:4517/`。如果默认端口被占用，工具会自动尝试后面的端口；检测到已经有一个 SiteForge 在运行时会直接打开它。

> 工作期间请保持命令行窗口开启。关闭窗口即停止服务。

### 第一次使用

1. 点击「创建第一个站点」，选择一个目录（必须为空），工具会写入一套可独立运行的 Astro 博客模板；
2. 或者点击「导入已有项目」，指向现有的 Astro / Hexo / Hugo / VitePress 项目目录；
3. 去「内容」写文章，去「素材」传图片；
4. 去「部署」选择一条路线。首次构建会自动执行依赖安装（`npm install` / `pnpm install` 等）；
5. 想解锁 GitHub Pages / Actions，去「连接与设置」连接 GitHub。

---

## 功能

### 内容编辑

- Markdown 编辑器：标题、摘要、日期、标签、分类、置顶、草稿、封面、slug、更新时间；
- 实时预览：与站点构建使用同一套 Markdown 语义（服务端渲染），支持代码块、表格、图片；
- 拖拽 / 粘贴图片自动上传到站点素材目录，并插入 Markdown；
- 识别常见 frontmatter 字段（`pubDate` / `date`、`modified` / `updated` 等），**未识别的字段原样保留**；
- 目前只安全改写 YAML frontmatter；TOML（`+++`）文件会标记为「只读」，避免破坏原有格式；
- 文章列表支持搜索、按已发布 / 草稿 / 置顶过滤；
- `Ctrl + S` 保存；离开页面前会提示未保存修改。

![内容编辑器](docs/images/editor.png)

### 素材库

- 拖拽或选择图片上传，单张上限 15MB，支持 png / jpg / gif / webp / svg / avif；
- 一键复制 Markdown 或图片 URL；
- 删除前二次确认；
- 默认写入 `public/img`，可在站点设置中修改。

### 站点与构建

- 自动识别项目类型、包管理器、构建命令、文章目录、产物目录；
- 支持 npm / pnpm / yarn / bun；
- 首次构建自动安装依赖，之后跳过；
- 构建日志实时输出；构建完成可本地预览或下载 zip；
- 纯静态项目可以完全跳过构建，直接使用现有产物目录。

### 多服务器管理

- 添加任意多台 Linux 服务器；
- 支持三种认证：本地密钥文件、粘贴私钥内容、SSH Agent；
- 连接测试会检查操作系统、可写性、rsync、tar、磁盘空间；
- 部署时自动上传 tar 包到临时目录，服务器端备份后用 `rsync --delete`（或 `cp`）替换站点目录；
- 每台服务器保留最近 5 次备份（可配置；路线三的工作流同样读取该设置），支持一键回滚；
- 可选部署后命令（例如修权限、重载 Nginx）；
- 部署后如果配置了站点 URL，会自动检查 HTTP 状态。

### GitHub 集成

- **设备码登录**：填写一次 OAuth App Client ID，之后浏览器输入验证码即可；
- **访问令牌登录**：适合已有 PAT 的用户；
- 自动创建仓库（Pages 需要公开仓库）、按需创建 `gh-pages` 分支；
- 通过 Git Data API 增量推送，只上传变化的文件，不依赖本地 git；
- **GitHub Pages**：自动适配 `site` / `base`、写 `CNAME`、开启 Pages、轮询构建状态并返回访问地址；只有 Pages 构建完成（`built`）且站点访问检查通过才记为成功，构建超时未完成或访问校验未通过记为 `pending`，构建出错（`errored`）记为失败；
- **Actions**：生成多服务器部署工作流、自动写入 5 类仓库 Secrets（使用 libsodium sealed box 加密）、推送源码、触发并等待运行结果。

---

## 页面编辑器

SiteForge 内置页面编辑器：在本地工作台里直接编辑站点源码与区块，并在隔离工作区中做真实构建预览。运行 SiteForge 与页面编辑器**仍无需 `npm install`**（Node.js ≥ 18.17；后端零运行时依赖、前端原生 ESM 无打包）。需求与技术设计见 [需求确认单 v0.2](docs/page-editor/requirements.md) 与 [技术方案 v0.2](docs/page-editor/technical-options.md)，关键假设的验证过程与结论见 [Phase 0 验证报告](docs/page-editor/phase0/validation-report.md)。

### 入口与支持层级

- **入口**：SiteForge 侧栏「页面编辑器」，或直接打开 `http://127.0.0.1:4517/#/page-editor`（进入路由后才懒加载编辑器资源）。
- **支持层级**：
  - **L1**（模板 v2 且满足 `sf-contract@1` 契约）：完整编辑体验（字段/属性面板、区块可视化、画布与源码双向同步、快照/预览/模板等）；
  - **L1-old / L2a / L2b**：源码 / CSS 降级编辑（L1-old、L2b 不提供区块可视化；L2a 中带 `sf-contract@1` 且满足契约条件的文件仍可区块可视化）；
  - **L3**：只读模式，仅展示说明与页面/布局清单，不写入站点文件；
  - **L4**：不支持，仅展示只读信息。

### 核心能力

- **可视化 / 源码编辑**：结构大纲、字段与属性面板、源码标签页；`.astro` frontmatter 在界面只读、保存时逐字节校验；非法内容不会写入磁盘；HTML 源码为唯一事实源。
- **区块操作**：L1 页面可选中区块并上移/下移/复制/删除/显隐/插入常用区块；操作按钮可键盘聚焦/触发，支持撤销/重做与保存快捷键；完整可访问性（axe/对比度）审计尚未进行（见已知限制）。
- **整站主题令牌**：编辑 `src/styles/global.css` 的浅色 `:root` 与深色主题令牌，整站生效（不提供页面级主题覆盖）。
- **草稿与离开保护**：编辑内容自动保存到本机 IndexedDB 草稿，刷新/重开可恢复或丢弃；未保存时离开会提示；保存失败或冲突时保留本地修改与草稿。
- **冲突处理**：保存时检测外部改动——磁盘已在编辑期间被外部修改时，保存请求返回 409 并提示冲突（保存前另有外部变更横幅）；提供多文件 diff 与处理路径（采用磁盘版本、确认后覆盖、保留本地草稿并暂缓保存、源码手动合并）；站点写锁心跳/过期/接管及多标签只读提示。
- **快照历史与回滚**：每次**有内容变化**的保存创建快照（内容无变化的保存不创建新快照，界面会提示），可查看变更摘要/diff、回滚与删除历史快照。
- **隔离工作区真实预览**：预览构建在 `~/.siteforge/page-editor/` 下的独立工作区进行，不修改站点目录；缺依赖明确报错（不静默安装到站点）；预览面板展示五阶段进度/日志/状态/耗时，支持取消、打开与复制地址；产物经 `/page-editor-preview/<siteId>/<previewId>/` 只读沙箱提供（CSP sandbox）；预览/素材路由（含无 `public/static` 目录站点回落站点根、预览 referer 与预览产物）拒绝 `package.json` 与 `package-lock.json`/`npm-shrinkwrap.json`/`pnpm-lock.yaml`/`yarn.lock`/`bun.lock`/`bun.lockb` 等元文件，不泄露其内容。
- **模板库**：4 套内置模板、本地模板包导入预检、沙箱预览、plan → 确认应用 → 回滚；模板应用会替换页面中 `data-sf-replaceable` 标记区块，并在 `scope=site` 时写入受管主题/令牌文件（`src/styles/global.css`、`src/styles/sf-custom.css` 等，受限 CSS、无外链/脚本），不改受保护区块与 frontmatter，应用前创建快照可回滚；仅 **L1 与满足契约条件的 L2a** 可应用模板，L1-old / L2a 无契约 / L2b / L3 / L4 的模板列表全部标记不兼容，plan/apply 返回 403 `TEMPLATE_LEVEL_UNSUPPORTED` 且零写入（前端禁用应用按钮）。
- **PWA / 离线壳**：进入编辑器后按需注册根作用域 Service Worker 并动态注入 manifest；离线时提供无令牌离线壳（最近离线页面、缓存源码编辑、IndexedDB 草稿、自动保存与离开保护、重连提示）；离线只写本机草稿、不写磁盘、不排队保存/真实预览/模板应用；重连后需重新载入获取新会话令牌，显式恢复草稿并保存。

### 使用方式与数据目录

1. 按上文「快速开始」启动 SiteForge（`node server.mjs`、Windows 双击 `启动织站.bat`，或 macOS/Linux 运行 `sh start.sh`）；
2. 从侧栏进入「页面编辑器」（需先有至少一个 SiteForge 站点）；
3. 选择页面进入编辑工作区；保存只会写入站点源码，内容有变化时创建快照；不会自动构建或部署（构建/部署仍在「部署」页按原流程进行）。

- 页面编辑器服务端数据位于 SiteForge 数据目录下的 `~/.siteforge/page-editor/`（Windows：`C:\Users\<你>\.siteforge\page-editor\`），包括站点快照、预览工作区/依赖/预览产物等；草稿保存在浏览器 IndexedDB；离线壳与缓存不含会话令牌。
- 运行 SiteForge 与页面编辑器仍无需 `npm install`。

### 验证命令

```sh
npm test          # Node 原生测试（当前 435/435 通过）
npm run verify    # 本地一键校验：测试 → SW 预缓存清单 → 包体预算 → 可选 E2E 钩子
npm run perf      # 编辑器前端 gzip 包体测量（T10 预算；加 --json 输出 JSON）
```

- 实测环境（Windows / Node v22.23.4）：`npm test` **435/435**（约 12–14 s）；`npm run verify -- --skip-e2e` 通过 3 项 / 跳过 1 项（约 13 s，随机器负载波动）；`npm run perf` 初始加载集 **24.86 KB**（5 文件，≤120 KB 目标）、全部编辑器 JS+CSS **188.12 KB**（19 文件，≤300 KB 硬上限）。
- `npm run verify` 的 E2E 钩子当前因未安装 Playwright/axe（且无 `tests/e2e`）会显示 `skipped（本地未安装 Playwright），Phase 6 最终接入` 并跳过，不联网安装、不视为失败；Phase 0 的历史真实浏览器验证记录见 [Phase 0 验证报告](docs/page-editor/phase0/validation-report.md)。

### 持续集成与已知限制

- **持续集成与校验**：项目不依赖云端 CI；`npm run verify` 作为 NFR-QA-03 的本地一键校验入口，不联网、不安装依赖。
- **已知限制**：
  - 尚未接入 Playwright E2E 与 axe（当前**未安装**、无 `devDependencies`；将来仅允许作为 devDependencies），`npm run verify` 的 E2E 钩子 skipped；Firefox、Safari/移动端与 Node 18 实跑未验证；真实 Astro 全链路构建与联网/冷缓存依赖安装仍需在用户环境或 Phase 6 最终验证。
  - 离线壳仅支持缓存源码编辑与 IndexedDB 草稿（不含可视化/字段/CSS/主题令牌编辑），离线不排队保存/预览/模板应用，重连需重新载入获取新令牌并显式恢复/保存；离线壳多标签未传 `expectedRev`，并发保存可能后写覆盖先写。
  - 验收边界（AC-05 / AC-10 / AC-19）：真实 Astro 全链路构建与联网/冷缓存依赖安装未实测（AC-05 的模板应用后构建使用本地 fixture 构建脚本）；构建/预览超时由既有 `src/build.mjs` 构建 20 分钟（`BUILD_TIMEOUT`）与依赖安装 10 分钟（`INSTALL_TIMEOUT`，预览端 `INSTALL_TIMEOUT_MS`）终止并记日志，未在验收中注入长耗时实测（AC-10）；`npm test` 435/435 通过且无 `dependencies`/`devDependencies`，但 Playwright/axe 未安装、E2E skipped（AC-19 将来仅允许 devDependencies）。
  - 包体：初始 24.86 KB 低于 120 KB 软目标；全部编辑器 JS+CSS 188.12 KB 已超过 120 KB 软目标量级、仍低于 300 KB 硬上限（T10 的 120 KB 目标针对初始加载）；后续引入 CodeMirror 等需按 T10 重裁。
  - 维护规则：precache 文件内容变化必须让 `sw.js` 字节变化（`CACHE_VERSION` 当前 v1）；删除/替换 precache 条目须递增 `CACHE_VERSION` 并同步校验脚本/测试；IDB 旧标签阻塞提示、离线壳 `expectedRev` 等属非阻断后置项。
  - 关键回归保障：模板层级能力强制（仅 L1 与满足契约条件的 L2a 可应用模板，其余层级返回 403 `TEMPLATE_LEVEL_UNSUPPORTED` 且零写入）与预览元文件拦截（`package.json` 及各类 lockfile 不经预览/素材路由泄露）均已实现并纳入自动化回归测试。

---

## 三条部署路线

| 路线 | 构建位置 | 是否需要服务器 | 是否需要 GitHub | 适合场景 |
| :--- | :--- | :--- | :--- | :--- |
| 本地构建 + 直连服务器 | 你的电脑 | 需要 | 不需要 | 首次上线、低频更新、完全掌控 |
| 本地构建 + GitHub Pages | 你的电脑 | 不需要 | 需要 | 零成本博客、作品集、文档 |
| Actions 构建 + 服务器 | GitHub 云端 | 需要 | 需要 | 长期维护、更新频繁、自动发布 |

三条路线共用同一份内容与构建配置，可以随时切换。Pages 路线在构建前临时写入 `base`，构建完成后会自动恢复本地配置，不会影响之后的服务器部署；如果恢复本地配置失败，任务会明确报错并中止后续推送与成功记录（若构建本身也失败，保留原构建错误），避免本地残留 Pages 的 `site` / `base`。

### 服务器准备（路线一 / 三）

```sh
# 1. 本机生成部署专用密钥（无密码，不与个人密钥混用）
ssh-keygen -t ed25519 -f deploy_key -N "" -C "siteforge-deploy"

# 2. 把公钥追加到服务器
#    在服务器上执行：
echo "ssh-ed25519 AAAA... siteforge-deploy" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys

# 3. 让部署用户拥有站点目录写权限
sudo chown -R <部署用户>:<部署用户> <站点根目录>
```

Nginx 站点建议确认以下配置（宝塔面板：站点设置 → 配置文件）：

```nginx
location / {
    try_files $uri $uri/ $uri/index.html =404;
}

error_page 404 /404.html;

location /_astro/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
}
```

安全组放行 SSH 端口（默认 22）、80 与 443。未备案域名访问大陆服务器可能被拦截，请先完成 ICP 备案。

### GitHub 登录准备

设备码登录需要一个 OAuth App（只需创建一次）：

1. 打开 GitHub **Settings → Developer settings → OAuth Apps → New OAuth App**；
2. Homepage URL 可以填 `http://127.0.0.1:4517`，回调地址留空；
3. 勾选 **Enable Device Flow**；
4. 复制 **Client ID**，填到 SiteForge 的登录/设置页面。

也可以直接用 Personal Access Token：

- 经典 Token：勾选 `repo` 与 `workflow`；
- Fine-grained Token：需要仓库的 **Contents / Actions / Workflows / Pages** 读写权限（创建仓库还需要 Administration 权限）。

Token 只保存在本机数据目录，不会写入站点源码或仓库。

### GitHub Pages 注意事项

- 免费账户只支持 **公开仓库**；
- 普通仓库会部署到 `https://<用户名>.github.io/<仓库名>/`，工具会自动把 `base` 写成 `/仓库名`；
- 仓库名为 `<用户名>.github.io` 时部署在根路径，`base` 为 `/`；
- 自定义域名会写入 `public/CNAME` 并在 GitHub 上设置；
- Pages 首次构建通常需要 30–90 秒；更新后浏览器可能需要强刷。
- 只有 Pages 构建状态为 `built` 且站点地址访问检查通过时，本次部署才记为成功；等待超时仍未构建完成、或构建完成但访问检查未通过时，部署结果与部署历史记为 `pending`（待确认），并分别给出原因提示；构建出错（`errored`）仍记为失败；
- 清空自定义域名输入框后再次发布：仅当站点此前记录过由 SiteForge 管理的自定义域名时，才会在构建前移除 `public/CNAME`，并在启用 Pages 后调用 GitHub Pages API 解除绑定（解除失败只告警、不阻断发布）；从未由 SiteForge 记录过、由你手动维护的 `public/CNAME` 不会被删除；

### Actions 部署说明

- 工作流生成在 `.github/workflows/siteforge-deploy.yml`；
- 每台服务器对应 5 个 Secret：`SF_<序号>_HOST`、`_PORT`、`_USER`、`_KEY`、`_PATH`；
- 工作流使用 `appleboy/scp-action` 上传产物、`appleboy/ssh-action` 在服务器端备份并替换；
- 工作流同时支持 `push` 与 `workflow_dispatch`；
- 服务器认证方式必须是「粘贴私钥」或可读取的密钥文件，Actions 不能使用本机 SSH Agent；
- 工具会优先等待本次推送触发的运行；如果工作流尚未注册，再自动调用 `workflow_dispatch`。

---

## 数据与安全

所有用户数据集中在：

- Windows：`C:\Users\<你>\.siteforge\`
- macOS / Linux：`~/.siteforge/`

```
.siteforge/
├─ config.json      # 站点、服务器、偏好、部署历史（不含密钥）
├─ secrets.json     # GitHub Token、SSH 私钥（类 Unix 0600；Windows 依赖目录 ACL）
├─ logs/            # 工具日志，保留 14 天
├─ keys/            # 部署时临时写出的私钥（用后删除）
└─ cache/
```

安全设计：

- 服务只监听 `127.0.0.1`，外部设备无法访问；
- 每次启动生成随机会话令牌并注入页面，除 `/api/health` 探活接口外所有 `/api/*` 接口校验令牌 + Host/Origin（Host 对全部请求生效；预览 / 素材 / 静态资源不带令牌），写接口强制 JSON；
- 前端永远拿不到 Token / 私钥，只返回「是否已配置」；
- 预览与素材路由带 CSP `sandbox`（HTML / SVG / XML 一律隔离，且不能把工作台标签页导航走）；
- 同步源码到 GitHub 时自动排除 `node_modules`、构建产物、`.env`、`.npmrc`、`.git-credentials`、`*.key`、`*.pem`、`*.ppk`、`id_rsa*`、`.ssh/`、`.aws/`、`secrets/` 等敏感文件（含 `.bak` / `~` / 数字轮转后缀与 `secrets.js` 这类源码凭据文件），并对源码与产物做一次内容级粗筛（GitHub Token / 私钥 / AWS Key）；完整规则见 [docs/安全与数据.md](docs/安全与数据.md)；
- 路线三默认创建**私有仓库**（可取消勾选），避免源码连同配置一起公开；
- Actions Secrets 使用 libsodium sealed box（含 `crypto_box_beforenm` 的 HSalsa20 派生）加密后写入，明文不经过工作流或源码；
- 上传/远程执行使用 `docker://ghcr.io/appleboy/drone-scp` 与 `drone-ssh` 的 `@sha256:…` 镜像摘要钉住真正执行的容器；其余第三方 Action 钉 commit SHA（GitHub 官方 `actions/*` 仍用主版本 tag）；SSH 默认严格校验主机密钥，部署后检查默认校验证书；
- GitHub API 地址只接受 https，且客户端不会向非 https 地址发送 Token；
- 复制任务日志、上报前端异常前会脱敏（私钥 / Token / 密码 / 本机用户目录）。

> 备份建议：把 `~/.siteforge/config.json` 与站点项目一起备份；`secrets.json` 含私钥，请单独妥善保管。

---

## 项目结构

```
siteforge/
├─ server.mjs              # HTTP 服务、路由、静态资源与预览
├─ src/
│  ├─ build.mjs            # 依赖安装、构建、产物检查、zip 打包
│  ├─ deploy.mjs           # 三条部署路线编排
│  ├─ github.mjs           # GitHub REST API 客户端
│  ├─ sealedbox.mjs        # libsodium sealed box（XSalsa20 / Poly1305 / BLAKE2b）
│  ├─ ssh.mjs              # SSH 连接测试、部署、备份回滚
│  ├─ workflow.mjs         # Actions 工作流生成
│  ├─ projects.mjs         # 项目识别、文章、素材、站点信息
│  ├─ frontmatter.mjs      # YAML frontmatter 解析与保留
│  ├─ markdown.mjs         # 编辑器预览渲染
│  ├─ templates.mjs        # 内置 Astro 博客模板
│  ├─ archive.mjs          # tar.gz / zip 写入
│  ├─ jobs.mjs / store.mjs / logger.mjs …
│  └─ …
├─ public/                 # 前端（原生 ES Modules，无构建步骤）
│  ├─ index.html
│  ├─ css/app.css
│  └─ js/{app,core,api,ui,views/…}.js
├─ docs/                   # 使用与部署文档
├─ tests/                  # Node 原生测试
├─ 启动织站.bat
├─ 创建桌面快捷方式.bat
└─ start.sh
```

后端零第三方依赖，仅使用 Node 内置模块；前端无框架、无打包步骤。

---

## 开发

```sh
node server.mjs                 # 启动
SITEFORGE_PORT=4600 node server.mjs   # 指定端口
SITEFORGE_HOME=/tmp/sf node server.mjs # 指定数据目录（测试用）
SITEFORGE_NO_OPEN=1 node server.mjs    # 不自动打开浏览器
SITEFORGE_SSH_STRICT=no node server.mjs    # 回退为「首次连接自动接受主机密钥」
SITEFORGE_INSECURE_TLS=1 node server.mjs   # 部署后检查忽略证书错误（自签证书）
SITEFORGE_GITHUB_SCOPE="public_repo workflow read:user" node server.mjs  # 收窄设备码登录 scope

npm test                        # 运行单元测试（Node 原生 test runner）
```

测试覆盖：frontmatter 往返、Markdown 转义与渲染、tar/zip 归档、sealed box 加密（含 libsodium secretbox 与 `test/default/box.c` 的 `beforenm` 向量、标准流程独立解密）、GitHub 快照差分、工作流生成（含镜像摘要字面量断言）、文章/素材/站点信息读写、Pages 配置快照恢复（含故障注入的恢复失败报告、自定义域名解除与 CNAME 保留、Pages 状态判定）、服务端安全回归（沙箱 / 路径拦截 / https 强制 / 令牌与 Host）、任务日志游标与并发锁、敏感文件与内容扫描、日期字段与时间精度、配置写失败回滚。SSH、部署编排仍无完整集成测试。

---

## 常见问题

| 现象 | 处理 |
| :--- | :--- |
| 首次构建失败 / 找不到依赖 | 确认 Node.js 与包管理器可用；在站点目录手动执行一次 `npm install` 看网络是否正常 |
| 依赖安装很慢 | 切换 npm 镜像，或在本地先安装好依赖再使用工具构建 |
| SSH 连接超时 | 检查安全组是否放行 SSH 端口、端口/IP 是否正确 |
| `Permission denied (publickey)` | 私钥与服务器 `authorized_keys` 不匹配，或私钥内容不完整（必须含 BEGIN/END 行） |
| 部署成功但页面 404 | 检查 Nginx `try_files` 是否包含 `$uri/index.html`；确认产物根层有 `index.html` |
| 部署后访问 403 | 站点目录属主/权限问题：`chown` 给部署用户，目录 755、文件 644 |
| GitHub Pages 样式 404 | 普通仓库必须把 `base` 设为 `/仓库名`；用 SiteForge 部署时勾选自动适配 |
| Actions 提示 workflow 权限不足 | Token 缺少 `workflow` 权限，重新生成并勾选 |
| 页面提示「会话已失效」 | 刷新页面；如果服务重启过，旧页面里的令牌会失效 |
| 端口被占用 | 工具会自动换端口；如果是重复启动，会直接打开已运行实例 |
| 双击 `启动织站.bat` 闪退 / 没反应 | 现在启动窗口会在服务退出时暂停并显示退出码；请检查是否安装 Node.js，或在该目录打开命令行执行 `node server.mjs` 查看报错 |

更多细节见 [使用指南](docs/使用指南.md)、[部署说明](docs/部署说明.md) 与 [安全与数据](docs/安全与数据.md)。

---

## License

MIT
