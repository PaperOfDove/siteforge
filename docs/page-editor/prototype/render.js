/* ==========================================================================
   SiteForge 页面编辑器 · 概念原型：页面渲染 / 源码解析 / 差异计算
   所有输出都是本地 HTML 字符串，供沙箱 iframe 使用；不发起网络请求。
   ========================================================================== */
(function () {
  'use strict';

  const SFPE = (window.SFPE = window.SFPE || {});
  const e = SFPE.esc;

  /* ---------- 主题变量（v0.2 / X1：主题令牌与模板样式仅整站生效，无页面级覆盖） ---------- */
  SFPE.effectiveTokens = function (site) {
    return Object.assign({}, site.tokens);
  };

  SFPE.effectiveTemplateId = function (site) {
    return site.templateId || 'morning';
  };

  SFPE.effectiveCustomCss = function (site) {
    return site.customCss || '';
  };

  SFPE.tokensToCssDecls = function (t) {
    const lines = [
      '--p-bg: ' + t.bg + ';',
      '--p-surface: ' + t.surface + ';',
      '--p-ink: ' + t.ink + ';',
      '--p-muted: ' + t.muted + ';',
      '--p-accent: ' + t.accent + ';',
      '--p-accent-2: ' + t.accent2 + ';',
      '--p-line: ' + t.line + ';',
      '--p-card: ' + t.card + ';',
      '--p-on-accent: ' + t.onAccent + ';',
      '--p-font-head: ' + (t.headFont === 'sans' ? SFPE.FONT_SANS : SFPE.FONT_SERIF) + ';',
      '--p-font-body: ' + (t.bodyFont === 'serif' ? SFPE.FONT_SERIF : SFPE.FONT_SANS) + ';',
      '--p-radius: ' + t.radius + 'px;',
      '--p-base-size: ' + t.baseSize + 'px;'
    ];
    return lines.join('\n  ');
  };

  SFPE.tokensToCssBlock = function (t) {
    return ':root {\n  ' + SFPE.tokensToCssDecls(t) + '\n}';
  };

  /* ---------- CSS 清洗：禁止外链与样式逃逸 ---------- */
  SFPE.sanitizeCss = function (css) {
    let out = String(css == null ? '' : css);
    const removed = [];
    out = out.replace(/@import[^;]*;?/gi, function (m) { removed.push('@import 外部样式'); return ''; });
    out = out.replace(/url\(\s*(['"]?)(https?:)?\/\/[^)]*\)/gi, function (m) { removed.push('外部 url() 资源'); return 'none'; });
    out = out.replace(/<\/\s*style/gi, '< /style');
    out = out.replace(/expression\s*\(/gi, 'blocked(');
    out = out.replace(/javascript\s*:/gi, 'blocked:');
    return { css: out, removed: removed };
  };

  /* ---------- HTML 清洗：去掉脚本、内联事件与 javascript: ---------- */
  SFPE.sanitizeHtml = function (html) {
    let out = String(html == null ? '' : html);
    const removed = [];
    const before = out;
    out = out.replace(/<\s*(script|iframe|object|embed|form|meta|link)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, function () { removed.push('脚本/嵌入标签'); return ''; });
    out = out.replace(/<\s*(script|iframe|object|embed|form|meta|link)\b[^>]*\/?>/gi, function () { removed.push('脚本/嵌入标签'); return ''; });
    out = out.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, function () { removed.push('内联事件属性'); return ''; });
    out = out.replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, function (m, attr) { removed.push('javascript: 链接'); return attr + '="#"'; });
    out = out.replace(/<\/\s*style/gi, '< /style');
    if (before !== out && !removed.length) removed.push('不安全内容');
    return { html: out, removed: removed };
  };

  /* ---------- 区块序列化 ----------
     data-block-* 为原型内部属性；data-sf-block / data-sf-block-type 对应模板 v2 标记契约（Technical Contract v1），
     受限 CSS 选择器（[data-sf-block…] 开头）即作用在这些属性上。 */
  SFPE.CONTRACT_TYPES = { nav: 'site-nav', hero: 'hero', postList: 'post-list', quote: 'quote', cta: 'cta', footer: 'footer', articleHeader: 'article-head', prose: 'prose', gallery: 'gallery', custom: 'custom' };
  SFPE.contractType = function (type) { return SFPE.CONTRACT_TYPES[type] || type; };
  SFPE.blockWrapper = function (block) {
    const s = block.style || {};
    const vars = [];
    vars.push('--blk-pad-y:' + (Number.isFinite(Number(s.padY)) ? Number(s.padY) : 48) + 'px');
    vars.push('--blk-max:' + (SFPE.MAX_WIDTH[s.maxW] || '1080px'));
    vars.push('--blk-align:' + (s.align === 'center' ? 'center' : 'left'));
    vars.push('--blk-radius:' + (Number.isFinite(Number(s.radius)) ? Number(s.radius) : 0) + 'px');
    if (s.bg && s.bg !== 'transparent') vars.push('--blk-bg:' + s.bg);
    if (s.color) vars.push('--blk-color:' + s.color);
    if (s.font === 'serif') vars.push('--blk-font:var(--p-font-head)');
    if (s.font === 'sans') vars.push('--blk-font:var(--p-font-body)');
    if (s.bgImage && /^assets\/[\w.-]+$/.test(s.bgImage)) vars.push("--blk-bg-img:url('" + s.bgImage + "')");
    const cls = 'blk blk-' + block.type + (s.align === 'center' ? ' align-center' : '');
    const attrs = ' class="' + e(cls) + '" data-block-id="' + e(block.id) + '" data-block-type="' + e(block.type) + '" data-block-name="' + e(block.name) + '" data-sf-block="' + e(block.id) + '" data-sf-block-type="' + e(SFPE.contractType(block.type)) + '"' + (block.hidden ? ' hidden data-hidden="true"' : '') + ' style="' + e(vars.join(';')) + '"';
    return '<section' + attrs + '>\n  ' + String(block.html || '').trim() + '\n</section>';
  };

  SFPE.indent = function (str, n) {
    const pad = new Array(n + 1).join(' ');
    return String(str).split('\n').map(function (l) { return l ? pad + l : l; }).join('\n');
  };

  SFPE.renderPageBody = function (site, page) {
    const tpl = SFPE.effectiveTemplateId(site, page);
    const inner = (page.blocks || []).map(function (b) { return SFPE.indent('<section' + SFPE.blockWrapper(b).slice(8), 2); }).join('\n');
    return '<main class="sf-page" data-template="' + e(tpl) + '" data-page-id="' + e(page.id) + '">\n' + inner + '\n</main>';
  };

  SFPE.sourceCssText = function (site, page) {
    const tokens = SFPE.effectiveTokens(site, page);
    const css = SFPE.effectiveCustomCss(site, page);
    return SFPE.tokensToCssBlock(tokens) + '\n\n/* 模板与页面样式（可编辑） */\n' + css;
  };

  /* ---------- 画布 iframe 内注入的交互脚本（沙箱内运行，仅通过 postMessage 与父页面通信） ---------- */
  const CANVAS_SCRIPT = [
    '<script>',
    '(function(){',
    '  var lastH = 0;',
    '  function post(m){ try { m.__sfpe = true; parent.postMessage(m, "*"); } catch (err) {} }',
    '  function each(fn){ Array.prototype.forEach.call(document.querySelectorAll("[data-block-id]"), fn); }',
    '  function measure(){',
    '    var page = document.querySelector(".sf-page");',
    '    var h = page ? Math.ceil(page.getBoundingClientRect().height) : Math.ceil(document.documentElement.scrollHeight);',
    '    h = Math.max(240, h);',
    '    if (Math.abs(h - lastH) > 1) { lastH = h; post({ type: "height", height: h }); }',
    '  }',
    '  each(function(b){',
    '    b.setAttribute("tabindex", "0");',
    '    b.setAttribute("role", "group");',
    '    b.setAttribute("aria-label", (b.getAttribute("data-block-name") || "区块") + "：按 Enter 选中");',
    '  });',
    '  document.addEventListener("click", function(ev){',
    '    ev.preventDefault();',
    '    var el = ev.target && ev.target.closest ? ev.target.closest("[data-block-id]") : null;',
    '    if (el) post({ type: "select", id: el.getAttribute("data-block-id") });',
    '  });',
    '  var hoverT = null;',
    '  document.addEventListener("mouseover", function(ev){',
    '    var el = ev.target && ev.target.closest ? ev.target.closest("[data-block-id]") : null;',
    '    var id = el ? el.getAttribute("data-block-id") : "";',
    '    if (hoverT === id) return; hoverT = id;',
    '    each(function(b){ b.classList.toggle("is-hovered", b.getAttribute("data-block-id") === id && !b.classList.contains("is-selected")); });',
    '    post({ type: "hover", id: id });',
    '  });',
    '  document.addEventListener("mouseleave", function(){ hoverT = null; each(function(b){ b.classList.remove("is-hovered"); }); post({ type: "hover", id: "" }); });',
    '  document.addEventListener("keydown", function(ev){',
    '    if (ev.key === "Enter" || ev.key === " ") {',
    '      var el = ev.target && ev.target.closest ? ev.target.closest("[data-block-id]") : null;',
    '      if (el) { ev.preventDefault(); post({ type: "select", id: el.getAttribute("data-block-id") }); }',
    '    }',
    '  });',
    '  window.addEventListener("message", function(ev){',
    '    var d = ev.data || {}; if (!d.__sfpe) return;',
    '    if (d.type === "selection") {',
    '      var sel = null;',
    '      each(function(b){',
    '        var on = b.getAttribute("data-block-id") === d.selected;',
    '        b.classList.toggle("is-selected", on);',
    '        if (on) { b.classList.remove("is-hovered"); sel = b; }',
    '      });',
    '      Array.prototype.forEach.call(document.querySelectorAll(".sfpe-sel-label"), function(n){ n.parentNode.removeChild(n); });',
    '      if (sel) {',
    '        var lab = document.createElement("div");',
    '        lab.className = "sfpe-sel-label";',
    '        lab.textContent = "已选中 · " + (sel.getAttribute("data-block-name") || "区块");',
    '        sel.appendChild(lab);',
    '        if (d.scroll) post({ type: "pos", id: d.selected, top: sel.getBoundingClientRect().top + window.scrollY });',
    '      }',
    '    }',
    '    if (d.type === "ping") post({ type: "ready", height: lastH || 300 });',
    '  });',
    '  if (window.ResizeObserver) { try { new ResizeObserver(measure).observe(document.querySelector(".sf-page") || document.body); } catch (err) {} }',
    '  window.addEventListener("load", measure);',
    '  window.addEventListener("resize", measure);',
    '  Array.prototype.forEach.call(document.images, function(img){ img.addEventListener("load", measure); });',
    '  setTimeout(measure, 60); setTimeout(measure, 260);',
    '  measure();',
    '  post({ type: "ready", height: lastH || 300 });',
    '})();',
    '<\/script>'
  ].join('\n');

  const OVERLAY_CSS = [
    '.sf-page{min-height:0 !important}',
    '[data-block-id]{cursor:pointer;position:relative}',
    '[data-block-id]:focus{outline:none}',
    '[data-block-id].is-hovered{outline:2px dashed #d37a3f;outline-offset:-2px}',
    '[data-block-id].is-selected{outline:3px solid #c2571c;outline-offset:-3px;z-index:3}',
    '.sfpe-sel-label{position:absolute;top:10px;left:10px;z-index:40;display:inline-flex;align-items:center;height:26px;padding:0 10px;border-radius:7px;background:#b04a17;color:#fff8ef;font:600 12px/1 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:.02em;box-shadow:0 6px 16px -8px rgba(0,0,0,.45);pointer-events:none;white-space:nowrap}'
  ].join('\n');

  const PREVIEW_SCRIPT = [
    '<script>',
    '(function(){',
    '  document.addEventListener("click", function(ev){ ev.preventDefault(); });',
    '  document.addEventListener("submit", function(ev){ ev.preventDefault(); });',
    '})();',
    '<\/script>'
  ].join('\n');

  /* ---------- 内嵌素材：把 assets/*.svg 换成 data URI，渲染不依赖任何文件/网络请求 ---------- */
  const assetUriCache = {};
  SFPE.assetUri = function (path) {
    if (assetUriCache[path]) return assetUriCache[path];
    const svg = SFPE.ASSET_SVG && SFPE.ASSET_SVG[path];
    if (!svg) return '';
    const uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    assetUriCache[path] = uri;
    return uri;
  };

  SFPE.inlineAssets = function (text) {
    return String(text == null ? '' : text).replace(/assets\/art-[a-z0-9-]+\.svg/g, function (p) {
      return SFPE.assetUri(p) || p;
    });
  };

  /* ---------- 完整页面文档（供 iframe.srcdoc） ---------- */
  SFPE.renderPageDoc = function (site, page, mode) {
    const editable = mode === 'canvas';
    const preview = mode === 'preview';
    const tokens = SFPE.effectiveTokens(site, page);
    const cssSan = SFPE.sanitizeCss(SFPE.effectiveCustomCss(site, page));
    const body = SFPE.inlineAssets(SFPE.renderPageBody(site, page));
    const title = e(page.name) + ' · ' + e(site.brand.title) + '（概念原型）';
    const css = SFPE.BASE_CSS + '\n' + SFPE.tokensToCssBlock(tokens) + '\n' + SFPE.inlineAssets(cssSan.css) + '\n' + (editable ? OVERLAY_CSS : '');
    return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + title + '</title>\n<style>\n' + css + '\n</style>\n</head>\n<body>\n' + body + '\n' + (editable ? CANVAS_SCRIPT : preview ? PREVIEW_SCRIPT : '') + '\n</body>\n</html>';
  };

  /* ---------- 模板预览文档（R-05 / technical-options v0.2 §7.4） ----------
     模板库预览使用无脚本沙箱 iframe（sandbox 不含 allow-scripts / allow-same-origin）+ srcdoc，
     并在文档内附带生产同款模板预览 CSP：default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:。
     模板预览文档不包含任何脚本；模板内容视为不可信输入（纵深防御）。
     说明：原型以 srcdoc 内的 meta CSP 近似生产 CSP；生产由服务端响应头/只读模板预览路由下发并做网络隔离。 */
  SFPE.TEMPLATE_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";
  SFPE.renderTemplatePreviewDoc = function (site, page) {
    const tokens = SFPE.effectiveTokens(site);
    const cssSan = SFPE.sanitizeCss(SFPE.effectiveCustomCss(site));
    const body = SFPE.inlineAssets(SFPE.renderPageBody(site, page));
    const title = e(page.name) + ' · 模板预览（无脚本沙箱）';
    const css = SFPE.BASE_CSS + '\n' + SFPE.tokensToCssBlock(tokens) + '\n' + SFPE.inlineAssets(cssSan.css);
    return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' + SFPE.TEMPLATE_PREVIEW_CSP + '">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + title + '</title>\n<style>\n' + css + '\n</style>\n</head>\n<body>\n' + body + '\n</body>\n</html>';
  };

  /* ==========================================================================
     源码解析（HTML → 区块；CSS → 主题变量 + 自定义样式）
     ========================================================================== */
  SFPE.parseBlockElement = function (el) {
    const type = SFPE.BLOCK_TYPES[el.getAttribute('data-block-type')] ? el.getAttribute('data-block-type') : 'custom';
    const style = SFPE.defaultStyle(type);
    const cs = el.style || {};
    const pick = function (name) { return (cs.getPropertyValue ? cs.getPropertyValue(name) : '') || ''; };
    const pad = parseFloat(pick('--blk-pad-y'));
    if (isFinite(pad)) style.padY = Math.round(pad);
    const maxw = pick('--blk-max').trim();
    if (/760/.test(maxw)) style.maxW = 'narrow';
    else if (/100%/.test(maxw)) style.maxW = 'full';
    else if (maxw) style.maxW = 'normal';
    const align = pick('--blk-align').trim();
    if (align === 'center') style.align = 'center';
    else if (align === 'left') style.align = 'left';
    const r = parseFloat(pick('--blk-radius'));
    if (isFinite(r)) style.radius = Math.round(r);
    const bg = pick('--blk-bg').trim();
    if (bg) style.bg = bg;
    const color = pick('--blk-color').trim();
    if (color) style.color = color;
    const font = pick('--blk-font').trim();
    if (/font-head|serif/.test(font) && !/font-body|sans-serif/.test(font)) style.font = 'serif';
    else if (/font-body|sans-serif/.test(font)) style.font = 'sans';
    const bgImg = pick('--blk-bg-img').trim();
    const m = bgImg.match(/assets\/[\w.-]+/);
    if (m) style.bgImage = m[0];
    return {
      id: el.getAttribute('data-block-id') || SFPE.newBlockId(type),
      type: type,
      name: el.getAttribute('data-block-name') || SFPE.BLOCK_TYPES[type].name,
      hidden: (el.hasAttribute('data-hidden') && el.getAttribute('data-hidden') !== 'false') || el.hasAttribute('hidden'),
      style: style,
      html: el.innerHTML.trim()
    };
  };

  SFPE.parseSourceHtml = function (source) {
    const warnings = [];
    const san = SFPE.sanitizeHtml(source);
    if (san.removed.length) warnings.push('已移除不安全内容：' + Array.from(new Set(san.removed)).join('、'));
    const tpl = document.createElement('template');
    tpl.innerHTML = san.html;
    const root = tpl.content.querySelector('main.sf-page') || tpl.content;
    const blocks = [];
    const usedIds = {};
    function pushBlock(el) {
      const b = SFPE.parseBlockElement(el);
      if (usedIds[b.id]) { b.id = SFPE.newBlockId(b.type); }
      usedIds[b.id] = true;
      blocks.push(b);
    }
    Array.prototype.forEach.call(root.children, function (el) {
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE') return;
      if (el.matches('[data-block-id]')) { pushBlock(el); return; }
      if (el.querySelector && el.querySelector('[data-block-id]')) {
        Array.prototype.forEach.call(el.querySelectorAll('[data-block-id]'), function (inner) {
          if (!inner.parentElement.closest('[data-block-id]')) pushBlock(inner);
        });
        return;
      }
      blocks.push({
        id: SFPE.newBlockId('custom'),
        type: 'custom',
        name: '自定义 HTML',
        hidden: false,
        style: SFPE.defaultStyle('custom'),
        html: el.outerHTML
      });
    });
    if (!blocks.length && san.html.trim()) warnings.push('未识别到带 data-block-id 的区块；请保留区块外层属性，或点击「还原」恢复为画布版本。');
    return { blocks: blocks, warnings: warnings };
  };

  SFPE.parseSourceCss = function (css) {
    const warnings = [];
    const san = SFPE.sanitizeCss(css);
    if (san.removed.length) warnings.push('已移除不允许的外部请求：' + Array.from(new Set(san.removed)).join('、'));
    const tokens = {};
    let rest = san.css;
    rest = rest.replace(/:root\s*\{([^}]*)\}/g, function (m, decls) {
      decls.split(';').forEach(function (line) {
        const idx = line.indexOf(':');
        if (idx < 0) return;
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        if (!key || !val) return;
        const map = { '--p-bg': 'bg', '--p-surface': 'surface', '--p-ink': 'ink', '--p-muted': 'muted', '--p-accent': 'accent', '--p-accent-2': 'accent2', '--p-line': 'line', '--p-card': 'card', '--p-on-accent': 'onAccent' };
        if (map[key]) { tokens[map[key]] = val; return; }
        if (key === '--p-radius') { const n = parseFloat(val); if (isFinite(n)) tokens.radius = n; return; }
        if (key === '--p-base-size') { const n = parseFloat(val); if (isFinite(n)) tokens.baseSize = n; return; }
        if (key === '--p-font-head') { tokens.headFont = /sans-serif/i.test(val) ? 'sans' : 'serif'; return; }
        if (key === '--p-font-body') { tokens.bodyFont = /sans-serif/i.test(val) ? 'sans' : 'serif'; return; }
      });
      return '';
    });
    return { tokens: tokens, customCss: rest.trim(), warnings: warnings };
  };

  /* ---------- 站点信息绑定（data-bind="site.*"） ---------- */
  SFPE.syncSiteBindings = function (site) {
    const brand = site.brand || {};
    (site.pages || []).forEach(function (page) {
      (page.blocks || []).forEach(function (block) {
        if (!block.html || block.html.indexOf('data-bind') < 0) return;
        const div = document.createElement('div');
        div.innerHTML = block.html;
        let changed = false;
        Array.prototype.forEach.call(div.querySelectorAll('[data-bind]'), function (el) {
          const key = el.getAttribute('data-bind');
          if (key === 'site.title') { el.textContent = brand.title || ''; changed = true; }
          else if (key === 'site.tagline') { el.textContent = brand.tagline || ''; changed = true; }
          else if (key === 'site.footer') { el.textContent = brand.footer || ''; changed = true; }
          else if (key === 'site.nav') { el.innerHTML = SFPE.navLinksHtml(brand); changed = true; }
        });
        if (changed) block.html = div.innerHTML.trim();
      });
    });
  };

  /* ---------- 区块字段读写（在区块 html 上做最小 DOM 修改） ---------- */
  SFPE.getBlockField = function (block, field) {
    const def = SFPE.BLOCK_TYPES[block.type];
    if (!def || !def.fields) return '';
    const div = document.createElement('div');
    div.innerHTML = block.html || '';
    const el = div.querySelector(field.sel);
    if (!el) return '';
    if (field.kind === 'attr') return el.getAttribute(field.attr) || '';
    return (el.textContent || '').trim();
  };

  SFPE.setBlockField = function (block, field, value) {
    const div = document.createElement('div');
    div.innerHTML = block.html || '';
    const el = div.querySelector(field.sel);
    if (!el) return false;
    if (field.kind === 'attr') el.setAttribute(field.attr, value);
    else if (el.children.length && field.kind !== 'textarea') el.textContent = value;
    else el.textContent = value;
    block.html = div.innerHTML.trim();
    return true;
  };

  SFPE.fieldExists = function (block, field) {
    const div = document.createElement('div');
    div.innerHTML = block.html || '';
    return !!div.querySelector(field.sel);
  };

  /* ==========================================================================
     模板应用 & 变化文件
     ========================================================================== */
  SFPE.applyTemplateToBlocks = function (blocks, template) {
    (blocks || []).forEach(function (block) {
      const preset = template.blockStyles && template.blockStyles[block.type];
      if (!preset) return;
      ['padY', 'align', 'maxW', 'radius', 'bg'].forEach(function (k) {
        if (preset[k] !== undefined) block.style[k] = preset[k];
      });
    });
  };

  /* 标记区块替换（replace-block）：只替换模板包 blocks/ 中声明、且不属于受保护/动态类型的区块；
     受保护类型（导航、页脚、文章列表、文章标题区、正文、画廊、自定义）永不替换（B-05）。
     T8 片段本身是「单根元素 + data-sf-block-type」的完整片段（无 data-sf-block / data-sf-bind）；
     原型取根元素 innerHTML 写入目标区块，页面渲染包装器保留目标块的 data-sf-block ID 与 data-sf-block-type。 */
  SFPE.applyBlockSnippets = function (site, page, template) {
    (page.blocks || []).forEach(function (block) {
      if (SFPE.isProtectedBlockType(block.type)) return;
      const snippet = template.blocks && template.blocks[block.type];
      if (!snippet) return;
      const tpl = document.createElement('template');
      tpl.innerHTML = snippet;
      const root = tpl.content.firstElementChild;
      block.html = root ? root.innerHTML.trim() : snippet;
    });
  };

  SFPE.applyTemplate = function (site, page, template, scope) {
    if (scope === 'site') {
      site.templateId = template.id;
      site.tokens = SFPE.clone(template.tokens);
      site.customCss = template.css;
      (site.pages || []).forEach(function (p) {
        SFPE.applyTemplateToBlocks(p.blocks, template);
        SFPE.applyBlockSnippets(site, p, template);
      });
    } else {
      // 仅当前页面：只做标记区块替换 + 区块样式，不写 tokens/theme（X1、FR-30）
      SFPE.applyTemplateToBlocks(page.blocks, template);
      SFPE.applyBlockSnippets(site, page, template);
    }
  };

  SFPE.changedFiles = function (site, base) {
    const files = [];
    if (!base) return files;
    const add = function (f) { if (f && files.indexOf(f) < 0) files.push(f); };
    if (site.templateId !== base.templateId || JSON.stringify(site.tokens) !== JSON.stringify(base.tokens) || (site.customCss || '') !== (base.customCss || '')) add(site.cssFile);
    if (JSON.stringify(site.brand) !== JSON.stringify(base.brand)) add(site.brandFile);
    const basePages = {};
    (base.pages || []).forEach(function (p) { basePages[p.id] = p; });
    (site.pages || []).forEach(function (p) {
      const bp = basePages[p.id];
      if (!bp || JSON.stringify(bp) !== JSON.stringify(p)) add(p.file);
    });
    (base.pages || []).forEach(function (bp) {
      if (!(site.pages || []).some(function (p) { return p.id === bp.id; })) add(bp.file);
    });
    return files;
  };

  SFPE.allFiles = function (site) {
    const files = [];
    const add = function (f) { if (f && files.indexOf(f) < 0) files.push(f); };
    (site.pages || []).forEach(function (p) { add(p.file); });
    add(site.cssFile);
    add(site.brandFile);
    add('src/layouts/Base.astro');
    return files;
  };

  /* ---------- 行级差异（用于冲突视图） ---------- */
  SFPE.diffLines = function (a, b) {
    const A = String(a == null ? '' : a).split('\n');
    const B = String(b == null ? '' : b).split('\n');
    const n = A.length, m = B.length;
    const dp = [];
    for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const rows = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { rows.push({ tag: 'same', text: A[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { rows.push({ tag: 'mine', text: A[i] }); i++; }
      else { rows.push({ tag: 'disk', text: B[j] }); j++; }
    }
    while (i < n) rows.push({ tag: 'mine', text: A[i++] });
    while (j < m) rows.push({ tag: 'disk', text: B[j++] });
    return rows;
  };

  SFPE.compactDiff = function (rows, ctx) {
    const c = ctx == null ? 2 : ctx;
    const keep = new Array(rows.length).fill(false);
    rows.forEach(function (r, idx) {
      if (r.tag !== 'same') {
        for (let k = Math.max(0, idx - c); k <= Math.min(rows.length - 1, idx + c); k++) keep[k] = true;
      }
    });
    const out = [];
    let gap = false;
    rows.forEach(function (r, idx) {
      if (keep[idx]) { gap = false; out.push(r); }
      else if (!gap) { gap = true; out.push({ tag: 'gap', text: '⋯ 相同内容已折叠 ⋯' }); }
    });
    return out;
  };
})();
