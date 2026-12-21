/**
 * 内置站点模板：开箱即用的 Astro 个人博客。
 * 模板产物不依赖本工具，可单独用 npm 命令开发与构建。
 */

function escapeJson(value) {
  return JSON.stringify(String(value ?? ''));
}

function escapeHtmlText(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export const TEMPLATES = [
  {
    id: 'astro-journal',
    name: 'Astro 个人博客',
    tagline: '纸感排版 · 深色模式 · 标签与 RSS',
    description: '基于 Astro 的静态博客：文章、标签、关于页、RSS 一应俱全，构建产物可直接部署到服务器或 GitHub Pages。',
    stack: 'Astro · Markdown',
    requiresBuild: true,
    accent: '#b45309',
    // 模板 v2：页面/布局带 `<!-- sf-contract:1 -->` 文件标记与 sf-contract@1 标记契约（仅新站点使用；旧站点文件不变）
    templateVersion: 2,
    files: buildJournalTemplate,
  },
];

export function templateById(id) {
  return TEMPLATES.find((t) => t.id === id) || null;
}

export function publicTemplates() {
  return TEMPLATES.map(({ files, ...rest }) => rest);
}

/* ------------------------------------------------------------------ */
/* Astro 个人博客模板                                                  */
/* ------------------------------------------------------------------ */

/**
 * 页面编辑器托管 CSS（模板 v2）：与后端 src/page-editor/managed-css.mjs 的 defaultManagedCss() 逐字节一致。
 * 三个托管段：sf:base（锁定强制隐藏规则）、sf:blocks（区块样式，编辑器维护）、sf:theme（模板主题，整站）。
 */
const SF_CUSTOM_CSS = `/* sf:base:start（锁定：页面编辑器强制规则，保存时由服务端校验/补齐，请勿删除或修改） */
[data-sf-block][hidden] { display: none !important; }
/* sf:base:end */

/* sf:blocks:start（由页面编辑器维护：区块属性 → 规则；按区块全局唯一 ID 归并、稳定排序；可手动编辑但保存时会被规范化） */
/* sf:blocks:end */

/* sf:theme:start（由模板应用写入，整段替换；scope=site 的 theme.css；仅整站） */
/* sf:theme:end */
`;

function buildJournalTemplate(ctx) {
  const {
    title = '我的博客',
    description = '记录想法、作品与日常。',
    author = '站长',
    siteUrl = 'https://example.com',
    slug = 'my-site',
    brand = '纸间',
  } = ctx || {};
  const today = new Date();
  const date = today.toISOString().slice(0, 10);

  const siteJson = {
    title,
    description,
    author,
    brand,
    url: siteUrl,
    nav: [
      { href: '/', label: '首页' },
      { href: '/posts/', label: '文章' },
      { href: '/about/', label: '关于' },
    ],
    footer: `© ${today.getFullYear()} ${author} · 由 Astro 构建`,
    github: '',
    email: '',
    about: [
      `你好，我是 ${author}。`,
      '这里是我的个人站点，用来记录写作、项目与一些长期思考。',
      '你可以通过下方的方式找到我，也欢迎订阅 RSS 持续关注更新。',
    ],
  };

  return {
    'package.json': `${JSON.stringify({
      name: slug.replace(/[^a-z0-9-_]/gi, '-').toLowerCase() || 'my-site',
      type: 'module',
      version: '0.1.0',
      private: true,
      scripts: {
        dev: 'astro dev',
        build: 'astro build',
        preview: 'astro preview',
        astro: 'astro',
      },
      dependencies: {
        // 选择 Astro 5：Node 18.17+ 即可构建，模板使用的 content layer API 在 5/6/7 中通用
        astro: '^5.0.0',
      },
    }, null, 2)}\n`,

    '.gitignore': `node_modules/\ndist/\n.astro/\n.DS_Store\nThumbs.db\n*.log\n`,

    'README.md': `# ${title}

由 [SiteForge · 织站工坊](${siteUrl}) 创建的 Astro 静态博客。

## 本地开发

\`\`\`sh
npm install
npm run dev       # http://localhost:4321
npm run build     # 产物输出到 dist/
npm run preview   # 本地预览构建产物
\`\`\`

## 内容

- 文章：\`src/content/posts/*.md\`
- 站点信息：\`src/data/site.json\`
- 站点地址与子路径：\`src/site.config.mjs\`
- 样式：\`src/styles/global.css\`（主题令牌与基础样式）与 \`src/styles/sf-custom.css\`（页面编辑器托管：区块样式 / 模板主题）
- 页面标记契约：页面与布局中的 \`data-sf-*\` 属性与 \`<!-- sf-contract:1 -->\`（sf-contract@1），供 SiteForge 页面编辑器识别区块/字段

## 部署

构建产物 \`dist/\` 是纯静态文件，可部署到任意静态托管或 Nginx 服务器。
部署到 GitHub Pages 项目页时，把 \`src/site.config.mjs\` 中的 \`BASE_PATH\` 改为 \`/${slug}\`。
`,

    'astro.config.mjs': `import { defineConfig } from 'astro/config';
import { SITE_URL, BASE_PATH } from './src/site.config.mjs';
import remarkBase from './src/lib/remark-base.mjs';

// 站点地址与子路径统一在 src/site.config.mjs 修改；
// 部署到 GitHub Pages 项目页时 BASE_PATH 需要等于 "/仓库名"。
export default defineConfig({
  site: SITE_URL,
  base: BASE_PATH,
  output: 'static',
  markdown: {
    remarkPlugins: [[remarkBase, { base: BASE_PATH }]],
  },
});
`,

    'tsconfig.json': `${JSON.stringify({
      extends: 'astro/tsconfigs/strict',
      include: ['.astro/types.d.ts', '**/*'],
      exclude: ['dist'],
    }, null, 2)}\n`,

    'src/site.config.mjs': `// 站点部署地址：影响 canonical、RSS、Sitemap 等绝对链接
export const SITE_URL = ${escapeJson(siteUrl)};

// 部署在域名根路径时为 '/'；GitHub Pages 项目页需写成 '/仓库名'
export const BASE_PATH = '/';
`,

    'src/data/site.json': `${JSON.stringify(siteJson, null, 2)}\n`,

    'src/content.config.ts': `import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/posts' }),
  schema: z.object({
    title: z.string(),
    description: z.string().default(''),
    pubDate: z.coerce.date(),
    updated: z.coerce.date().optional(),
    categories: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    pinned: z.boolean().default(false),
    draft: z.boolean().default(false),
    cover: z.string().optional(),
  }),
});

export const collections = { posts };
`,

    'src/lib/url.ts': `/** 拼接站点根路径与子路径（GitHub Pages 项目页会设置 BASE_URL） */
export function withBase(path: string): string {
  if (/^https?:\\/\\//i.test(path)) return path;
  const base = import.meta.env.BASE_URL || '/';
  const prefix = base.endsWith('/') ? base.slice(0, -1) : base;
  const suffix = path.startsWith('/') ? path : '/' + path;
  return (prefix + suffix) || '/';
}

export function formatDate(input: Date | string): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

export function readingTime(text: string): string {
  const chars = String(text || '').replace(/\\s/g, '').length;
  return Math.max(1, Math.round(chars / 400)) + ' 分钟';
}
`,

    'src/lib/remark-base.mjs': `/** 给 Markdown 中的站内链接与图片补上 base 前缀，兼容 GitHub Pages 子路径部署 */
function joinBase(base, url) {
  const prefix = !base || base === '/' ? '' : base.replace(/\\/$/, '');
  return prefix + url;
}

function walk(node, base) {
  if (!node || typeof node !== 'object') return;
  if ((node.type === 'link' || node.type === 'image') && typeof node.url === 'string') {
    if (node.url.startsWith('/') && !node.url.startsWith('//')) {
      node.url = joinBase(base, node.url);
    }
  }
  if (Array.isArray(node.children)) for (const child of node.children) walk(child, base);
}

export default function remarkBase(options = {}) {
  const base = options.base || '/';
  return (tree) => walk(tree, base);
}
`,

    'src/layouts/Base.astro': `---
import site from '../data/site.json';
import { withBase } from '../lib/url';
import '../styles/global.css';
import '../styles/sf-custom.css';

interface Props {
  title?: string;
  description?: string;
  article?: boolean;
}

const { title, description, article = false } = Astro.props;
const pageTitle = title ? \`\${title} · \${site.title}\` : site.title;
const pageDescription = description || site.description;
const canonical = new URL(Astro.url.pathname, Astro.site ?? 'https://example.com').href;
const nav = site.nav || [];
---

<!-- sf-contract:1 -->
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{pageTitle}</title>
    <meta name="description" content={pageDescription} />
    <link rel="canonical" href={canonical} />
    <link rel="icon" type="image/svg+xml" href={withBase('/favicon.svg')} />
    <link rel="alternate" type="application/rss+xml" title={site.title + ' RSS'} href={withBase('/rss.xml')} />
    <meta property="og:title" content={pageTitle} />
    <meta property="og:description" content={pageDescription} />
    <meta property="og:type" content={article ? 'article' : 'website'} />
    <meta property="og:url" content={canonical} />
    <script is:inline>
      (function () {
        try {
          var saved = localStorage.getItem('theme');
          var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
          if (dark) document.documentElement.dataset.theme = 'dark';
        } catch (e) {}
      })();
    </script>
  </head>
  <body>
    <div class="paper-grain" aria-hidden="true"></div>
    <header class="site-header" data-sf-block="layout-site-header" data-sf-block-type="site-header" data-sf-required>
      <div class="header-inner">
        <a class="brand" href={withBase('/')}>
          <span class="brand-mark" aria-hidden="true"></span>
          <span data-sf-bind="title">{site.title}</span>
        </a>
        <nav class="site-nav" data-sf-block="layout-site-nav" data-sf-block-type="site-nav" data-sf-required>
          {nav.map((item) => (
            <a
              href={withBase(item.href)}
              class:list={{ active: Astro.url.pathname === withBase(item.href) }}
            >{item.label}</a>
          ))}
          <button class="theme-toggle" type="button" aria-label="切换深色模式" title="切换深色模式">
            <span class="theme-icon"></span>
          </button>
        </nav>
      </div>
    </header>

    <main class="site-main" data-sf-block="layout-main" data-sf-block-type="main" data-sf-required>
      <slot />
    </main>

    <footer class="site-footer" data-sf-block="layout-site-footer" data-sf-block-type="site-footer" data-sf-required>
      <div>
        <p data-sf-bind="footer">{site.footer}</p>
        <p class="footer-links">
          <a href={withBase('/rss.xml')}>RSS</a>
          {site.github && <a href={site.github} target="_blank" rel="noreferrer">GitHub</a>}
          {site.email && <a href={'mailto:' + site.email}>邮件</a>}
        </p>
      </div>
    </footer>

    <script is:inline>
      (function () {
        var btn = document.querySelector('.theme-toggle');
        if (!btn) return;
        btn.addEventListener('click', function () {
          var root = document.documentElement;
          var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
          root.dataset.theme = next;
          localStorage.setItem('theme', next);
        });
      })();
    </script>
  </body>
</html>
`,

    'src/styles/global.css': `:root {
  --bg: #f6f1e7;
  --paper: #fffdf8;
  --ink: #221f1a;
  --muted: #746b5e;
  --faint: #a59a88;
  --line: #e4dacb;
  --line-strong: #d1c3ae;
  --accent: #a34514;
  --accent-soft: #f0ddca;
  --shadow: 0 18px 40px -28px rgba(49, 34, 16, 0.45);
  --serif: "Songti SC", "Noto Serif SC", "Source Han Serif SC", "SimSun", Georgia, serif;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --mono: "JetBrains Mono", "Cascadia Code", Consolas, monospace;
  color-scheme: light;
}

html[data-theme='dark'] {
  --bg: #15130f;
  --paper: #1d1a15;
  --ink: #ece4d7;
  --muted: #a39886;
  --faint: #776d5d;
  --line: #2f2a22;
  --line-strong: #443c31;
  --accent: #e09a5e;
  --accent-soft: #35281c;
  --shadow: 0 20px 44px -26px rgba(0, 0, 0, 0.75);
  color-scheme: dark;
}

* { box-sizing: border-box; }

/* 页面编辑器：区块显隐强制规则（与 sf-custom.css 的 sf:base 一致，模板自身也生效） */
[data-sf-block][hidden] { display: none !important; }

html { scroll-behavior: smooth; }

body {
  margin: 0;
  min-height: 100vh;
  background:
    radial-gradient(1200px 600px at 15% -10%, rgba(163, 69, 20, 0.07), transparent 60%),
    radial-gradient(900px 500px at 100% 0%, rgba(31, 95, 91, 0.05), transparent 55%),
    var(--bg);
  color: var(--ink);
  font-family: var(--sans);
  font-size: 16px;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
}

.paper-grain {
  position: fixed;
  inset: 0;
  pointer-events: none;
  opacity: 0.35;
  z-index: 0;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='120' height='120' filter='url(%23n)' opacity='0.055'/%3E%3C/svg%3E");
}

a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 3px; }

.site-header {
  position: sticky;
  top: 0;
  z-index: 20;
  background: color-mix(in srgb, var(--bg) 84%, transparent);
  backdrop-filter: blur(14px);
  border-bottom: 1px solid var(--line);
}

.header-inner {
  max-width: 1080px;
  margin: 0 auto;
  padding: 16px 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--ink);
  font-family: var(--serif);
  font-size: 1.18rem;
  letter-spacing: 0.02em;
}

.brand:hover { text-decoration: none; }

.brand-mark {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background:
    linear-gradient(135deg, var(--accent) 0%, var(--accent) 48%, transparent 48%),
    linear-gradient(315deg, var(--ink) 0%, var(--ink) 48%, transparent 48%);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 16%, transparent);
}

.site-nav { display: flex; align-items: center; gap: 6px; }

.site-nav a {
  color: var(--muted);
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 0.92rem;
  transition: color 0.18s ease, background 0.18s ease;
}

.site-nav a:hover { color: var(--ink); background: var(--accent-soft); text-decoration: none; }
.site-nav a.active { color: var(--accent); }

.theme-toggle {
  width: 34px;
  height: 34px;
  margin-left: 8px;
  border: 1px solid var(--line);
  border-radius: 50%;
  background: var(--paper);
  color: var(--ink);
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: transform 0.2s ease, border-color 0.2s ease;
}

.theme-toggle:hover { transform: rotate(-18deg); border-color: var(--line-strong); }

.theme-icon {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--ink);
  box-shadow: inset -4px -2px 0 0 var(--paper);
}

html[data-theme='dark'] .theme-icon { background: var(--accent); box-shadow: none; }

.site-main { position: relative; z-index: 1; max-width: 1080px; margin: 0 auto; padding: 56px 28px 96px; }

.hero { max-width: 760px; padding: 26px 0 46px; }

.hero-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--faint);
  font-size: 0.78rem;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  margin-bottom: 18px;
}

.hero-eyebrow::before { content: ''; width: 26px; height: 1px; background: var(--accent); }

.hero h1 {
  margin: 0 0 18px;
  font-family: var(--serif);
  font-size: clamp(2.4rem, 6vw, 4.2rem);
  line-height: 1.14;
  font-weight: 600;
  letter-spacing: -0.015em;
}

.hero p { margin: 0; color: var(--muted); font-size: 1.05rem; max-width: 620px; }

.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  margin: 20px 0 20px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}

.section-head h2 { margin: 0; font-family: var(--serif); font-size: 1.3rem; font-weight: 600; }
.section-head a { font-size: 0.88rem; color: var(--muted); }
.section-head a:hover { color: var(--accent); }

.post-list { display: grid; gap: 0; }

.post-row {
  display: grid;
  grid-template-columns: 92px 1fr auto;
  gap: 22px;
  align-items: baseline;
  padding: 22px 8px;
  border-bottom: 1px solid var(--line);
  color: var(--ink);
  transition: background 0.18s ease, padding 0.18s ease;
}

.post-row:hover { background: color-mix(in srgb, var(--paper) 70%, transparent); padding-left: 16px; text-decoration: none; }

.post-row time { color: var(--faint); font-family: var(--mono); font-size: 0.76rem; letter-spacing: 0.02em; }
.post-row h3 { margin: 0 0 4px; font-family: var(--serif); font-size: 1.14rem; font-weight: 600; }
.post-row p { margin: 0; color: var(--muted); font-size: 0.9rem; line-height: 1.6; }
.post-row .arrow { color: var(--faint); font-size: 1rem; transition: transform 0.18s ease, color 0.18s ease; }
.post-row:hover .arrow { transform: translateX(4px); color: var(--accent); }

.pin {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 8px;
  border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
  border-radius: 999px;
  font-size: 0.68rem;
  vertical-align: middle;
  font-family: var(--sans);
}

.tag-cloud { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 12px; }

.tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: color-mix(in srgb, var(--paper) 76%, transparent);
  color: var(--muted);
  font-size: 0.8rem;
}

.tag:hover { border-color: var(--accent); color: var(--accent); text-decoration: none; }
.tag small { color: var(--faint); }

.page-head { max-width: 760px; margin-bottom: 34px; }
.page-head h1 { margin: 0 0 10px; font-family: var(--serif); font-size: clamp(1.9rem, 4vw, 2.7rem); font-weight: 600; }
.page-head p { color: var(--muted); margin: 0; }

.article { max-width: 760px; margin: 0 auto; }
.article-head { margin-bottom: 34px; padding-bottom: 26px; border-bottom: 1px solid var(--line); }
.article-head h1 { margin: 6px 0 14px; font-family: var(--serif); font-size: clamp(1.9rem, 4.4vw, 2.8rem); line-height: 1.25; font-weight: 600; }
.article-meta { display: flex; flex-wrap: wrap; gap: 10px 18px; color: var(--faint); font-size: 0.82rem; font-family: var(--mono); }
.article-desc { margin: 16px 0 0; color: var(--muted); font-size: 1rem; }

.prose { font-size: 1.02rem; }
.prose > * + * { margin-top: 1.15em; }
.prose h2, .prose h3, .prose h4 { font-family: var(--serif); line-height: 1.35; margin-top: 1.9em; margin-bottom: 0.6em; font-weight: 600; }
.prose h2 { font-size: 1.5rem; }
.prose h3 { font-size: 1.22rem; }
.prose p { margin: 0; }
.prose a { border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); }
.prose a:hover { text-decoration: none; border-bottom-color: var(--accent); }
.prose strong { font-weight: 650; }
.prose blockquote {
  margin: 1.6em 0;
  padding: 4px 0 4px 20px;
  border-left: 2px solid var(--accent);
  color: var(--muted);
  font-family: var(--serif);
}
.prose blockquote p { margin: 0.4em 0; }
.prose code {
  font-family: var(--mono);
  font-size: 0.86em;
  padding: 2px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--accent-soft) 60%, var(--paper));
  border: 1px solid var(--line);
}
.prose pre {
  padding: 18px 20px;
  border-radius: 12px;
  overflow: auto;
  background: #201c16;
  color: #f1e9db;
  border: 1px solid #352d23;
  font-size: 0.86rem;
  line-height: 1.65;
}
html[data-theme='dark'] .prose pre { background: #0f0d0a; }
.prose pre code { padding: 0; border: 0; background: none; color: inherit; font-size: inherit; }
.prose img { max-width: 100%; height: auto; border-radius: 10px; border: 1px solid var(--line); }
.prose hr { border: 0; border-top: 1px solid var(--line); margin: 2.4em 0; }
.prose ul, .prose ol { padding-left: 1.3em; }
.prose li + li { margin-top: 0.4em; }
.prose table { width: 100%; border-collapse: collapse; font-size: 0.92rem; }
.prose th, .prose td { border: 1px solid var(--line); padding: 8px 12px; text-align: left; }
.prose th { background: color-mix(in srgb, var(--paper) 80%, transparent); }

.article-foot { margin-top: 56px; padding-top: 24px; border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: 14px; justify-content: space-between; }
.article-foot a { font-size: 0.9rem; }

.about-card {
  background: color-mix(in srgb, var(--paper) 76%, transparent);
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: 32px;
  box-shadow: var(--shadow);
}
.about-card h1 { margin-top: 0; }
.about-card p { color: var(--muted); }

.empty {
  padding: 56px 24px;
  text-align: center;
  color: var(--muted);
  border: 1px dashed var(--line-strong);
  border-radius: 16px;
  background: color-mix(in srgb, var(--paper) 50%, transparent);
}
.empty strong { display: block; color: var(--ink); font-family: var(--serif); font-size: 1.2rem; margin-bottom: 8px; }

.site-footer { position: relative; z-index: 1; border-top: 1px solid var(--line); padding: 28px; }
.site-footer > div { max-width: 1080px; margin: 0 auto; display: flex; flex-wrap: wrap; gap: 10px 24px; justify-content: space-between; color: var(--faint); font-size: 0.82rem; }
.site-footer p { margin: 0; }
.footer-links { display: flex; gap: 16px; }
.footer-links a { color: var(--muted); }

@media (max-width: 720px) {
  .header-inner { padding: 14px 18px; }
  .site-main { padding: 34px 18px 64px; }
  .site-nav a { padding: 5px 8px; font-size: 0.86rem; }
  .post-row { grid-template-columns: 1fr auto; gap: 6px 14px; padding: 18px 4px; }
  .post-row time { grid-column: 1 / 2; }
  .post-row p { display: none; }
  .site-footer { padding: 22px 18px; }
}
`,

    'src/styles/sf-custom.css': SF_CUSTOM_CSS,

    'src/pages/index.astro': `---
import { getCollection } from 'astro:content';
import Base from '../layouts/Base.astro';
import site from '../data/site.json';
import { withBase, formatDate } from '../lib/url';

const posts = (await getCollection('posts', ({ data }) => !data.draft))
  .sort((a, b) => Number(b.data.pubDate) - Number(a.data.pubDate));
const pinned = posts.filter((post) => post.data.pinned);
const latest = (pinned.length ? pinned : posts).slice(0, 6);

const tagCount = new Map<string, number>();
for (const post of posts) {
  for (const tag of post.data.tags || []) tagCount.set(tag, (tagCount.get(tag) || 0) + 1);
}
const tags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
---

<!-- sf-contract:1 -->
<Base>
  <section class="hero" data-sf-block="home-hero" data-sf-block-type="hero" data-sf-replaceable>
    <span class="hero-eyebrow"><span data-sf-bind="author">{site.author}</span> · 个人站点</span>
    <h1 data-sf-bind="title">{site.title}</h1>
    <p data-sf-bind="description">{site.description}</p>
  </section>

  {tags.length > 0 && (
    <div class="tag-cloud" data-sf-block="home-tag-cloud" data-sf-block-type="tag-cloud" data-sf-required>
      {tags.map(([tag, count]) => (
        <a class="tag" href={withBase('/tags/' + String(tag).split('/').map(encodeURIComponent).join('/') + '/')}>{tag} <small>{count}</small></a>
      ))}
    </div>
  )}

  <div class="section-head" data-sf-block="home-section-head" data-sf-block-type="section-head" data-sf-replaceable>
    <h2>{pinned.length ? '置顶与最新' : '最新文章'}</h2>
    <a data-sf-field="section-head-more" href={withBase('/posts/')}>全部文章 →</a>
  </div>

  {latest.length === 0 ? (
    <div class="empty">
      <strong>还没有文章</strong>
      在 src/content/posts/ 下新建一个 Markdown 文件，或者用 SiteForge 写第一篇。
    </div>
  ) : (
    <div class="post-list" data-sf-block="home-post-list" data-sf-block-type="post-list" data-sf-required>
      {latest.map((post) => (
        <a class="post-row" href={withBase('/posts/' + post.id + '/')}>
          <time datetime={post.data.pubDate.toISOString()}>{formatDate(post.data.pubDate)}</time>
          <div>
            <h3>
              {post.data.title}
              {post.data.pinned && <span class="pin">置顶</span>}
            </h3>
            {post.data.description && <p>{post.data.description}</p>}
          </div>
          <span class="arrow" aria-hidden="true">→</span>
        </a>
      ))}
    </div>
  )}
</Base>
`,

    'src/pages/posts/index.astro': `---
import { getCollection } from 'astro:content';
import Base from '../../layouts/Base.astro';
import { withBase, formatDate } from '../../lib/url';

const posts = (await getCollection('posts', ({ data }) => !data.draft))
  .sort((a, b) => Number(b.data.pubDate) - Number(a.data.pubDate));
---

<!-- sf-contract:1 -->
<Base title="文章">
  <div class="page-head" data-sf-block="posts-page-head" data-sf-block-type="page-head" data-sf-replaceable>
    <h1 data-sf-field="posts-title">文章</h1>
    <p>共 {posts.length} 篇。按时间倒序排列。</p>
  </div>

  {posts.length === 0 ? (
    <div class="empty"><strong>还没有文章</strong>开始写作后，这里会自动出现。</div>
  ) : (
    <div class="post-list" data-sf-block="posts-post-list" data-sf-block-type="post-list" data-sf-required>
      {posts.map((post) => (
        <a class="post-row" href={withBase('/posts/' + post.id + '/')}>
          <time datetime={post.data.pubDate.toISOString()}>{formatDate(post.data.pubDate)}</time>
          <div>
            <h3>
              {post.data.title}
              {post.data.pinned && <span class="pin">置顶</span>}
            </h3>
            {post.data.description && <p>{post.data.description}</p>}
          </div>
          <span class="arrow" aria-hidden="true">→</span>
        </a>
      ))}
    </div>
  )}
</Base>
`,

    'src/pages/posts/[...slug].astro': `---
import { getCollection, render } from 'astro:content';
import Base from '../../layouts/Base.astro';
import { withBase, formatDate, readingTime } from '../../lib/url';

export async function getStaticPaths() {
  const posts = await getCollection('posts', ({ data }) => !data.draft);
  return posts.map((post) => ({ params: { slug: post.id }, props: { post } }));
}

const { post } = Astro.props;
const { Content } = await render(post);
const all = (await getCollection('posts', ({ data }) => !data.draft))
  .sort((a, b) => Number(b.data.pubDate) - Number(a.data.pubDate));
const index = all.findIndex((item) => item.id === post.id);
const prev = index > 0 ? all[index - 1] : null;
const next = index >= 0 && index < all.length - 1 ? all[index + 1] : null;
const bodyText = post.body || '';
---

<!-- sf-contract:1 -->
<Base title={post.data.title} description={post.data.description} article>
  <article class="article">
    <header class="article-head" data-sf-block="article-head" data-sf-block-type="article-head" data-sf-required>
      <div class="article-meta">
        <time datetime={post.data.pubDate.toISOString()}>{formatDate(post.data.pubDate)}</time>
        <span>{readingTime(bodyText)}</span>
        {(post.data.tags || []).map((tag) => (
          <a href={withBase('/tags/' + String(tag).split('/').map(encodeURIComponent).join('/') + '/')}>#{tag}</a>
        ))}
      </div>
      <h1>{post.data.title}</h1>
      {post.data.description && <p class="article-desc">{post.data.description}</p>}
    </header>

    <div class="prose" data-sf-block="article-prose" data-sf-block-type="prose" data-sf-required>
      <Content />
    </div>

    <footer class="article-foot" data-sf-block="article-foot" data-sf-block-type="article-foot">
      <a href={withBase('/posts/')}>← 全部文章</a>
      <span>
        {prev && <a href={withBase('/posts/' + prev.id + '/')}>上一篇：{prev.data.title}</a>}
        {prev && next && ' · '}
        {next && <a href={withBase('/posts/' + next.id + '/')}>下一篇：{next.data.title}</a>}
      </span>
    </footer>
  </article>
</Base>
`,

    'src/pages/tags/[...tag].astro': `---
import { getCollection } from 'astro:content';
import Base from '../../layouts/Base.astro';
import { withBase, formatDate } from '../../lib/url';

export async function getStaticPaths() {
  const posts = await getCollection('posts', ({ data }) => !data.draft);
  const tags = new Set<string>();
  for (const post of posts) for (const tag of post.data.tags || []) tags.add(tag);
  return [...tags].map((tag) => ({
    params: { tag },
    props: {
      tag,
      posts: posts
        .filter((post) => (post.data.tags || []).includes(tag))
        .sort((a, b) => Number(b.data.pubDate) - Number(a.data.pubDate)),
    },
  }));
}

const { tag, posts } = Astro.props;
---

<!-- sf-contract:1 -->
<Base title={'标签：' + tag}>
  <div class="page-head" data-sf-block="tags-page-head" data-sf-block-type="page-head" data-sf-replaceable>
    <h1>#{tag}</h1>
    <p>共 {posts.length} 篇与这个标签有关的文章。</p>
  </div>
  <div class="post-list" data-sf-block="tags-post-list" data-sf-block-type="post-list" data-sf-required>
    {posts.map((post) => (
      <a class="post-row" href={withBase('/posts/' + post.id + '/')}>
        <time datetime={post.data.pubDate.toISOString()}>{formatDate(post.data.pubDate)}</time>
        <div>
          <h3>{post.data.title}</h3>
          {post.data.description && <p>{post.data.description}</p>}
        </div>
        <span class="arrow" aria-hidden="true">→</span>
      </a>
    ))}
  </div>
</Base>
`,

    'src/pages/about.astro': `---
import Base from '../layouts/Base.astro';
import site from '../data/site.json';
---

<!-- sf-contract:1 -->
<Base title="关于" description={'关于 ' + site.author}>
  <div class="about-card" data-sf-block="about-card" data-sf-block-type="about-card" data-sf-replaceable>
    <div class="page-head">
      <h1 data-sf-field="about-title">关于</h1>
      <p data-sf-bind="description">{site.description}</p>
    </div>
    {(site.about || []).map((paragraph) => <p>{paragraph}</p>)}
    <p>
      {site.github && <a href={site.github} target="_blank" rel="noreferrer">GitHub</a>}
      {site.email && <a href={'mailto:' + site.email}>邮件</a>}
    </p>
  </div>
</Base>
`,

    'src/pages/404.astro': `---
import Base from '../layouts/Base.astro';
import { withBase } from '../lib/url';
---

<!-- sf-contract:1 -->
<Base title="页面不存在">
  <div class="hero" data-sf-block="notfound-hero" data-sf-block-type="hero" data-sf-replaceable>
    <span class="hero-eyebrow" data-sf-field="notfound-eyebrow">404</span>
    <h1 data-sf-field="notfound-title">这一页走丢了</h1>
    <p>链接可能已经失效。回到 <a href={withBase('/')}>首页</a> 继续阅读吧。</p>
  </div>
</Base>
`,

    'src/pages/rss.xml.ts': `import { getCollection } from 'astro:content';
import { withBase } from '../lib/url';
import site from '../data/site.json';

function escapeXml(value: string): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export async function GET({ site: astroSite }: { site: URL | undefined }) {
  const base = astroSite ?? new URL('https://example.com');
  const posts = (await getCollection('posts', ({ data }) => !data.draft))
    .sort((a, b) => Number(b.data.pubDate) - Number(a.data.pubDate))
    .slice(0, 30);
  const items = posts.map((post) => {
    const link = new URL(withBase('/posts/' + post.id + '/'), base).href;
    return [
      '<item>',
      '<title>' + escapeXml(post.data.title) + '</title>',
      '<link>' + escapeXml(link) + '</link>',
      '<guid>' + escapeXml(link) + '</guid>',
      '<pubDate>' + post.data.pubDate.toUTCString() + '</pubDate>',
      '<description>' + escapeXml(post.data.description || '') + '</description>',
      '</item>',
    ].join('');
  });
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0"><channel>',
    '<title>' + escapeXml(site.title) + '</title>',
    '<link>' + escapeXml(new URL(withBase('/'), base).href) + '</link>',
    '<description>' + escapeXml(site.description || '') + '</description>',
    '<language>zh-CN</language>',
    ...items,
    '</channel></rss>',
  ].join('');
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
}
`,

    'public/favicon.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="16" fill="#221f1a"/>
  <path d="M16 40 L32 18 L48 40 Z" fill="#a34514"/>
  <circle cx="32" cy="44" r="4" fill="#f6f1e7"/>
</svg>
`,

    'src/content/posts/welcome.md': `---
title: 第一篇文章
description: 这是一篇示例文章，演示站点支持的全部常用语法。可以直接修改或删除它。
pubDate: ${date}
updated: ${date}
categories: [随笔]
tags: [开始, 示例]
pinned: true
draft: false
---

## 欢迎来到你的新站点

这个站点由 **SiteForge · 织站工坊** 创建。文章使用 Markdown 编写，构建后是纯静态 HTML。

> 写作是把想法留在纸上的方式。  
> 先把第一段写下来，剩下的会慢慢长出来。

### 可以做什么

- 用左侧编辑器的「内容」页面新建文章
- 在「站点设置」里修改站名、简介与导航
- 把图片拖进编辑器，自动上传到 \`public/img\`
- 构建后一键部署到自己的服务器，或者 GitHub Pages

### 代码示例

\`\`\`js
const site = {
  title: '我的博客',
  stack: 'Astro',
  deploy: ['服务器', 'GitHub Pages', 'Actions'],
};
\`\`\`

| 部署方式 | 适合场景 |
| --- | --- |
| 本地构建 + 直连服务器 | 首次上线、低频更新 |
| 本地构建 + GitHub Pages | 零成本托管 |
| Actions 构建 + 服务器 | 长期维护、自动发布 |

祝写作顺利。
`,
  };
}
