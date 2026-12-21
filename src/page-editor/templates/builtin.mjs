/**
 * 内置模板/风格包（3–5 套，MIT，只读不可删除）：
 *  - 随仓库分发，不落数据目录；与外部模板经同一 manifest/消毒/占位符/应用校验管线；
 *  - 目标：Astro + sf-contract@1 + astro-journal 模板 v2+。
 */
import { sha256 } from '../../util.mjs';
import { TEMPLATE_FORMAT, TEMPLATE_FORMAT_VERSION, validateTemplatePackage } from './manifest.mjs';

const TARGETS = [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }];
const DEFAULT_LICENSE = 'MIT';
const DEFAULT_AUTHOR = 'SiteForge';

function buildPackage(spec) {
  const files = {};
  const manifestFiles = [];
  if (spec.thumbnail) {
    // 内置模板不要求缩略图；保留扩展点（当前均不提供）
    throw new Error('内置模板当前不提供缩略图');
  }
  for (const [path, block] of Object.entries(spec.blocks || {})) {
    files[path] = block.html;
    manifestFiles.push({ path, role: 'block', blockType: block.blockType, sha256: sha256(Buffer.from(block.html, 'utf8')) });
  }
  if (spec.tokens) {
    const text = `${JSON.stringify(spec.tokens, null, 2)}\n`;
    files['theme/tokens.json'] = text;
    manifestFiles.push({ path: 'theme/tokens.json', role: 'tokens', sha256: sha256(Buffer.from(text, 'utf8')) });
  }
  if (spec.themeCss) {
    const text = spec.themeCss.endsWith('\n') ? spec.themeCss : `${spec.themeCss}\n`;
    files['theme/theme.css'] = text;
    manifestFiles.push({ path: 'theme/theme.css', role: 'theme-css', sha256: sha256(Buffer.from(text, 'utf8')) });
  }
  const manifest = {
    format: TEMPLATE_FORMAT,
    formatVersion: TEMPLATE_FORMAT_VERSION,
    id: spec.id,
    name: spec.name,
    version: spec.version,
    license: spec.license || DEFAULT_LICENSE,
    author: spec.author || DEFAULT_AUTHOR,
    source: spec.source || '',
    description: spec.description || '',
    scope: spec.scope || ['site', 'page'],
    targets: spec.targets || TARGETS,
    files: manifestFiles,
    ...(spec.notes ? { notes: spec.notes } : {}),
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const entries = [{ path: 'manifest.json', data: Buffer.from(manifestText, 'utf8') }];
  for (const [path, text] of Object.entries(files)) {
    entries.push({ path, data: Buffer.from(text, 'utf8') });
  }
  const result = validateTemplatePackage(entries);
  if (!result.ok) {
    throw new Error(`内置模板 ${spec.id}@${spec.version} 未通过 v1 校验：${result.errors.join('；')}`);
  }
  return { ...result.template, builtin: true, warnings: result.warnings || [] };
}

const BUILTIN_DEFINITIONS = [
  {
    id: 'warm-paper',
    name: '暖纸风格',
    version: '1.0.0',
    license: 'MIT',
    author: 'SiteForge',
    description: '暖纸配色与衬线标题，适合个人博客与随笔站点；可替换 hero、section-head 区块并覆盖整站令牌与主题。',
    scope: ['site', 'page'],
    blocks: {
      'blocks/hero.html': {
        blockType: 'hero',
        html: `<section class="hero sf-hero" data-sf-block-type="hero">
  <span class="hero-eyebrow sf-hero-eyebrow">{{site.author}} · 个人站点</span>
  <h1 class="sf-hero-title">{{site.title}}</h1>
  <p class="sf-hero-desc">{{site.description}}</p>
</section>
`,
      },
      'blocks/section-head.html': {
        blockType: 'section-head',
        html: `<div class="section-head sf-section-head" data-sf-block-type="section-head">
  <h2 class="sf-section-title">{{site.brand}} · 最新文章</h2>
  <a class="sf-section-more" href="/posts/">全部文章 →</a>
</div>
`,
      },
    },
    tokens: {
      light: {
        '--bg': '#f7f3ec',
        '--paper': '#fffdf8',
        '--ink': '#1f1a17',
        '--muted': '#6b6158',
        '--faint': '#a79c90',
        '--line': '#e5ddd2',
        '--line-strong': '#c9bfb2',
        '--accent': '#b45309',
        '--accent-soft': 'rgba(180, 83, 9, 0.12)',
        '--shadow': '0 18px 40px -28px rgba(0, 0, 0, 0.35)',
        '--serif': "'Noto Serif SC', Georgia, serif",
        '--sans': 'system-ui, sans-serif',
        '--mono': 'ui-monospace, monospace',
      },
      dark: {
        '--bg': '#161310',
        '--paper': '#1f1b17',
        '--ink': '#f5efe7',
        '--accent': '#f59e0b',
      },
    },
    themeCss: `[data-sf-block-type="hero"] .sf-hero-eyebrow {
  color: var(--accent);
  letter-spacing: 0.08em;
  font-size: 0.86rem;
}

[data-sf-block-type="hero"] .sf-hero-title {
  font-family: var(--serif);
  line-height: 1.08;
  color: var(--ink);
}

[data-sf-block-type="hero"] .sf-hero-desc {
  color: var(--muted);
  max-width: 46ch;
}

[data-sf-block-type="section-head"] .sf-section-title {
  font-family: var(--serif);
  letter-spacing: 0.01em;
}

[data-sf-block-type="section-head"] .sf-section-more {
  color: var(--accent);
  text-decoration: none;
}
`,
  },
  {
    id: 'minimal-ink',
    name: '极简黑白',
    version: '1.0.0',
    license: 'MIT',
    author: 'SiteForge',
    description: '克制的黑白灰排版、细线分隔与大字号标题，适合作品集与极简博客。',
    scope: ['site', 'page'],
    blocks: {
      'blocks/hero.html': {
        blockType: 'hero',
        html: `<header class="sf-minimal-hero" data-sf-block-type="hero">
  <p class="sf-minimal-kicker">Minimal · {{site.brand}}</p>
  <h1 class="sf-minimal-title">{{site.title}}</h1>
  <p class="sf-minimal-desc">{{site.description}}</p>
</header>
`,
      },
      'blocks/about-card.html': {
        blockType: 'about-card',
        html: `<section class="sf-about-card" data-sf-block-type="about-card">
  <h1 class="sf-about-title" data-sf-field="about-title">关于</h1>
  <p class="sf-about-desc">{{site.description}}</p>
  <p class="sf-about-author">{{site.author}}</p>
</section>
`,
      },
    },
    tokens: {
      light: {
        '--bg': '#ffffff',
        '--paper': '#ffffff',
        '--ink': '#111111',
        '--muted': '#555555',
        '--faint': '#8a8a8a',
        '--line': '#e5e5e5',
        '--line-strong': '#bdbdbd',
        '--accent': '#111111',
        '--accent-soft': 'rgba(17, 17, 17, 0.06)',
        '--shadow': '0 10px 30px -24px rgba(0, 0, 0, 0.25)',
        '--serif': "Georgia, 'Times New Roman', serif",
        '--sans': "Inter, system-ui, sans-serif",
        '--mono': "ui-monospace, 'SFMono-Regular', monospace",
      },
      dark: {
        '--bg': '#0b0b0b',
        '--paper': '#141414',
        '--ink': '#f2f2f2',
        '--muted': '#b5b5b5',
        '--line': '#2a2a2a',
        '--accent': '#f2f2f2',
      },
    },
    themeCss: `[data-sf-block-type="hero"] .sf-minimal-kicker {
  color: var(--muted);
  font-size: 0.78rem;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

[data-sf-block-type="hero"] .sf-minimal-title {
  font-family: var(--serif);
  font-size: clamp(2rem, 5vw, 3.4rem);
  line-height: 1.05;
}

[data-sf-block-type="about-card"] .sf-about-desc {
  color: var(--muted);
  max-width: 52ch;
}
`,
  },
  {
    id: 'midnight-emerald',
    name: '深墨翡翠',
    version: '1.0.0',
    license: 'MIT',
    author: 'SiteForge',
    description: '深色背景搭配翡翠强调色，适合夜间阅读与技术随笔；含 page-head、about-card 区块变体。',
    scope: ['site', 'page'],
    blocks: {
      'blocks/page-head.html': {
        blockType: 'page-head',
        html: `<div class="sf-page-head" data-sf-block-type="page-head">
  <h1 class="sf-page-title" data-sf-field="page-title">文章</h1>
  <p class="sf-page-sub">{{site.brand}} · {{site.description}}</p>
  <hr class="sf-page-rule">
</div>
`,
      },
      'blocks/about-card.html': {
        blockType: 'about-card',
        html: `<section class="sf-about-emerald" data-sf-block-type="about-card">
  <h1 class="sf-about-emerald-title" data-sf-field="about-title">关于</h1>
  <p class="sf-about-emerald-desc">{{site.description}}</p>
</section>
`,
      },
    },
    tokens: {
      light: {
        '--bg': '#0f1f1c',
        '--paper': '#142823',
        '--ink': '#e7f5ef',
        '--muted': '#9dbcae',
        '--faint': '#6b8a7d',
        '--line': '#25443b',
        '--line-strong': '#3a6357',
        '--accent': '#34d399',
        '--accent-soft': 'rgba(52, 211, 153, 0.14)',
        '--shadow': '0 22px 48px -30px rgba(0, 0, 0, 0.55)',
        '--serif': "'Noto Serif SC', Georgia, serif",
        '--sans': 'system-ui, sans-serif',
        '--mono': 'ui-monospace, monospace',
      },
      dark: {
        '--bg': '#08110f',
        '--paper': '#0d1a17',
        '--ink': '#f0fdf4',
        '--accent': '#6ee7b7',
      },
    },
    themeCss: `[data-sf-block-type="page-head"] .sf-page-title {
  font-family: var(--serif);
  color: var(--ink);
  letter-spacing: 0.01em;
}

[data-sf-block-type="page-head"] .sf-page-sub {
  color: var(--muted);
}

[data-sf-block-type="page-head"] .sf-page-rule {
  border: 0;
  border-top: 1px solid var(--line-strong);
  margin: 18px 0;
}

[data-sf-block-type="about-card"] .sf-about-emerald-desc {
  color: var(--muted);
  line-height: 1.8;
}
`,
  },
  {
    id: 'sage-editorial',
    name: '鼠尾草杂志',
    version: '1.0.0',
    license: 'MIT',
    author: 'SiteForge',
    description: '低饱和鼠尾草绿与杂志式排版，含 hero、section-head、about-card、page-head 区块变体。',
    scope: ['site', 'page'],
    blocks: {
      'blocks/hero.html': {
        blockType: 'hero',
        html: `<section class="sf-sage-hero" data-sf-block-type="hero">
  <p class="sf-sage-meta">{{site.author}} · {{site.brand}}</p>
  <h1 class="sf-sage-title">{{site.title}}</h1>
  <p class="sf-sage-lead">{{site.description}}</p>
</section>
`,
      },
      'blocks/section-head.html': {
        blockType: 'section-head',
        html: `<div class="sf-sage-section-head" data-sf-block-type="section-head">
  <h2 class="sf-sage-section-title">最新文章</h2>
  <a class="sf-sage-more" href="/posts/">全部文章 →</a>
</div>
`,
      },
      'blocks/about-card.html': {
        blockType: 'about-card',
        html: `<section class="sf-sage-about" data-sf-block-type="about-card">
  <h1 class="sf-sage-about-title" data-sf-field="about-title">关于</h1>
  <p class="sf-sage-about-text">{{site.description}}</p>
</section>
`,
      },
      'blocks/page-head.html': {
        blockType: 'page-head',
        html: `<div class="sf-sage-page-head" data-sf-block-type="page-head">
  <h1 class="sf-sage-page-title" data-sf-field="posts-title">文章</h1>
</div>
`,
      },
    },
    tokens: {
      light: {
        '--bg': '#f4f6f1',
        '--paper': '#fbfcf8',
        '--ink': '#22302a',
        '--muted': '#5c6b62',
        '--faint': '#93a398',
        '--line': '#d9e1d6',
        '--line-strong': '#b8c7b6',
        '--accent': '#4f7c62',
        '--accent-soft': 'rgba(79, 124, 98, 0.14)',
        '--shadow': '0 20px 44px -30px rgba(34, 48, 42, 0.35)',
        '--serif': "'Noto Serif SC', Georgia, serif",
        '--sans': "system-ui, -apple-system, sans-serif",
        '--mono': 'ui-monospace, monospace',
      },
      dark: {
        '--bg': '#121a16',
        '--paper': '#18231e',
        '--ink': '#eef5ef',
        '--accent': '#8fc7a6',
      },
    },
    themeCss: `[data-sf-block-type="hero"] .sf-sage-title {
  font-family: var(--serif);
  font-size: clamp(2rem, 4.6vw, 3rem);
  line-height: 1.12;
}

[data-sf-block-type="hero"] .sf-sage-meta {
  color: var(--accent);
  letter-spacing: 0.1em;
  font-size: 0.82rem;
}

[data-sf-block-type="section-head"] .sf-sage-more {
  color: var(--accent);
  text-decoration: none;
}

[data-sf-block-type="about-card"] .sf-sage-about-text {
  color: var(--muted);
  line-height: 1.85;
}
`,
  },
];

let builtinCache = null;

/** 获取全部内置模板（已通过同一 v1 校验管线；深度冻结防误改） */
export function getBuiltinTemplates() {
  if (!builtinCache) {
    builtinCache = BUILTIN_DEFINITIONS.map((def) => buildPackage(def));
  }
  return builtinCache;
}

export function getBuiltinTemplate(id, version) {
  return getBuiltinTemplates().find((t) => t.id === id && t.version === version) || null;
}

export const BUILTIN_TEMPLATE_IDS = BUILTIN_DEFINITIONS.map((d) => ({ id: d.id, version: d.version }));
