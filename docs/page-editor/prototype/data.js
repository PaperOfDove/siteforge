/* ==========================================================================
   SiteForge 页面编辑器 · 概念原型（静态假数据）
   本文件只包含：页面渲染用基础样式、模板、区块定义、示例站点与演示模板包。
   不发起任何网络请求，不读写任何真实站点文件。
   ========================================================================== */
(function () {
  'use strict';

  const SFPE = (window.SFPE = window.SFPE || {});

  /* ---------- 基础工具 ---------- */
  SFPE.esc = function (value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  };
  SFPE.escAttr = SFPE.esc;

  SFPE.clone = function (obj) {
    return JSON.parse(JSON.stringify(obj));
  };

  SFPE.nowTime = function (d) {
    const t = d || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return p(t.getHours()) + ':' + p(t.getMinutes()) + ':' + p(t.getSeconds());
  };

  SFPE.FONT_SERIF = '"Songti SC", "Noto Serif SC", "Source Han Serif SC", "SimSun", Georgia, "Times New Roman", serif';
  SFPE.FONT_SANS = '-apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  /* ==========================================================================
     编辑器画布/预览使用的页面基础样式（相当于模板的静态样式表，非用户可编辑）
     ========================================================================== */
  SFPE.BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
html,body{margin:0;padding:0}
body{background:var(--p-bg);color:var(--p-ink);font-family:var(--p-font-body);font-size:var(--p-base-size);line-height:1.75;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
a{color:inherit;text-decoration:none}
img{max-width:100%;display:block}
.sf-page{position:relative;min-height:100vh;background-color:var(--p-bg);color:var(--p-ink);overflow:hidden}
.sf-page ::selection{background:color-mix(in srgb,var(--p-accent) 26%,transparent)}
.blk{position:relative;padding-top:var(--blk-pad-y,56px);padding-bottom:var(--blk-pad-y,56px);background-color:var(--blk-bg,transparent);background-image:var(--blk-bg-img,none);background-size:cover;background-position:center;color:var(--blk-color,inherit);text-align:var(--blk-align,left);font-family:var(--blk-font,inherit);border-radius:var(--blk-radius,0)}
/* 显隐（B-03）：hidden 属性 + data-hidden 双写；托管样式以 !important 保证不被模板 display 规则覆盖 */
.blk[data-hidden="true"],[data-sf-block][hidden]{display:none !important}
.blk-inner{position:relative;z-index:1;width:100%;max-width:var(--blk-max,1080px);margin:0 auto;padding-left:36px;padding-right:36px}
.blk h1,.blk h2,.blk h3{font-family:var(--blk-font,var(--p-font-head));margin:0;letter-spacing:-0.012em;line-height:1.18}
.blk p{margin:0}
.blk.align-center{text-align:center}
.blk.align-center .hero-lead,.blk.align-center .post-sub{margin-left:auto;margin-right:auto}
.blk.align-center .hero-actions,.blk.align-center .hero-tags,.blk.align-center .post-head{justify-content:center}

/* 导航 */
.blk-nav .blk-inner{display:flex;align-items:center;justify-content:space-between;gap:24px;flex-wrap:wrap}
.nav-brand{display:inline-flex;align-items:center;gap:10px;font-family:var(--p-font-head);font-size:23px;font-weight:700;letter-spacing:.015em;color:var(--p-ink)}
.nav-brand::before{content:"";width:11px;height:11px;border-radius:3px;background:var(--p-accent);transform:rotate(45deg);box-shadow:5px 5px 0 -2px color-mix(in srgb,var(--p-accent) 38%,transparent)}
.nav-links{display:flex;align-items:center;gap:26px;flex-wrap:wrap;font-size:14px;color:var(--p-muted)}
.nav-links a{position:relative;padding:4px 0;transition:color .15s ease}
.nav-links a:hover{color:var(--p-accent)}
.nav-links a.is-active{color:var(--p-ink);font-weight:600}
.nav-links a.is-active::after{content:"";position:absolute;left:0;right:0;bottom:-2px;height:2px;border-radius:2px;background:var(--p-accent)}

/* Hero 首屏 */
.blk-hero{overflow:hidden}
.blk-hero::before{content:"";position:absolute;right:-130px;top:-170px;width:520px;height:520px;border-radius:50%;background:radial-gradient(circle at 38% 38%,color-mix(in srgb,var(--p-accent) 24%,transparent),transparent 66%);pointer-events:none;z-index:0}
.blk-hero::after{content:"";position:absolute;left:-120px;bottom:-190px;width:420px;height:420px;border-radius:50%;background:radial-gradient(circle at 50% 50%,color-mix(in srgb,var(--p-accent-2) 16%,transparent),transparent 68%);pointer-events:none;z-index:0}
.hero-eyebrow{display:inline-flex;align-items:center;gap:10px;font-family:var(--p-font-body);font-size:12px;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:var(--p-accent);margin-bottom:20px}
.hero-eyebrow::before{content:"";width:30px;height:2px;border-radius:2px;background:var(--p-accent)}
.hero-title{font-size:clamp(38px,4.6vw,62px);font-weight:700;letter-spacing:-0.02em;line-height:1.14;max-width:15em}
.blk.align-center .hero-title{margin-left:auto;margin-right:auto}
.hero-title em{display:inline;font-style:normal;color:var(--p-accent)}
.hero-lead{margin-top:22px;font-size:17px;line-height:1.85;color:var(--p-muted);max-width:36em}
.hero-actions{margin-top:30px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.hero-tags{margin-top:34px;display:flex;gap:10px;flex-wrap:wrap}
.hero-tags span{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border:1px solid var(--p-line);border-radius:999px;background:var(--p-card);font-size:12.5px;color:var(--p-muted)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:12px 22px;border-radius:calc(var(--p-radius,16px)*.72);background:var(--p-accent);color:var(--p-on-accent);font-size:14.5px;font-weight:650;line-height:1.2;box-shadow:0 14px 28px -20px color-mix(in srgb,var(--p-accent) 80%,transparent)}
.btn-ghost{display:inline-flex;align-items:center;gap:8px;padding:12px 10px;color:var(--p-ink);font-size:14.5px;font-weight:600;border-bottom:1.5px solid color-mix(in srgb,var(--p-ink) 24%,transparent)}

/* 文章列表 */
.post-head{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin-bottom:30px;flex-wrap:wrap}
.post-eyebrow{font-size:12px;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:var(--p-accent);margin-bottom:10px}
.post-title{font-size:clamp(26px,2.6vw,36px);font-weight:700}
.post-sub{margin-top:10px;color:var(--p-muted);font-size:15px;max-width:34em}
.post-more{color:var(--p-accent);font-size:14px;font-weight:650;white-space:nowrap}
.post-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px;text-align:left}
.post-card{display:flex;flex-direction:column;overflow:hidden;background:var(--p-card);border:1px solid var(--p-line);border-radius:var(--p-radius);transition:transform .18s ease,box-shadow .18s ease}
.post-card:hover{transform:translateY(-3px);box-shadow:0 24px 44px -34px color-mix(in srgb,var(--p-ink) 55%,transparent)}
.post-cover{position:relative;height:158px;overflow:hidden}
.post-cover::after{content:"";position:absolute;inset:0;background:linear-gradient(160deg,rgba(255,255,255,.22),transparent 46%,rgba(0,0,0,.14))}
.post-cover.c1{background:linear-gradient(135deg,var(--p-accent),color-mix(in srgb,var(--p-accent) 40%,var(--p-bg)) 58%,var(--p-accent-2))}
.post-cover.c2{background:linear-gradient(140deg,var(--p-accent-2),color-mix(in srgb,var(--p-accent-2) 35%,var(--p-bg)) 55%,var(--p-accent))}
.post-cover.c3{background:linear-gradient(150deg,color-mix(in srgb,var(--p-ink) 78%,var(--p-accent)),color-mix(in srgb,var(--p-accent) 55%,var(--p-bg)) 62%,var(--p-accent-2))}
.post-body{display:flex;flex-direction:column;gap:9px;padding:18px 18px 20px;flex:1}
.post-meta{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--p-muted)}
.post-tag{padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--p-accent) 12%,transparent);color:var(--p-accent);font-weight:650}
.post-card h3{font-size:18px;line-height:1.42;font-weight:700}
.post-excerpt{font-size:13.5px;line-height:1.75;color:var(--p-muted);flex:1}
.post-read{font-size:13px;font-weight:650;color:var(--p-accent)}

/* 引用 */
.quote{max-width:800px;margin:0 auto;padding-left:26px;border-left:3px solid var(--p-accent);text-align:left}
.quote blockquote{margin:0;font-family:var(--p-font-head);font-size:clamp(21px,2.2vw,27px);line-height:1.62;font-weight:600}
.quote figcaption{margin-top:16px;display:flex;align-items:center;gap:10px;font-size:13.5px;color:var(--p-muted)}
.quote figcaption::before{content:"";width:22px;height:2px;background:var(--p-accent)}

/* CTA 横幅 */
.cta-card{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:space-between;gap:30px;flex-wrap:wrap;padding:40px 44px;border-radius:calc(var(--p-radius) + 8px);background:linear-gradient(120deg,var(--p-accent),color-mix(in srgb,var(--p-accent) 55%,var(--p-ink)));color:var(--p-on-accent);text-align:left}
.cta-card::after{content:"";position:absolute;right:-70px;top:-90px;width:260px;height:260px;border-radius:50%;border:34px solid rgba(255,255,255,.09);pointer-events:none}
.cta-eyebrow{font-size:11.5px;font-weight:700;letter-spacing:.2em;text-transform:uppercase;opacity:.8;margin-bottom:10px}
.cta-title{font-family:var(--p-font-head);font-size:clamp(24px,2.6vw,32px);font-weight:700;line-height:1.25}
.cta-desc{margin-top:10px;font-size:14.5px;line-height:1.75;opacity:.86;max-width:34em}
.cta-btn{position:relative;z-index:1;display:inline-flex;align-items:center;gap:8px;padding:12px 22px;border-radius:999px;background:var(--p-bg);color:var(--p-ink);font-size:14px;font-weight:700;white-space:nowrap}

/* 页脚 */
.blk-footer{border-top:1px solid var(--p-line);font-size:14px;color:var(--p-muted)}
.footer-top{display:flex;align-items:flex-start;justify-content:space-between;gap:28px;flex-wrap:wrap}
.footer-brand{display:inline-flex;align-items:center;gap:9px;font-family:var(--p-font-head);font-size:20px;font-weight:700;color:var(--p-ink)}
.footer-brand::before{content:"";width:9px;height:9px;border-radius:2px;background:var(--p-accent);transform:rotate(45deg)}
.footer-note{margin-top:9px;max-width:30em;line-height:1.8;font-size:13.5px}
.footer-links{display:flex;gap:22px;flex-wrap:wrap;font-size:13.5px}
.footer-bottom{margin-top:26px;padding-top:18px;border-top:1px dashed var(--p-line);display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;font-size:12.5px;color:var(--p-muted);opacity:.9}

/* 文章标题区 */
.article-head{max-width:780px;margin:0 auto;text-align:center;padding:0 8px}
.article-kicker{display:inline-flex;align-items:center;gap:8px;padding:4px 12px;border-radius:999px;background:color-mix(in srgb,var(--p-accent) 12%,transparent);color:var(--p-accent);font-size:12px;font-weight:700;letter-spacing:.08em}
.article-title{margin-top:20px;font-size:clamp(32px,4vw,50px);font-weight:700;line-height:1.2;letter-spacing:-0.02em}
.article-meta{margin-top:20px;display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;font-size:13px;color:var(--p-muted)}
.article-meta .dot{width:3px;height:3px;border-radius:50%;background:var(--p-muted);opacity:.6}
.article-cover{margin:34px auto 0;max-width:960px;height:300px;border-radius:var(--p-radius);background:linear-gradient(135deg,var(--p-accent),color-mix(in srgb,var(--p-accent) 40%,var(--p-bg)) 55%,var(--p-accent-2));position:relative;overflow:hidden}
.article-cover::after{content:"";position:absolute;inset:0;background:radial-gradient(420px 240px at 78% 18%,rgba(255,255,255,.28),transparent 70%)}

/* 正文版式 */
.prose{max-width:740px;margin:0 auto;font-size:calc(var(--p-base-size) + 1px);line-height:1.95}
.prose-note{display:flex;align-items:flex-start;gap:8px;padding:10px 14px;margin-bottom:24px;border:1px dashed var(--p-line);border-radius:10px;background:var(--p-surface);color:var(--p-muted);font-size:12.5px;line-height:1.6}
.prose h2{font-size:26px;margin:34px 0 14px}
.prose p{margin:0 0 18px;color:color-mix(in srgb,var(--p-ink) 88%,var(--p-muted))}
.prose blockquote{margin:26px 0;padding:16px 22px;border-left:3px solid var(--p-accent);background:var(--p-surface);border-radius:0 12px 12px 0;font-family:var(--p-font-head);font-size:19px;line-height:1.7}
.prose code{padding:2px 6px;border-radius:5px;background:var(--p-surface);border:1px solid var(--p-line);font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-size:.86em}
.prose ul{margin:0 0 18px;padding-left:22px}
.prose li{margin-bottom:6px}

/* 图片画廊 */
.gallery-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.gallery-item{margin:0;overflow:hidden;border:1px solid var(--p-line);border-radius:var(--p-radius);background:var(--p-card)}
.gallery-item img{width:100%;height:176px;object-fit:cover}
.gallery-cap{padding:11px 14px;font-size:12.5px;color:var(--p-muted)}

@media (max-width:900px){
  .blk-inner{padding-left:26px;padding-right:26px}
  .post-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .gallery-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .cta-card{padding:32px}
  .article-cover{height:240px}
}
@media (max-width:600px){
  .blk-inner{padding-left:20px;padding-right:20px}
  .post-grid,.gallery-grid{grid-template-columns:1fr}
  .hero-title{font-size:36px}
  .nav-links{gap:16px;font-size:13px}
  .cta-card{padding:26px}
  .footer-top{flex-direction:column}
  .article-cover{height:180px}
  .quote{padding-left:18px}
}
`;

  /* ==========================================================================
     模板（与站点/页面主题变量、模板样式、区块样式预设）
     ========================================================================== */
  SFPE.TEMPLATES = [
    {
      id: 'morning',
      name: '晨雾',
      en: 'Editorial Morning',
      tag: '内置',
      desc: '暖纸底色配衬线标题，留白舒展的编辑手记风格，适合长文与随笔。',
      mood: '温暖 · 克制 · 长文友好',
      tokens: { bg: '#fbf7ef', surface: '#f4ecdf', ink: '#2b241b', muted: '#776b5b', accent: '#b4552b', accent2: '#2f6f66', line: '#e7ddcc', card: '#fffdf8', onAccent: '#fff8ef', headFont: 'serif', bodyFont: 'sans', radius: 16, baseSize: 16 },
      css: '.sf-page{background-image:radial-gradient(760px 380px at 88% -6%,color-mix(in srgb,var(--p-accent) 12%,transparent),transparent 70%),radial-gradient(620px 340px at -8% 28%,color-mix(in srgb,var(--p-accent-2) 8%,transparent),transparent 72%)}\n[data-sf-block-type="hero"] .sf-hero-title{font-weight:700}',
      blockStyles: {
        nav: { padY: 22, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        hero: { padY: 64, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        postList: { padY: 56, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        quote: { padY: 52, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
        cta: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        footer: { padY: 36, align: 'left', maxW: 'normal', radius: 0, bg: 'var(--p-surface)' },
        articleHeader: { padY: 52, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
        prose: { padY: 48, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
        gallery: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        custom: { padY: 40, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' }
      }
    },
    {
      id: 'ink',
      name: '墨纸',
      en: 'Ink Paper',
      tag: '内置',
      desc: '近黑与印章红的高对比配色，方正硬朗，像一份排版讲究的独立小报。',
      mood: '锐利 · 高对比 · 杂志感',
      tokens: { bg: '#f5f2ea', surface: '#ece6d8', ink: '#141311', muted: '#6b655a', accent: '#b3261e', accent2: '#2a2a2a', line: '#d8d0bf', card: '#fffefb', onAccent: '#fff7f0', headFont: 'serif', bodyFont: 'sans', radius: 3, baseSize: 16 },
      css: '.sf-page{background-image:repeating-linear-gradient(0deg,transparent 0 46px,color-mix(in srgb,var(--p-ink) 3%,transparent) 46px 47px)}\n[data-sf-block-type="hero"] .sf-hero-eyebrow{letter-spacing:.3em}\n[data-sf-block-type="hero"] .sf-hero-title{font-weight:800;letter-spacing:0}\n[data-sf-block-type="post-list"] .sf-post-card,[data-sf-block-type="gallery"] .sf-gallery-item{border-radius:2px;box-shadow:5px 5px 0 color-mix(in srgb,var(--p-ink) 16%,transparent)}\n[data-sf-block-type="hero"] .sf-hero-btn,[data-sf-block-type="cta"] .sf-cta-card,[data-sf-block-type="cta"] .sf-cta-btn,[data-sf-block-type="article-head"] .sf-article-kicker{border-radius:2px}\n[data-sf-block-type="quote"] .sf-quote{border-left-width:6px}',
      blockStyles: {
        nav: { padY: 22, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        hero: { padY: 72, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
        postList: { padY: 60, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        quote: { padY: 48, align: 'center', maxW: 'narrow', radius: 0, bg: 'transparent' },
        cta: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        footer: { padY: 34, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        articleHeader: { padY: 54, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
        prose: { padY: 48, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
        gallery: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        custom: { padY: 40, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' }
      }
    },
    {
      id: 'clay',
      name: '陶土',
      en: 'Terracotta Studio',
      tag: '内置',
      desc: '陶土橙与墨绿撞色，大圆角与无衬线粗标题，温暖而有手作气。',
      mood: '温暖 · 圆润 · 手作感',
      tokens: { bg: '#f7ede3', surface: '#f0e0d0', ink: '#3a2a21', muted: '#86695a', accent: '#c25b2b', accent2: '#2f6b5f', line: '#e8d3c1', card: '#fff9f2', onAccent: '#fff8f0', headFont: 'sans', bodyFont: 'sans', radius: 22, baseSize: 16 },
      css: '.sf-page{background-image:radial-gradient(680px 420px at 92% 8%,color-mix(in srgb,var(--p-accent) 18%,transparent),transparent 70%)}\n[data-sf-block-type="hero"] .sf-hero-title{font-weight:800;letter-spacing:-0.03em}\n[data-sf-block-type="hero"] .sf-hero-accent{background:linear-gradient(transparent 62%,color-mix(in srgb,var(--p-accent) 26%,transparent) 62%)}\n[data-sf-block-type="post-list"] .sf-post-card{border-color:transparent;box-shadow:0 22px 44px -34px color-mix(in srgb,var(--p-ink) 60%,transparent)}\n[data-sf-block-type="post-list"] .sf-post-cover{height:172px}',
      blockStyles: {
        nav: { padY: 24, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        hero: { padY: 78, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
        postList: { padY: 54, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        quote: { padY: 50, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
        cta: { padY: 52, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        footer: { padY: 38, align: 'left', maxW: 'normal', radius: 0, bg: 'var(--p-surface)' },
        articleHeader: { padY: 54, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
        prose: { padY: 48, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
        gallery: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        custom: { padY: 40, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' }
      }
    },
    {
      id: 'night',
      name: '夜航',
      en: 'Night Voyage',
      tag: '内置',
      desc: '深夜蓝底、暖橙与冷蓝双强调色，适合图片与个人随笔，沉浸而安静。',
      mood: '深色 · 沉浸 · 夜间阅读',
      tokens: { bg: '#11141b', surface: '#1a1f2a', ink: '#eef0f5', muted: '#9aa3b5', accent: '#f0a35e', accent2: '#7aa7ff', line: '#2a3140', card: '#181d27', onAccent: '#1a1207', headFont: 'serif', bodyFont: 'sans', radius: 18, baseSize: 16 },
      css: '.sf-page{background-image:radial-gradient(760px 420px at 85% -8%,color-mix(in srgb,var(--p-accent-2) 22%,transparent),transparent 68%),radial-gradient(520px 320px at 0% 30%,color-mix(in srgb,var(--p-accent) 12%,transparent),transparent 70%)}\n[data-sf-block-type="hero"] .sf-hero-accent{background:linear-gradient(96deg,var(--p-accent),var(--p-accent-2));-webkit-background-clip:text;background-clip:text;color:transparent}\n[data-sf-block-type="post-list"] .sf-post-card{box-shadow:0 24px 44px -30px rgba(0,0,0,.8)}',
      blockStyles: {
        nav: { padY: 24, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        hero: { padY: 76, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        postList: { padY: 58, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        quote: { padY: 54, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
        cta: { padY: 50, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        footer: { padY: 38, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        articleHeader: { padY: 56, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
        prose: { padY: 50, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
        gallery: { padY: 50, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
        custom: { padY: 40, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' }
      }
    }
  ];

  /* 演示用外部模板包（SiteForge v1 受限本地模板包；technical-options v0.2 T8 / §4.2 / §4.4）
     合规包只含：manifest.json + theme/tokens.json + theme/theme.css + blocks/*.html 中性区块片段
     + 可选 assets/thumbnail.*（仅展示，png/jpg/jpeg/webp/avif）；无 JS、无 .astro、无外链、无站点图片/字体资产。
     valid / errors / checks 由原型预检 SFPE.precheckTemplatePackage 计算（见文件末尾），不硬编码。 */
  function demoManifest(id, name, version, files, extra) {
    const list = files.filter(function (f) { return f !== 'manifest.json'; }).map(function (f) {
      if (/^blocks\/[a-z0-9-]+\.html$/.test(f)) return { path: f, role: 'block', blockType: f.replace(/^blocks\//, '').replace(/\.html$/, '') };
      const role = /^theme\/tokens\.json$/.test(f) ? 'tokens' : (/^theme\/theme\.css$/.test(f) ? 'theme-css' : (/^assets\/thumbnail\./.test(f) ? 'thumbnail' : 'other'));
      return { path: f, role: role };
    });
    return Object.assign({
      format: 'siteforge-page-template', formatVersion: 1, id: id, name: name, version: version,
      license: 'MIT', author: '示例演示', description: '', scope: ['site'],
      targets: [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }],
      files: list
    }, extra || {});
  }
  SFPE.DEMO_PACKAGES = [
    {
      id: 'forest',
      label: '森系手作 · Forest Zine（合规 SiteForge v1 受限包）',
      file: 'forest-zine-v1.2.zip',
      size: '46 KB',
      sizeMB: 0.046,
      summary: 'SiteForge v1 受限包：manifest.json（format=siteforge-page-template / formatVersion=1 / id / name / version / license / scope: site,page / targets / files）+ theme/tokens.json + theme/theme.css + blocks/hero.html、quote.html、cta.html（每个片段恰好一个根元素并声明 data-sf-block-type，仅使用 data-sf-field 与 sf-* 类；不含 data-sf-block / data-sf-bind）+ assets/thumbnail.png（仅展示，不写入站点）；无 JS、无 .astro、无外链、无站点图片/字体资产。',
      files: ['manifest.json', 'theme/tokens.json', 'theme/theme.css', 'blocks/hero.html', 'blocks/quote.html', 'blocks/cta.html', 'assets/thumbnail.png'],
      manifest: {
        format: 'siteforge-page-template', formatVersion: 1, id: 'forest-zine', name: '森系手作', version: '1.2.0',
        license: 'CC BY 4.0', author: '示例外部作者', description: '低饱和森林绿与陶土橙点缀，手写感下划线强调。',
        scope: ['site', 'page'],
        targets: [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }],
        thumbnail: 'assets/thumbnail.png',
        files: [
          { path: 'theme/tokens.json', role: 'tokens' },
          { path: 'theme/theme.css', role: 'theme-css' },
          { path: 'blocks/hero.html', role: 'block', blockType: 'hero' },
          { path: 'blocks/quote.html', role: 'block', blockType: 'quote' },
          { path: 'blocks/cta.html', role: 'block', blockType: 'cta' },
          { path: 'assets/thumbnail.png', role: 'thumbnail' }
        ]
      },
      template: {
        id: 'forest',
        name: '森系手作',
        en: 'Forest Zine',
        tag: '已导入',
        desc: '低饱和森林绿与陶土橙点缀，手写感下划线强调，适合生活记录与自然主题。',
        mood: '自然 · 松弛 · 生活记录',
        source: 'forest-zine-v1.2.zip',
        author: '示例外部作者',
        version: '1.2.0',
        license: 'CC BY 4.0',
        tokens: { bg: '#f3f5ec', surface: '#e7ecdc', ink: '#243024', muted: '#67755f', accent: '#4f7a4a', accent2: '#b7763c', line: '#d9e0cd', card: '#fbfcf6', onAccent: '#f6fbf1', headFont: 'serif', bodyFont: 'sans', radius: 14, baseSize: 16 },
        scope: ['site', 'page'],
        css: '.sf-page{background-image:radial-gradient(700px 380px at 90% 0%,color-mix(in srgb,var(--p-accent) 12%,transparent),transparent 70%)}\n[data-sf-block-type="hero"] .sf-hero-accent{text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--p-accent) 55%,transparent);text-decoration-thickness:6px;text-underline-offset:6px}\n[data-sf-block-type="post-list"] .sf-post-card{box-shadow:0 22px 40px -32px color-mix(in srgb,var(--p-accent) 60%,transparent)}',
        blockStyles: {
          nav: { padY: 24, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          hero: { padY: 70, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
          postList: { padY: 56, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          quote: { padY: 50, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
          cta: { padY: 50, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          footer: { padY: 36, align: 'left', maxW: 'normal', radius: 0, bg: 'var(--p-surface)' },
          articleHeader: { padY: 52, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
          prose: { padY: 48, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
          gallery: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          custom: { padY: 40, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' }
        }
      }
    },
    {
      id: 'broadsheet',
      label: '报刊网格 · Broadsheet（合规 SiteForge v1 受限包）',
      file: 'broadsheet-v0.9.zip',
      size: '38 KB',
      sizeMB: 0.038,
      summary: 'SiteForge v1 受限包：manifest.json（format/formatVersion/id/name/version/license/scope: site,page/targets/files）+ theme/tokens.json + theme/theme.css + blocks/hero.html、quote.html、cta.html（单根元素、data-sf-block-type、data-sf-field、sf-* 类；无 data-sf-block / data-sf-bind）；网格底纹、蓝色强调、无圆角；无 JS、无 .astro、无外链、无站点资产。',
      files: ['manifest.json', 'theme/tokens.json', 'theme/theme.css', 'blocks/hero.html', 'blocks/quote.html', 'blocks/cta.html'],
      manifest: {
        format: 'siteforge-page-template', formatVersion: 1, id: 'broadsheet', name: '报刊网格', version: '0.9.0',
        license: 'MIT', author: '示例外部作者', description: '报纸式网格底纹与硬朗直角，浓蓝与朱红双色。',
        scope: ['site', 'page'],
        targets: [{ framework: 'astro', contract: 'sf-contract@1', templateId: 'astro-journal', templateVersion: '>=2' }],
        files: [
          { path: 'theme/tokens.json', role: 'tokens' },
          { path: 'theme/theme.css', role: 'theme-css' },
          { path: 'blocks/hero.html', role: 'block', blockType: 'hero' },
          { path: 'blocks/quote.html', role: 'block', blockType: 'quote' },
          { path: 'blocks/cta.html', role: 'block', blockType: 'cta' }
        ]
      },
      template: {
        id: 'broadsheet',
        name: '报刊网格',
        en: 'Broadsheet',
        tag: '已导入',
        desc: '报纸式网格底纹与硬朗直角，浓蓝与朱红双色，信息密度更高。',
        mood: '硬朗 · 网格 · 报刊感',
        source: 'broadsheet-v0.9.zip',
        author: '示例外部作者',
        version: '0.9.0',
        license: 'MIT',
        tokens: { bg: '#f2efe6', surface: '#e8e3d5', ink: '#171614', muted: '#666257', accent: '#1f4fd8', accent2: '#d9432b', line: '#d5cfc0', card: '#fffdf8', onAccent: '#f5f7ff', headFont: 'sans', bodyFont: 'sans', radius: 0, baseSize: 16 },
        scope: ['site', 'page'],
        css: '.sf-page{background-image:linear-gradient(color-mix(in srgb,var(--p-ink) 5%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--p-ink) 5%,transparent) 1px,transparent 1px);background-size:32px 32px}\n[data-sf-block-type="hero"] .sf-hero-eyebrow{letter-spacing:.32em}\n[data-sf-block-type="hero"] .sf-hero-title{font-weight:800;border-top:4px solid var(--p-ink);padding-top:18px}\n[data-sf-block-type="post-list"] .sf-post-card{border-radius:0;border-top:3px solid var(--p-ink)}\n[data-sf-block-type="hero"] .sf-hero-btn,[data-sf-block-type="cta"] .sf-cta-card,[data-sf-block-type="cta"] .sf-cta-btn{border-radius:0}',
        blockStyles: {
          nav: { padY: 22, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          hero: { padY: 66, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          postList: { padY: 58, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          quote: { padY: 48, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
          cta: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          footer: { padY: 36, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          articleHeader: { padY: 52, align: 'center', maxW: 'normal', radius: 0, bg: 'transparent' },
          prose: { padY: 48, align: 'left', maxW: 'narrow', radius: 0, bg: 'transparent' },
          gallery: { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' },
          custom: { padY: 40, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent' }
        }
      }
    },
    {
      id: 'bad-script',
      label: '含脚本的模板包（应被拒绝）',
      file: 'free-theme-with-js.zip',
      size: '0.9 MB',
      sizeMB: 0.9,
      summary: '预检失败：模板包携带可执行脚本文件，且区块片段内含 <script> 与内联脚本内容。',
      files: ['manifest.json', 'theme/tokens.json', 'theme/theme.css', 'blocks/hero.html', 'assets/theme.js'],
      manifest: demoManifest('free-theme-with-js', '含脚本主题', '1.0.0', ['manifest.json', 'theme/tokens.json', 'theme/theme.css', 'blocks/hero.html', 'assets/theme.js'], { scope: ['site', 'page'] }),
      payload: {
        blocks: { hero: '<section class="hero sf-hero" data-sf-block-type="hero"><script>alert(1)</script><div class="blk-inner"><p>含脚本的片段</p></div></section>' },
        css: '[data-sf-block-type="hero"] .sf-hero-title{font-weight:700}',
        tokens: { bg: '#fbf7ef', ink: '#2b241b', accent: '#b4552b', radius: 12, baseSize: 16 }
      }
    },
    {
      id: 'bad-manifest',
      label: '缺少清单的模板包（应被拒绝）',
      file: 'mystery-style.zip',
      size: '1.2 MB',
      sizeMB: 1.2,
      summary: '预检失败：根目录缺少 manifest.json。',
      files: ['theme/tokens.json', 'theme/theme.css', 'blocks/hero.html'],
      manifest: null,
      payload: { css: '[data-sf-block-type="hero"] .sf-hero-title{font-weight:700}' }
    },
    {
      id: 'bad-traversal',
      label: '路径穿越的模板包（应被拒绝）',
      file: 'zip-slip-sample.zip',
      size: '0.6 MB',
      sizeMB: 0.6,
      summary: '预检失败：压缩包内存在越界路径。',
      files: ['manifest.json', 'theme/theme.css', '../../secrets.json'],
      manifest: demoManifest('zip-slip-sample', '路径穿越样本', '1.0.0', ['manifest.json', 'theme/theme.css', '../../secrets.json'], { scope: ['site'] }),
      payload: { css: '[data-sf-block-type="hero"] .sf-hero-title{font-weight:700}' }
    },
    {
      id: 'bad-size',
      label: '超大模板包（应被拒绝）',
      file: 'huge-bundle.zip',
      size: '18.4 MB',
      sizeMB: 18.4,
      summary: '预检失败：模板包体积超过上限。',
      files: ['manifest.json', 'theme/theme.css'],
      manifest: demoManifest('huge-bundle', '超大样本', '1.0.0', ['manifest.json', 'theme/theme.css'], { scope: ['site'] }),
      payload: { css: '[data-sf-block-type="hero"] .sf-hero-title{font-weight:700}' }
    },
    {
      id: 'bad-external',
      label: '含外链与 @import 的模板包（应被拒绝）',
      file: 'cdn-font-pack.zip',
      size: '3.1 MB',
      sizeMB: 3.1,
      summary: '预检失败：样式内使用 @import 与外部资源（远程字体），并包含站点字体资产。',
      files: ['manifest.json', 'theme/theme.css', 'fonts/NotoSerif.woff2'],
      manifest: demoManifest('cdn-font-pack', '外链样本', '1.0.0', ['manifest.json', 'theme/theme.css', 'fonts/NotoSerif.woff2'], { scope: ['site'] }),
      payload: { css: '@import url(https://cdn.example.com/font.woff2);\n[data-sf-block-type="hero"]{background-image:url(https://cdn.example.com/font.woff2)}' }
    },
    {
      id: 'bad-assets',
      label: '含 .astro 源码与站点资产的包（应被拒绝）',
      file: 'astro-theme-with-images.zip',
      size: '4.2 MB',
      sizeMB: 4.2,
      summary: '预检失败：包含 .astro 源码、站点图片与字体资产。',
      files: ['manifest.json', 'templates/index.astro', 'assets/cover.jpg', 'fonts/NotoSerif.woff2'],
      manifest: demoManifest('astro-theme-with-images', '含资产样本', '1.0.0', ['manifest.json', 'templates/index.astro', 'assets/cover.jpg', 'fonts/NotoSerif.woff2'], { scope: ['site'] }),
      payload: {}
    },
    {
      id: 'bad-css',
      label: 'CSS 选择器/消毒越界的包（应被拒绝）',
      file: 'wide-css-theme.zip',
      size: '32 KB',
      sizeMB: 0.032,
      summary: '预检失败：theme.css 使用站点类名/标签后代选择器、伪类、!important 与 [hidden] 选择器。',
      files: ['manifest.json', 'theme/theme.css'],
      manifest: demoManifest('wide-css-theme', 'CSS 越界样本', '1.0.0', ['manifest.json', 'theme/theme.css'], { scope: ['site'] }),
      payload: { css: '.tpl-wide .hero-title{color:red}\n[data-sf-block-type="hero"] .hero-title{font-weight:800}\n[data-sf-block-type="hero"] .sf-hero-title{color:red !important}\n[data-sf-block-type="hero"] [hidden]{display:none}\n[data-sf-block-type="hero"] .sf-hero-title:hover{opacity:.8}' }
    }
  ];

  /* ==========================================================================
     区块定义
     - 每个区块 = { id, type, name, hidden, style, html }
     - style 通过 CSS 变量写到区块外层；html 是区块内部的可编辑片段
     ========================================================================== */
  SFPE.MAX_WIDTH = { narrow: '760px', normal: '1080px', full: '100%' };
  SFPE.MAX_WIDTH_LABEL = { narrow: '窄版', normal: '标准', full: '全宽' };

  SFPE.STYLE_KEYS = ['padY', 'align', 'maxW', 'radius', 'bg', 'color', 'font', 'bgImage'];

  SFPE.defaultStyle = function (type) {
    const base = { padY: 48, align: 'left', maxW: 'normal', radius: 0, bg: 'transparent', color: '', font: '', bgImage: '' };
    if (type === 'quote' || type === 'prose') base.maxW = 'narrow';
    if (type === 'footer') base.bg = 'var(--p-surface)';
    if (type === 'articleHeader') { base.align = 'center'; base.padY = 52; }
    if (type === 'hero') base.padY = 64;
    if (type === 'nav') base.padY = 22;
    return base;
  };

  SFPE.BG_IMAGE_PRESETS = [
    { path: '', label: '不使用背景图' },
    { path: 'assets/art-ridge.svg', label: '晨雾山峦' },
    { path: 'assets/art-paper.svg', label: '纸感拼贴' },
    { path: 'assets/art-clay.svg', label: '陶土拱门' },
    { path: 'assets/art-dusk.svg', label: '暮色湖面' },
    { path: 'assets/art-fern.svg', label: '森系蕨叶' },
    { path: 'assets/art-night.svg', label: '夜航星河' }
  ];

  SFPE.BLOCK_TYPES = {
    nav: { name: '导航栏', icon: 'nav', group: '结构', desc: '站点标题与导航链接（来自站点信息）', fields: [], hint: '站点标题与导航链接在右侧「站点」面板统一调整；这里可以调布局、间距与颜色。' },
    hero: {
      name: 'Hero 首屏', icon: 'spark', group: '基础', desc: '大标题 + 简介 + 行动按钮',
      fields: [
        { key: 'eyebrow', label: '眉题', kind: 'text', sel: '[data-sf-field="eyebrow"]' },
        { key: 'title', label: '主标题 · 上行', kind: 'text', sel: '[data-sf-field="title"]' },
        { key: 'titleAccent', label: '主标题 · 强调行', kind: 'text', sel: '[data-sf-field="titleAccent"]' },
        { key: 'subtitle', label: '副标题 / 简介', kind: 'textarea', sel: '[data-sf-field="subtitle"]' },
        { key: 'cta', label: '主按钮文字', kind: 'text', sel: '[data-sf-field="cta"]' },
        { key: 'ctaHref', label: '主按钮链接', kind: 'attr', attr: 'href', sel: '[data-sf-field="cta"]' }
      ]
    },
    postList: {
      name: '文章列表', icon: 'grid', group: '内容', desc: '三栏文章卡片，展示最新内容', dynamic: true,
      fields: [
        { key: 'eyebrow', label: '小标签', kind: 'text', sel: '[data-sf-field="eyebrow"]' },
        { key: 'title', label: '区块标题', kind: 'text', sel: '[data-sf-field="title"]' },
        { key: 'subtitle', label: '说明文字', kind: 'textarea', sel: '[data-sf-field="subtitle"]' }
      ],
      hint: '动态内容区块（循环/表达式）：卡片中的文章标题与摘要来自文章内容，页面编辑器只调整列表的版式与样式；调序/复制/删除/显隐以模板 v2 契约为准（I-03）。'
    },
    quote: {
      name: '引用', icon: 'quote', group: '基础', desc: '一句醒目的引用或主张',
      fields: [
        { key: 'quote', label: '引用内容', kind: 'textarea', sel: '[data-sf-field="quote"]' },
        { key: 'cite', label: '出处 / 署名', kind: 'text', sel: '[data-sf-field="cite"]' }
      ]
    },
    cta: {
      name: 'CTA 横幅', icon: 'megaphone', group: '基础', desc: '引导订阅或联系的横幅',
      fields: [
        { key: 'eyebrow', label: '小标签', kind: 'text', sel: '[data-sf-field="eyebrow"]' },
        { key: 'title', label: '标题', kind: 'text', sel: '[data-sf-field="title"]' },
        { key: 'desc', label: '说明文字', kind: 'textarea', sel: '[data-sf-field="desc"]' },
        { key: 'btn', label: '按钮文字', kind: 'text', sel: '[data-sf-field="btn"]' },
        { key: 'btnHref', label: '按钮链接', kind: 'attr', attr: 'href', sel: '[data-sf-field="btn"]' }
      ]
    },
    footer: { name: '页脚', icon: 'footer', group: '结构', desc: '版权与页脚说明（来自站点信息）', fields: [], hint: '站点标题、简介与页脚版权在右侧「站点」面板统一调整；这里可以调布局、间距与颜色。' },
    articleHeader: { name: '文章标题区', icon: 'article', group: '内容', desc: '文章标题、元信息与封面（示意）', dynamic: true, fields: [], hint: '动态内容区块：标题、日期与分类来自文章数据，由 SiteForge 文章编辑器维护；这里只调整标题区的版式与样式；不可被模板替换（B-05、I-03）。' },
    prose: { name: '图文介绍', icon: 'text', group: '内容', desc: '正文字号与阅读宽度的版式容器', dynamic: true, fields: [], hint: '正文承载区块（含文章 <Content />，受保护）：正文内容由 SiteForge 文章编辑器管理；页面编辑器只调整排版、字体、颜色与间距；不可被模板替换或删除（B-05）。' },
    gallery: { name: '图片画廊', icon: 'image', group: '内容', desc: '三张图片并排展示', fields: [], hint: '示意图来自原型内置素材；真实实现中通过站点原有素材目录选图（沿用素材路径）。' },
    custom: { name: '自定义 HTML', icon: 'code', group: '结构', desc: '从源码面板写入的自由区块', fields: [], hint: '此区块来自 HTML 源码面板中 data-block 之外的自定义结构，可通过源码继续编辑。' }
  };

  /* 模板应用时永不替换的区块类型（B-05）：受保护/正文承载/动态内容/引用站点素材/共享导航页脚 */
  SFPE.TEMPLATE_PROTECTED = {
    nav: '共享导航（站点视觉信息绑定）',
    footer: '共享页脚（站点视觉信息绑定）',
    postList: '动态文章列表（循环/表达式）',
    articleHeader: '文章数据动态渲染',
    prose: '正文承载区块（<Content />）',
    gallery: '引用站点素材图片（模板不写站点资产）',
    custom: '自定义 HTML'
  };
  SFPE.isProtectedBlockType = function (type) { return Object.prototype.hasOwnProperty.call(SFPE.TEMPLATE_PROTECTED, type); };
  SFPE.TEMPLATE_REPLACEABLE = ['hero', 'quote', 'cta'];

  SFPE.BLOCK_LIBRARY_ORDER = ['hero', 'postList', 'prose', 'gallery', 'quote', 'cta', 'nav', 'footer'];

  /* ---------- 默认区块 HTML 生成 ---------- */
  const e = SFPE.esc;

  SFPE.navLinksHtml = function (brand) {
    const nav = (brand && brand.nav && brand.nav.length ? brand.nav : ['首页', '文章', '关于']);
    return nav.map(function (label, i) {
      return '<a href="#"' + (i === 0 ? ' class="is-active"' : '') + '>' + e(label) + '</a>';
    }).join('');
  };

  SFPE.heroHtml = function (opt) {
    const o = Object.assign({
      eyebrow: '本地优先的建站手记',
      title: '把想法',
      titleAccent: '织成自己的站点。',
      subtitle: '这里记录关于写作、构建与慢生活的片段。所有内容都在你自己的电脑上完成，不依赖云端。',
      cta: '阅读最新文章',
      ctaHref: '#',
      tags: ['Astro 静态站点', '本地构建', '每周更新']
    }, opt || {});
    const tags = (o.tags || []).map(function (t) { return '<span>' + e(t) + '</span>'; }).join('');
    return '<div class="blk-inner">' +
      '<p class="hero-eyebrow sf-hero-eyebrow" data-sf-field="eyebrow">' + e(o.eyebrow) + '</p>' +
      '<h1 class="hero-title sf-hero-title"><span data-sf-field="title">' + e(o.title) + '</span><br><em class="sf-hero-accent" data-sf-field="titleAccent">' + e(o.titleAccent) + '</em></h1>' +
      '<p class="hero-lead sf-hero-lead" data-sf-field="subtitle">' + e(o.subtitle) + '</p>' +
      '<div class="hero-actions sf-hero-actions"><a class="btn sf-hero-btn" href="' + e(o.ctaHref || '#') + '" data-sf-field="cta">' + e(o.cta) + '</a><a class="btn-ghost sf-hero-ghost" href="#">关于这个站点 →</a></div>' +
      (tags ? '<div class="hero-tags sf-hero-tags">' + tags + '</div>' : '') +
      '</div>';
  };

  SFPE.defaultBlockHtml = function (type, site) {
    const brand = (site && site.brand) || { title: '我的站点', tagline: '记录与构建', footer: '© 2026 我的站点', nav: ['首页', '文章', '关于'] };
    switch (type) {
      case 'nav':
        return '<div class="blk-inner">' +
          '<a class="nav-brand" href="#" data-bind="site.title">' + e(brand.title) + '</a>' +
          '<nav class="nav-links" data-bind="site.nav" aria-label="主导航">' + SFPE.navLinksHtml(brand) + '</nav>' +
          '</div>';
      case 'hero':
        return SFPE.heroHtml();
      case 'postList':
        return '<div class="blk-inner">' +
          '<div class="post-head sf-post-head"><div>' +
          '<p class="post-eyebrow sf-post-eyebrow" data-sf-field="eyebrow">最新文章</p>' +
          '<h2 class="post-title sf-post-title" data-sf-field="title">近期写下的</h2>' +
          '<p class="post-sub sf-post-sub" data-sf-field="subtitle">把零散的念头整理成文，慢慢积累成自己的知识花园。</p>' +
          '</div><a class="post-more sf-post-more" href="#">查看全部文章 →</a></div>' +
          '<div class="post-grid sf-post-grid">' +
          '<article class="post-card sf-post-card"><div class="post-cover c1 sf-post-cover"></div><div class="post-body sf-post-body"><div class="post-meta sf-post-meta"><span class="post-tag sf-post-tag">随笔</span><span>2026-12-08</span></div><h3 class="sf-post-title">在本地，把想法慢慢织成站点</h3><p class="post-excerpt sf-post-excerpt">不追热点、不赶进度，用一台电脑和一个安静的周末，搭一个真正属于自己的角落。</p><span class="post-read sf-post-read">阅读全文 →</span></div></article>' +
          '<article class="post-card sf-post-card"><div class="post-cover c2 sf-post-cover"></div><div class="post-body sf-post-body"><div class="post-meta sf-post-meta"><span class="post-tag sf-post-tag">构建</span><span>2026-11-26</span></div><h3 class="sf-post-title">为什么我把博客搬回了自己的电脑</h3><p class="post-excerpt sf-post-excerpt">从托管平台回到本地优先：构建、备份与发布重新变成一件看得见、摸得着的事。</p><span class="post-read sf-post-read">阅读全文 →</span></div></article>' +
          '<article class="post-card sf-post-card"><div class="post-cover c3 sf-post-cover"></div><div class="post-body sf-post-body"><div class="post-meta sf-post-meta"><span class="post-tag sf-post-tag">生活</span><span>2026-11-12</span></div><h3 class="sf-post-title">周末的陶艺课与慢下来的下午</h3><p class="post-excerpt sf-post-excerpt">手在泥里转的时候，脑子反而安静下来。一些关于耐心与成形的碎片记录。</p><span class="post-read sf-post-read">阅读全文 →</span></div></article>' +
          '</div></div>';
      case 'quote':
        return '<div class="blk-inner"><figure class="quote sf-quote">' +
          '<blockquote class="sf-quote-text" data-sf-field="quote">“好的页面不是装饰出来的，而是把重要的东西放在它该在的位置。”</blockquote>' +
          '<figcaption class="sf-quote-cite" data-sf-field="cite">—— 站点主人的编辑手记</figcaption>' +
          '</figure></div>';
      case 'cta':
        return '<div class="blk-inner"><div class="cta-card sf-cta-card"><div>' +
          '<p class="cta-eyebrow sf-cta-eyebrow" data-sf-field="eyebrow">保持联系</p>' +
          '<h2 class="cta-title sf-cta-title" data-sf-field="title">有新文章时，第一时间告诉你</h2>' +
          '<p class="cta-desc sf-cta-desc" data-sf-field="desc">每月一两封信，只分享真正写完的文章与近况。不群发，不打扰。</p>' +
          '</div><a class="cta-btn sf-cta-btn" href="#" data-sf-field="btn">订阅更新 →</a></div></div>';
      case 'footer':
        return '<div class="blk-inner">' +
          '<div class="footer-top"><div>' +
          '<span class="footer-brand" data-bind="site.title">' + e(brand.title) + '</span>' +
          '<p class="footer-note" data-bind="site.tagline">' + e(brand.tagline) + '</p>' +
          '</div><nav class="footer-links" aria-label="页脚导航"><a href="#">首页</a><a href="#">文章归档</a><a href="#">关于</a><a href="#">RSS</a></nav></div>' +
          '<div class="footer-bottom"><span data-bind="site.footer">' + e(brand.footer) + '</span><span>由 SiteForge 构建 · 本地优先</span></div>' +
          '</div>';
      case 'articleHeader':
        return '<div class="blk-inner"><header class="article-head sf-article-head">' +
          '<span class="article-kicker sf-article-kicker">技术随笔</span>' +
          '<h1 class="article-title">在本地，把想法慢慢织成站点</h1>' +
          '<div class="article-meta"><span>2026-12-08</span><span class="dot"></span><span>约 6 分钟阅读</span><span class="dot"></span><span>' + e(brand.title) + '</span></div>' +
          '<div class="article-cover" role="img" aria-label="文章封面示意图"></div>' +
          '</header></div>';
      case 'prose':
        return '<div class="blk-inner"><article class="prose">' +
          '<p class="prose-note">版式示意：文章正文由 SiteForge 文章编辑器管理；页面编辑器只调整这里的排版、字体、颜色与间距。</p>' +
          '<p>每一篇文章的正文都在 SiteForge 的 Markdown 编辑器里完成。页面编辑器不会读取或改写正文内容，它只负责决定这些文字以怎样的方式被呈现。</p>' +
          '<h2>为什么要把版式和内容分开</h2>' +
          '<p>当你想让所有文章页看起来更舒服时，只需要在这里调整一次；而每一篇文章写了什么，依然由你自己在文章编辑器里决定。</p>' +
          '<blockquote>视觉层的变化应当是可撤销、可预览的；内容层的积累则应当是缓慢而确定的。</blockquote>' +
          '<p>在真实构建预览里，你会看到这些样式应用在真实文章上的效果；而当前画布中的正文只是占位示意。</p>' +
          '<ul><li>正文字号、行高与阅读宽度</li><li>引用、代码块与列表的样式</li><li>标题层级之间的节奏</li></ul>' +
          '</article></div>';
      case 'gallery':
        return '<div class="blk-inner"><div class="gallery-grid sf-gallery-grid">' +
          '<figure class="gallery-item sf-gallery-item"><img src="assets/art-ridge.svg" alt="晨雾山峦插画"><figcaption class="gallery-cap sf-gallery-cap">清晨的山脊线</figcaption></figure>' +
          '<figure class="gallery-item sf-gallery-item"><img src="assets/art-clay.svg" alt="陶土拱门插画"><figcaption class="gallery-cap sf-gallery-cap">周末的陶艺练习</figcaption></figure>' +
          '<figure class="gallery-item sf-gallery-item"><img src="assets/art-dusk.svg" alt="暮色湖面插画"><figcaption class="gallery-cap sf-gallery-cap">傍晚散步的湖面</figcaption></figure>' +
          '</div></div>';
      default:
        return '<div class="blk-inner"><p>自定义区块内容。</p></div>';
    }
  };

  /* ---------- 模板包内的中性 HTML 区块片段（SiteForge v1：blocks/*.html） ----------
     T8 片段规则：每个片段恰好一个根元素并声明 data-sf-block-type；不得携带 data-sf-block /
     data-sf-required / data-sf-replaceable / data-sf-bind；仅允许 data-sf-field / data-sf-image、
     sf-* 类与白名单 {{site.*}} 占位符；无脚本/外链/.astro 表达式。模板只替换可替换的静态视觉区块
     （Hero / 引用 / CTA），导航、页脚、文章列表、文章标题区、正文容器与图片画廊为受保护/动态区块（B-05）。 */
  SFPE.quoteHtml = function (o) {
    return '<div class="blk-inner"><figure class="quote sf-quote">' +
      '<blockquote class="sf-quote-text" data-sf-field="quote">' + e(o.quote) + '</blockquote>' +
      '<figcaption class="sf-quote-cite" data-sf-field="cite">' + e(o.cite) + '</figcaption>' +
      '</figure></div>';
  };
  SFPE.ctaHtml = function (o) {
    return '<div class="blk-inner"><div class="cta-card sf-cta-card"><div>' +
      '<p class="cta-eyebrow sf-cta-eyebrow" data-sf-field="eyebrow">' + e(o.eyebrow) + '</p>' +
      '<h2 class="cta-title sf-cta-title" data-sf-field="title">' + e(o.title) + '</h2>' +
      '<p class="cta-desc sf-cta-desc" data-sf-field="desc">' + e(o.desc) + '</p>' +
      '</div><a class="cta-btn sf-cta-btn" href="#" data-sf-field="btn">' + e(o.btn) + '</a></div></div>';
  };
  /* 模板片段根元素：恰好一个顶层元素 + data-sf-block-type（不得含 data-sf-block / data-sf-bind）。
     应用时由原型取根元素 innerHTML 写入目标区块；渲染包装器保留目标块的 data-sf-block ID 与 data-sf-block-type。 */
  SFPE.wrapTemplateBlock = function (type, inner) {
    const rootClass = { hero: 'hero sf-hero', quote: 'quote-section sf-quote-section', cta: 'cta-section sf-cta-section' }[type] || 'sf-block';
    return '<section class="' + rootClass + '" data-sf-block-type="' + e(type) + '">' + inner + '</section>';
  };

  SFPE.TEMPLATE_BLOCK_COPY = {
    morning: {
      hero: { eyebrow: '本地优先的建站手记', title: '把想法', titleAccent: '织成自己的站点。', subtitle: '这里记录关于写作、构建与慢生活的片段。所有内容都在你自己的电脑上完成，不依赖云端。', cta: '阅读最新文章', tags: ['Astro 静态站点', '本地构建', '每周更新'] },
      quote: { quote: '好的页面不是装饰出来的，而是把重要的东西放在它该在的位置。', cite: '—— 站点主人的编辑手记' },
      cta: { eyebrow: '保持联系', title: '有新文章时，第一时间告诉你', desc: '每月一两封信，只分享真正写完的文章与近况。不群发，不打扰。', btn: '订阅更新 →' }
    },
    ink: {
      hero: { eyebrow: '独立小报 · 第 01 期', title: '把事实', titleAccent: '排成有分量的字。', subtitle: '一页一版，一周一刊：关于城市、书与手艺的长篇记录。', cta: '阅读本期', tags: ['周刊', '长文', '独立出版'] },
      quote: { quote: '排版不是装饰，而是让读者知道该先看哪里。', cite: '—— 编辑部手记' },
      cta: { eyebrow: '订阅本期', title: '每周一封，读到完整长文', desc: '不追热点，只把一件事讲透。随时可以退订。', btn: '订阅周刊 →' }
    },
    clay: {
      hero: { eyebrow: '手作 · 日常', title: '一双手，', titleAccent: '把日子过成器物。', subtitle: '小批量手作陶器与周末开放日。每一件都留下手指的痕迹，也保留一点不完美。', cta: '预约周末开放日', tags: ['手作陶器', '小批量', '周末开放'] },
      quote: { quote: '泥土会记住手的力度，器物会记住使用它的人。', cite: '—— 陶土工作室' },
      cta: { eyebrow: '周末开放日', title: '来工作室坐坐，捏一只自己的杯子', desc: '每周六下午，限 6 人。材料与烧制都包含在内。', btn: '查看开放日 →' }
    },
    night: {
      hero: { eyebrow: '夜航手记', title: '在安静的深夜，', titleAccent: '写一点真的东西。', subtitle: '关于阅读、远行与独处的片段，适合在夜里慢慢读完。', cta: '开始阅读', tags: ['夜读', '随笔', '慢更新'] },
      quote: { quote: '夜晚不是白天的结束，而是另一种清醒的开始。', cite: '—— 夜航手记' },
      cta: { eyebrow: '夜航来信', title: '每月一封深夜来信', desc: '只在新文章写完后寄出，没有固定日期。', btn: '订阅来信 →' }
    },
    forest: {
      hero: { eyebrow: '森系手作 · 生活记录', title: '把日子，', titleAccent: '过成一片慢慢生长的森林。', subtitle: '低饱和的绿与陶土橙，记录手作、植物与四季的小事。', cta: '读读最近的记录', tags: ['生活记录', '手作', '植物'] },
      quote: { quote: '慢慢来，比较快；像一棵树那样生长。', cite: '—— 森林手记' },
      cta: { eyebrow: '一起记录', title: '把你的四季也写下来', desc: '每月一次主题记录，分享手作与植物。', btn: '加入记录 →' }
    },
    broadsheet: {
      hero: { eyebrow: 'THE DAILY GRID · 第 12 期', title: '今天的世界，', titleAccent: '值得被认真排版。', subtitle: '网格、浓蓝与朱红：一份信息密度更高的个人报刊。', cta: '阅读本期头条', tags: ['个人报刊', '评论', '每周更新'] },
      quote: { quote: '版面的秩序，就是思考的秩序。', cite: '—— 报刊编辑手记' },
      cta: { eyebrow: '订阅报刊', title: '每周一版，准时送达', desc: '把一周里值得留下的信息整理成一版。', btn: '订阅周报 →' }
    }
  };
  SFPE.TEMPLATE_BLOCKS = {};
  Object.keys(SFPE.TEMPLATE_BLOCK_COPY).forEach(function (id) {
    const c = SFPE.TEMPLATE_BLOCK_COPY[id];
    SFPE.TEMPLATE_BLOCKS[id] = {
      hero: SFPE.wrapTemplateBlock('hero', SFPE.heroHtml(c.hero)),
      quote: SFPE.wrapTemplateBlock('quote', SFPE.quoteHtml(c.quote)),
      cta: SFPE.wrapTemplateBlock('cta', SFPE.ctaHtml(c.cta))
    };
  });
  SFPE.TEMPLATES.forEach(function (t) { if (SFPE.TEMPLATE_BLOCKS[t.id]) t.blocks = SFPE.TEMPLATE_BLOCKS[t.id]; });
  SFPE.DEMO_PACKAGES.forEach(function (p) {
    if (p.template && SFPE.TEMPLATE_BLOCKS[p.id]) p.template.blocks = SFPE.TEMPLATE_BLOCKS[p.id];
    if (p.template) p.payload = { blocks: p.template.blocks, css: p.template.css, tokens: p.template.tokens };
  });

  /* ==========================================================================
     初始站点（全部为原型假数据）
     ========================================================================== */
  let idSeq = 0;
  SFPE.newBlockId = function (type) {
    idSeq += 1;
    return (type || 'blk') + '_' + Date.now().toString(36).slice(-4) + '_' + idSeq;
  };

  SFPE.makeBlock = function (type, site, opt) {
    const o = opt || {};
    const html = o.html != null ? o.html : SFPE.defaultBlockHtml(type, site);
    return {
      id: o.id || SFPE.newBlockId(type),
      type: type,
      name: o.name || (SFPE.BLOCK_TYPES[type] ? SFPE.BLOCK_TYPES[type].name : '区块'),
      hidden: !!o.hidden,
      style: Object.assign(SFPE.defaultStyle(type), o.style || {}),
      html: html
    };
  };

  SFPE.buildInitialSites = function () {
    const C = SFPE.clone;
    const morning = SFPE.TEMPLATES[0];
    const clay = SFPE.TEMPLATES[2];
    const night = SFPE.TEMPLATES[3];

    const shanjianBrand = { title: '山间笔记', tagline: '记录慢一点的思考与构建，把零散的念头整理成文。', footer: '© 2026 山间笔记 · 保留所有权利', nav: ['首页', '文章', '关于'] };
    const shanjian = {
      id: 'shanjian',
      name: '山间笔记',
      desc: '记录慢一点的思考与构建',
      framework: 'Astro（内置模板 v2 站点 · sf-contract:1）',
      level: 'L1',
      levelName: '完整支持（模板 v2）',
      levelDesc: '模板 v2 站点（data-sf-* 标记契约、sf-custom.css 托管段）：可区块可视化编辑、应用模板（整站 / 仅当前页面标记区块替换）、编辑 HTML/CSS 源码、调整整站主题变量、真实构建预览、保存与回滚。',
      templateContract: 'sf-contract:1',
      path: 'demo://sites/shan-jian',
      cssFile: 'src/styles/global.css',
      brandFile: 'src/data/site.json',
      templateId: 'morning',
      tokens: C(morning.tokens),
      customCss: morning.css,
      brand: C(shanjianBrand),
      pages: []
    };
    shanjian.pages = [
      {
        id: 'home', name: '首页', file: 'src/pages/index.astro', kind: 'page', scope: '仅影响首页',
        desc: '站点门面：Hero 首屏、文章列表、引用与订阅入口',
        blocks: [
          SFPE.makeBlock('nav', shanjian, { id: 'home_nav' }),
          SFPE.makeBlock('hero', shanjian, { id: 'home_hero', style: { padY: 64 } }),
          SFPE.makeBlock('postList', shanjian, { id: 'home_posts', style: { padY: 56 } }),
          SFPE.makeBlock('quote', shanjian, { id: 'home_quote', style: { padY: 52, maxW: 'narrow' } }),
          SFPE.makeBlock('footer', shanjian, { id: 'home_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      },
      {
        id: 'article', name: '文章详情页', file: 'src/layouts/Base.astro', kind: 'layout', scope: '共享布局 · 影响全站所有文章页',
        desc: '文章标题区、正文排版与页脚，由共享布局 Base.astro 统一控制',
        blocks: [
          SFPE.makeBlock('nav', shanjian, { id: 'article_nav' }),
          SFPE.makeBlock('articleHeader', shanjian, { id: 'article_head', style: { padY: 52, align: 'center' } }),
          SFPE.makeBlock('prose', shanjian, { id: 'article_prose', style: { padY: 48, maxW: 'narrow' } }),
          SFPE.makeBlock('footer', shanjian, { id: 'article_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      },
      {
        id: 'about', name: '关于页', file: 'src/pages/about.astro', kind: 'page', scope: '仅影响关于页',
        desc: '介绍自己与这个站点，包含一段介绍与订阅入口',
        blocks: [
          SFPE.makeBlock('nav', shanjian, { id: 'about_nav' }),
          SFPE.makeBlock('hero', shanjian, {
            id: 'about_hero',
            style: { padY: 60, align: 'left' },
            html: SFPE.heroHtml({ eyebrow: '关于', title: '你好，', titleAccent: '我是这个站点的作者。', subtitle: '白天写代码，晚上写字。这里收集我在构建、阅读与生活里的片段，也记录一个站点如何慢慢长成自己的样子。', cta: '看看最新文章', ctaHref: '#', tags: ['写作者', '独立构建', '慢生活'] })
          }),
          SFPE.makeBlock('prose', shanjian, { id: 'about_prose', style: { padY: 44, maxW: 'narrow' } }),
          SFPE.makeBlock('cta', shanjian, { id: 'about_cta', style: { padY: 48 } }),
          SFPE.makeBlock('footer', shanjian, { id: 'about_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      },
      {
        id: 'notfound', name: '404 页', file: 'src/pages/404.astro', kind: 'page', scope: '仅影响 404 页',
        desc: '访问不存在的页面时展示的提示与返回入口',
        blocks: [
          SFPE.makeBlock('nav', shanjian, { id: 'nf_nav' }),
          SFPE.makeBlock('hero', shanjian, {
            id: 'nf_hero',
            style: { padY: 96, align: 'center' },
            html: SFPE.heroHtml({ eyebrow: '404 · 页面走丢了', title: '这条小路', titleAccent: '暂时没有通向任何地方。', subtitle: '你访问的页面可能已经被移动或删除。不如回到首页，继续慢慢逛。', cta: '回到首页', ctaHref: '#', tags: [] })
          }),
          SFPE.makeBlock('footer', shanjian, { id: 'nf_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      }
    ];

    /* L1-old：旧版内置模板站点（无 sf-contract:1 标记）。按 T2 降级为源码 + CSS + 预览 + 保存，不提供区块可视化与模板应用。 */
    const oldBrand = { title: '山间旧站', tagline: '一个使用旧版内置模板的既有站点。', footer: '© 2025 山间旧站 · 保留所有权利', nav: ['首页', '文章', '关于'] };
    const oldsite = {
      id: 'oldsite',
      name: '山间旧站（旧模板）',
      desc: '既有 Astro 站点，使用旧版内置模板（无标记契约）',
      framework: 'Astro（旧版内置模板 · 无 sf-contract:1 标记）',
      level: 'L1-old',
      levelName: '旧模板降级 · 源码/CSS',
      levelDesc: '旧版内置模板站点（无 sf-contract:1 标记；现有内置模板站点大概率属于此类）。已确认口径 T2：MVP 降级为源码（.astro 模板主体，frontmatter 只读）+ CSS + 预览 + 保存/回滚；不提供区块可视化与模板应用；可选「升级标记」列 P1（升级前先快照）。',
      legacyTemplate: true,
      sourceOnly: true,
      path: 'demo://sites/shan-jian-old',
      cssFile: 'src/styles/global.css',
      brandFile: 'src/data/site.json',
      templateId: 'morning',
      tokens: C(morning.tokens),
      customCss: morning.css,
      brand: C(oldBrand),
      pages: []
    };
    oldsite.pages = [
      {
        id: 'home', name: '首页', file: 'src/pages/index.astro', kind: 'page', scope: '仅影响首页',
        desc: '旧版模板首页：Hero、文章列表与页脚（仅源码/CSS 编辑）',
        blocks: [
          SFPE.makeBlock('nav', oldsite, { id: 'old_nav' }),
          SFPE.makeBlock('hero', oldsite, {
            id: 'old_hero',
            style: { padY: 60, align: 'left' },
            html: SFPE.heroHtml({ eyebrow: '旧版模板 · 未升级', title: '这里记录着', titleAccent: '慢慢写下的日常。', subtitle: '这个站点使用旧版内置模板，尚未带 data-sf-* 标记契约；MVP 中只能直接编辑 .astro 模板主体与 CSS。', cta: '阅读文章', ctaHref: '#', tags: ['旧模板站点', '仅源码/CSS'] })
          }),
          SFPE.makeBlock('postList', oldsite, { id: 'old_posts', style: { padY: 56 } }),
          SFPE.makeBlock('footer', oldsite, { id: 'old_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      },
      {
        id: 'article', name: '文章详情页', file: 'src/layouts/Base.astro', kind: 'layout', scope: '共享布局 · 影响全站所有文章页',
        desc: '文章标题区、正文排版与页脚（共享布局，仅源码/CSS 编辑）',
        blocks: [
          SFPE.makeBlock('nav', oldsite, { id: 'old_article_nav' }),
          SFPE.makeBlock('articleHeader', oldsite, { id: 'old_article_head', style: { padY: 52, align: 'center' } }),
          SFPE.makeBlock('prose', oldsite, { id: 'old_article_prose', style: { padY: 48, maxW: 'narrow' } }),
          SFPE.makeBlock('footer', oldsite, { id: 'old_article_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      }
    ];

    const taotuBrand = { title: '陶土工作室', tagline: '一双手、一团泥，和慢慢成形的器物。', footer: '© 2026 陶土工作室 · 周末开放', nav: ['首页', '作品', '开放日'] };
    const taotu = {
      id: 'taotu',
      name: '陶土工作室',
      desc: '手作陶器与周末开放日',
      framework: '静态 HTML / CSS（无构建）',
      level: 'L2b',
      levelName: '源码/CSS 支持',
      levelDesc: '普通静态 HTML/CSS 项目（X5 收窄）：MVP 只做源码 + CSS/主题 token（:root 变量）+ 预览 + 保存/回滚；启发式区块编辑与模板应用列 P1，当前不提供区块可视化与模板应用。',
      sourceOnly: true,
      path: 'demo://sites/taotu-studio',
      cssFile: 'styles.css',
      brandFile: 'site.json',
      templateId: 'clay',
      tokens: C(clay.tokens),
      customCss: clay.css,
      brand: C(taotuBrand),
      pages: []
    };
    taotu.pages = [
      {
        id: 'home', name: '首页', file: 'index.html', kind: 'page', scope: '仅影响首页',
        desc: '工作室首页：Hero、作品画廊与开放日邀请',
        blocks: [
          SFPE.makeBlock('nav', taotu, { id: 'tt_nav' }),
          SFPE.makeBlock('hero', taotu, {
            id: 'tt_hero',
            style: { padY: 76, align: 'center' },
            html: SFPE.heroHtml({ eyebrow: '陶土工作室 · 周末开放', title: '一双手，', titleAccent: '把泥土捏成日常。', subtitle: '小批量手作陶器：杯、碗与花器。每一件都留下手指的痕迹，也保留一点不完美。', cta: '预约周末开放日', ctaHref: '#', tags: ['手作陶器', '小批量', '周末开放'] })
          }),
          SFPE.makeBlock('gallery', taotu, { id: 'tt_gallery', style: { padY: 52 } }),
          SFPE.makeBlock('cta', taotu, { id: 'tt_cta', style: { padY: 48 } }),
          SFPE.makeBlock('footer', taotu, { id: 'tt_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      },
      {
        id: 'about', name: '关于工作室', file: 'about.html', kind: 'page', scope: '仅影响关于页',
        desc: '讲述工作室的故事与开放日信息',
        blocks: [
          SFPE.makeBlock('nav', taotu, { id: 'tt_about_nav' }),
          SFPE.makeBlock('hero', taotu, {
            id: 'tt_about_hero',
            style: { padY: 60, align: 'left' },
            html: SFPE.heroHtml({ eyebrow: '关于工作室', title: '从一只', titleAccent: '不太圆的杯子开始。', subtitle: '陶土工作室始于 2024 年冬天。我们相信手作的温度，也相信慢一点做出来的东西更耐看。', cta: '查看开放日时间', ctaHref: '#', tags: ['2024 年成立', '两人工作室'] })
          }),
          SFPE.makeBlock('prose', taotu, { id: 'tt_about_prose', style: { padY: 44, maxW: 'narrow' } }),
          SFPE.makeBlock('footer', taotu, { id: 'tt_about_footer', style: { padY: 36, bg: 'var(--p-surface)' } })
        ]
      }
    ];

    /* L3：Hexo/Hugo 等框架主题差异大，MVP 仅识别 + 只读说明（T3） */
    const zhuying = {
      id: 'zhuying',
      name: '竹影博客（Hexo）',
      desc: 'Hexo 主题博客，L3 仅识别与只读说明',
      framework: 'Hexo（L3 有限）',
      level: 'L3',
      levelName: '仅识别 · 只读说明',
      levelDesc: 'Hexo/Hugo/VitePress/Docusaurus/Gatsby 等框架的主题与布局差异大。已确认口径 T3：MVP 仅识别并说明不可视觉编辑的原因，不读取也不写入任何文件；主题 CSS/源码编辑列 P1 再评估。',
      path: 'demo://sites/zhuying-hexo',
      cssFile: 'themes/paper/source/css/style.css',
      brandFile: '_config.yml',
      templateId: 'morning',
      tokens: C(morning.tokens),
      customCss: '',
      brand: { title: '竹影博客', tagline: '读书与代码', footer: '© 2026 竹影', nav: ['首页', '归档', '关于'] },
      pages: []
    };

    const linjian = {
      id: 'linjian',
      name: '林间作品集',
      desc: 'Vite + React 单页作品集',
      framework: 'Vite（组件驱动 SPA）',
      level: 'L4',
      levelName: '不支持视觉编辑',
      levelDesc: '组件驱动 SPA，无法定位页面与样式源文件。编辑器不会读写该项目的任何文件，你仍可返回 SiteForge 正常使用。',
      path: 'demo://sites/linjian-portfolio',
      cssFile: 'src/styles.css',
      brandFile: 'site.json',
      templateId: 'night',
      tokens: C(night.tokens),
      customCss: '',
      brand: { title: '林间作品集', tagline: '设计与代码之间', footer: '© 2026 林间', nav: ['作品', '关于'] },
      pages: []
    };

    return { shanjian: shanjian, oldsite: oldsite, taotu: taotu, zhuying: zhuying, linjian: linjian };
  };

  /* 站点列表顺序 */
  SFPE.SITE_ORDER = ['shanjian', 'oldsite', 'taotu', 'zhuying', 'linjian'];

  /* 内置插画素材（与 assets/*.svg 相同的本地矢量图；渲染进沙箱 iframe / 新窗口预览时转成 data URI，避免任何网络请求） */
  SFPE.ASSET_SVG = {
    'assets/art-ridge.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6e0c6"/><stop offset=".55" stop-color="#ecbb92"/><stop offset="1" stop-color="#cf8353"/></linearGradient></defs><rect width="800" height="520" fill="url(#a)"/><circle cx="588" cy="146" r="64" fill="#fcecd2" opacity=".92"/><circle cx="588" cy="146" r="96" fill="#fcecd2" opacity=".22"/><path d="M0 328C120 286 224 320 334 298S560 248 800 300V520H0Z" fill="#bf7248" opacity=".78"/><path d="M0 392C150 342 282 402 432 362S664 340 800 382V520H0Z" fill="#964f2c" opacity=".9"/><path d="M0 452C170 420 304 462 474 432S684 432 800 452V520H0Z" fill="#5d311d"/><path d="M0 492C200 474 420 496 800 482V520H0Z" fill="#3c1e11"/></svg>',
    'assets/art-dusk.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c3a56"/><stop offset=".5" stop-color="#7b5e73"/><stop offset=".82" stop-color="#e2955f"/><stop offset="1" stop-color="#f2bd7f"/></linearGradient><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0ac6d"/><stop offset=".4" stop-color="#9d6a64"/><stop offset="1" stop-color="#2f3a55"/></linearGradient></defs><rect width="800" height="520" fill="url(#a)"/><circle cx="420" cy="318" r="58" fill="#ffe1ad" opacity=".95"/><circle cx="420" cy="318" r="104" fill="#ffd599" opacity=".18"/><path d="M0 360C120 336 210 352 320 342S560 330 800 352V520H0Z" fill="#3d3a58" opacity=".85"/><rect y="378" width="800" height="142" fill="url(#b)"/><g stroke="#ffe2b4" stroke-linecap="round" opacity=".65"><path d="M340 398h160" stroke-width="5"/><path d="M362 416h116" stroke-width="4"/><path d="M388 434h64" stroke-width="3"/><path d="M402 452h36" stroke-width="2.4"/></g><path d="M0 440C80 424 170 438 250 448S300 470 230 520H0Z" fill="#232a40"/><path d="M800 430C720 416 640 432 566 446S510 476 580 520H800Z" fill="#1d2337"/></svg>',
    'assets/art-paper.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice"><rect width="800" height="520" fill="#f1e7d4"/><g stroke="#c9b591" stroke-width="1.4" opacity=".65"><path d="M0 86H800M0 172H800M0 258H800M0 344H800M0 430H800M100 0V520M200 0V520M300 0V520M400 0V520M500 0V520M600 0V520M700 0V520"/></g><circle cx="520" cy="205" r="136" fill="#b4552b"/><circle cx="520" cy="205" r="86" fill="#f1e7d4"/><rect x="118" y="122" width="196" height="240" fill="#25211c" transform="rotate(-6 216 242)"/><rect x="152" y="160" width="128" height="26" fill="#f1e7d4" transform="rotate(-6 216 242)"/><rect x="152" y="204" width="96" height="12" fill="#b4552b" transform="rotate(-6 216 242)"/><path d="M118 438H682" stroke="#25211c" stroke-width="10"/><path d="M118 462H498" stroke="#b4552b" stroke-width="10"/><circle cx="672" cy="388" r="26" fill="none" stroke="#25211c" stroke-width="7"/></svg>',
    'assets/art-fern.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef2e2"/><stop offset="1" stop-color="#cdd9bf"/></linearGradient></defs><rect width="800" height="520" fill="url(#a)"/><circle cx="628" cy="126" r="74" fill="#f8f0cf" opacity=".9"/><g fill="none" stroke="#3f6844" stroke-width="10" stroke-linecap="round"><path d="M180 520C190 380 230 260 330 130"/><path d="M360 520C370 420 420 330 500 260"/></g><g fill="#4f7a4a"><ellipse cx="228" cy="352" rx="58" ry="18" transform="rotate(-32 228 352)"/><ellipse cx="284" cy="282" rx="52" ry="16" transform="rotate(-44 284 282)"/><ellipse cx="334" cy="220" rx="44" ry="14" transform="rotate(-52 334 220)"/><ellipse cx="392" cy="166" rx="36" ry="12" transform="rotate(-64 392 166)"/><ellipse cx="176" cy="420" rx="62" ry="18" transform="rotate(-16 176 420)"/></g><g fill="#7a9c6a"><ellipse cx="300" cy="372" rx="52" ry="15" transform="rotate(24 300 372)"/><ellipse cx="352" cy="318" rx="46" ry="14" transform="rotate(18 352 318)"/><ellipse cx="250" cy="440" rx="58" ry="16" transform="rotate(10 250 440)"/><ellipse cx="500" cy="330" rx="46" ry="14" transform="rotate(-42 500 330)"/></g><path d="M0 486C180 470 340 500 800 468V520H0Z" fill="#35573c" opacity=".85"/></svg>',
    'assets/art-clay.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f8e6d3"/><stop offset="1" stop-color="#e9c3a2"/></linearGradient><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#cf6a37"/><stop offset="1" stop-color="#96421d"/></linearGradient></defs><rect width="800" height="520" fill="url(#a)"/><circle cx="652" cy="112" r="56" fill="#fff3e0" opacity=".85"/><path d="M120 520V262A110 110 0 0 1 340 262V520Z" fill="url(#b)"/><path d="M270 520V318A84 84 0 0 1 438 318V520Z" fill="#e7b184"/><path d="M400 520V256A96 96 0 0 1 592 256V520Z" fill="#2f6b5f"/><path d="M560 520V368A62 62 0 0 1 684 368V520Z" fill="#b9572c"/><path d="M0 498H800" stroke="#7f3a1b" stroke-width="10" opacity=".55"/></svg>',
    'assets/art-night.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0d1220"/><stop offset=".6" stop-color="#1d2b4a"/><stop offset="1" stop-color="#3a4f7a"/></linearGradient></defs><rect width="800" height="520" fill="url(#a)"/><circle cx="596" cy="132" r="52" fill="#f4e7c3"/><circle cx="576" cy="122" r="46" fill="#17233c" opacity=".92"/><g fill="#fff" opacity=".8"><circle cx="104" cy="84" r="2.2"/><circle cx="196" cy="150" r="1.6"/><circle cx="270" cy="66" r="2"/><circle cx="356" cy="132" r="1.7"/><circle cx="446" cy="70" r="2.4"/><circle cx="512" cy="188" r="1.6"/><circle cx="688" cy="86" r="2"/><circle cx="734" cy="196" r="1.8"/><circle cx="160" cy="236" r="1.4"/><circle cx="650" cy="262" r="1.6"/></g><path d="M0 392C130 356 250 398 380 372S620 340 800 386V520H0Z" fill="#101827"/><path d="M0 436C160 408 300 446 470 420S680 414 800 438V520H0Z" fill="#0a101b"/><g fill="#f0a35e"><path d="M300 420l10-24 10 24-10 8Z"/><path d="M330 424l7-16 7 16-7 6Z" opacity=".8"/><circle cx="292" cy="436" r="3"/><circle cx="350" cy="438" r="2.4"/></g></svg>'
  };

  SFPE.ASSET_FILES = Object.keys(SFPE.ASSET_SVG);

  /* ==========================================================================
     SiteForge v1 受限模板包 · 原型预检（对齐 technical-options v0.2 §4.2 / §4.4 / T8）
     说明：原型预检覆盖 manifest 字段/scope/files、路径安全、文件类型、大小、片段标记、
     受限 CSS 选择器与消毒、tokens、占位符/表达式等可静态判定的规则；真实实现仍由后端完成
     ZIP 解析、哈希/SHA-256、压缩炸弹、内容级敏感扫描等完整校验。
     ========================================================================== */
  SFPE.T8 = {
    protectedTypes: ['prose', 'article-head', 'article-foot', 'post-list', 'tag-cloud', 'main', 'site-header', 'site-nav', 'site-footer'],
    placeholderKeys: ['title', 'description', 'author', 'brand', 'footer', 'email', 'github'],
    tags: ['section', 'div', 'header', 'footer', 'article', 'aside', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'ul', 'ol', 'li', 'figure', 'figcaption', 'blockquote', 'img', 'strong', 'em', 'small', 'br', 'hr'],
    attrs: ['class', 'style', 'href', 'src', 'alt', 'title', 'aria-label', 'role', 'data-sf-block-type', 'data-sf-field', 'data-sf-image']
  };

  /* 受限 CSS 校验：仅允许普通规则与 @media；每个选择器必须以 [data-sf-block-type="…"]、[data-sf-block="…"] 或 .sf-* 起始，
     其后只能跟 .sf-* / [data-sf-*] 复合（允许后代空格）；禁止任意站点类名/ID/标签/伪类/子组合器、!important、[hidden]、外链。 */
  SFPE.validateTemplateCss = function (css, label) {
    const errors = [];
    const file = label || 'theme/theme.css';
    const noComments = String(css == null ? '' : css).replace(/\/\*[\s\S]*?\*\//g, '');
    if (/@import\b/i.test(noComments)) errors.push(file + ' 含 @import（禁止）');
    if (/!important/i.test(noComments)) errors.push(file + ' 含 !important（禁止；隐藏等强制规则由托管 sf:base 段负责，B-03）');
    if (/\[hidden\]/i.test(noComments)) errors.push(file + ' 含 [hidden] 选择器（禁止；模板 CSS 不得覆盖隐藏规则，B-03）');
    if (/https?:\/\//i.test(noComments) || /url\(\s*['"]?\s*\/\//i.test(noComments)) errors.push(file + ' 引用了外部资源（禁止 http(s)://、//、远程 url()/字体/图片）');
    if (/expression\s*\(|behavior\s*:|-moz-binding|javascript\s*:|vbscript\s*:/i.test(noComments)) errors.push(file + ' 含不允许的 CSS 表达式/绑定（expression/behavior/-moz-binding/javascript:/vbscript:）');
    if (/@font-face\b/i.test(noComments)) errors.push(file + ' 含 @font-face（模板不允许字体/远程字体资产；仅允许系统字体栈）');
    function parseRules(text) {
      const out = [];
      let i = 0, buf = '';
      while (i < text.length) {
        const ch = text[i];
        if (ch === '{') {
          const prelude = buf.trim(); buf = '';
          let j = i + 1, depth = 1;
          while (j < text.length && depth > 0) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
          const inner = text.slice(i + 1, j - 1);
          if (/^@media\b/i.test(prelude)) out.push.apply(out, parseRules(inner));
          else if (/^@/.test(prelude)) out.push({ at: prelude });
          else out.push({ selector: prelude, body: inner });
          i = j;
        } else if (ch === '}') { i++; } else if (ch === ';') {
          const pre = buf.trim(); buf = '';
          if (/^@/.test(pre)) out.push({ at: pre });
          i++;
        } else { buf += ch; i++; }
      }
      return out;
    }
    function splitSelectors(sel) {
      const parts = []; let cur = '', depth = 0, quote = '';
      for (let k = 0; k < sel.length; k++) {
        const c = sel[k];
        if (quote) { cur += c; if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; cur += c; continue; }
        if (c === '[' || c === '(') depth++;
        if (c === ']' || c === ')') depth = Math.max(0, depth - 1);
        if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += c;
      }
      if (cur.trim()) parts.push(cur.trim());
      return parts;
    }
    function splitCompounds(sel) {
      const tokens = []; let cur = '', depth = 0, quote = '';
      for (let k = 0; k < sel.length; k++) {
        const c = sel[k];
        if (quote) { cur += c; if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; cur += c; continue; }
        if (c === '[' || c === '(') depth++;
        if (c === ']' || c === ')') depth = Math.max(0, depth - 1);
        if (depth === 0 && /\s/.test(c)) { if (cur) { tokens.push(cur); cur = ''; } } else cur += c;
      }
      if (cur) tokens.push(cur);
      return tokens;
    }
    const compoundRe = /^(?:\[data-sf-[a-z-]+(?:="[^"]*")?\]|\.sf-[a-z0-9-]+)+$/;
    const firstStartRe = /^(?:\[data-sf-block(?:-type)?(?:="[^"]*")?\]|\.sf-[a-z0-9-]+)/;
    const badSelectors = [];
    parseRules(noComments).forEach(function (r) {
      if (r.at) { if (/^@import\b/i.test(r.at)) return; errors.push(file + ' 含不允许的 at-rule：' + r.at + '（仅允许普通规则与 @media）'); return; }
      const selNoAttrs = r.selector.replace(/\[[^\]]*\]/g, '');
      if (/[>+~]/.test(selNoAttrs)) { badSelectors.push(r.selector); return; }
      splitSelectors(r.selector).forEach(function (sel) {
        if (!sel) { badSelectors.push(r.selector); return; }
        if (/[:#*]/.test(sel.replace(/\[[^\]]*\]/g, '')) || /\b(html|body)\b/i.test(sel.replace(/\[[^\]]*\]/g, ''))) { badSelectors.push(sel); return; }
        const tokens = splitCompounds(sel);
        if (!tokens.length) { badSelectors.push(sel); return; }
        for (let t = 0; t < tokens.length; t++) {
          if (!compoundRe.test(tokens[t])) { badSelectors.push(sel); return; }
          if (t === 0 && !firstStartRe.test(tokens[t])) { badSelectors.push(sel); return; }
        }
      });
    });
    Array.from(new Set(badSelectors)).forEach(function (s) {
      errors.push(file + ' 含不允许的选择器：' + s + '（每个选择器必须以 [data-sf-block-type="…"]、[data-sf-block="…"] 或 .sf-* 起始，其后只能跟 .sf-* / [data-sf-*] 复合；禁止任意站点类名/ID/标签/伪类/子组合器）');
    });
    return errors;
  };

  SFPE.validateTemplateTokens = function (tokens, label) {
    const errors = [];
    const file = label || 'theme/tokens.json';
    const allowed = ['bg', 'surface', 'ink', 'muted', 'accent', 'accent2', 'line', 'card', 'onAccent', 'headFont', 'bodyFont', 'radius', 'baseSize'];
    if (!tokens || typeof tokens !== 'object') return [file + ' 内容为空或不是对象'];
    Object.keys(tokens).forEach(function (k) {
      if (allowed.indexOf(k) < 0) errors.push(file + ' 含不在白名单的令牌：' + k);
      const v = tokens[k];
      if (typeof v === 'string' && /url\s*\(|expression\s*\(|javascript\s*:|!important/i.test(v)) errors.push(file + ' 的令牌 ' + k + ' 含不允许的值（url()/expression()/javascript:/!important）');
      if (k === 'radius' || k === 'baseSize') { if (!isFinite(Number(v)) || Number(v) < 0) errors.push(file + ' 的令牌 ' + k + ' 必须为非负数值'); }
    });
    return errors;
  };

  /* 片段校验：恰好一个顶层根元素且 data-sf-block-type 匹配；不得携带 data-sf-block/data-sf-bind/data-sf-required/data-sf-replaceable；
     仅白名单标签/属性、sf-* 类、data-sf-field/data-sf-image、白名单 {{site.*}} 占位符；无脚本/外链/表达式；受保护类型拒绝。 */
  SFPE.validateTemplateBlock = function (blockType, html) {
    const errors = [];
    const prefix = 'blocks/' + blockType + '.html';
    const snippet = String(html == null ? '' : html).trim();
    if (!snippet) return [prefix + ' 内容为空'];
    if (SFPE.T8.protectedTypes.indexOf(blockType) >= 0) errors.push(prefix + '：片段类型 "' + blockType + '" 属于受保护/不可替换类型（B-05），模板校验直接拒绝');
    if (/\son[a-z]+\s*=/i.test(snippet)) errors.push(prefix + ' 含内联事件属性（on*）');
    if (/(javascript|vbscript)\s*:/i.test(snippet)) errors.push(prefix + ' 含 javascript:/vbscript: 地址');
    if (/data:text\/html/i.test(snippet)) errors.push(prefix + ' 含 data:text/html 地址');
    if (/https?:\/\//i.test(snippet)) errors.push(prefix + ' 含外部 http(s):// 资源（禁止外链）');
    if (/data-sf-block(?![-\w])/i.test(snippet)) errors.push(prefix + ' 不得携带 data-sf-block（应用时由服务端写入目标块 ID；片段内不得嵌套 data-sf-block）');
    if (/data-sf-bind\b/i.test(snippet)) errors.push(prefix + ' 不得携带 data-sf-bind（片段仅允许 data-sf-field / data-sf-image 与白名单 {{site.*}} 占位符）');
    if (/data-sf-required\b|data-sf-replaceable\b/i.test(snippet)) errors.push(prefix + ' 不得携带 data-sf-required / data-sf-replaceable（应用时由服务端赋予目标块属性）');
    if (/\sdata-bind\s*=/i.test(snippet)) errors.push(prefix + ' 含原型内部 data-bind 属性（模板片段不得携带绑定属性）');
    const placeholderRe = /\{\{\s*site\.([a-zA-Z0-9_]+)\s*\}\}/g;
    let m; const badKeys = [];
    while ((m = placeholderRe.exec(snippet))) { if (SFPE.T8.placeholderKeys.indexOf(m[1]) < 0) badKeys.push(m[1]); }
    if (badKeys.length) errors.push(prefix + ' 含不允许的占位符键：{{site.' + Array.from(new Set(badKeys)).join('}}、{{site.') + '}}（仅允许 ' + SFPE.T8.placeholderKeys.join('/') + '）');
    const stripped = snippet.replace(/\{\{\s*site\.[a-zA-Z0-9_]+\s*\}\}/g, '');
    if (/[{}]/.test(stripped)) errors.push(prefix + ' 含 Astro 表达式 {…} 或 frontmatter/指令（禁止；仅允许白名单 {{site.*}} 占位符）');
    const tpl = document.createElement('template');
    tpl.innerHTML = snippet;
    const roots = Array.prototype.filter.call(tpl.content.childNodes, function (n) { return n.nodeType === 1; });
    if (roots.length !== 1) { errors.push(prefix + ' 必须恰好包含一个顶层元素作为区块根（当前 ' + roots.length + ' 个）'); return Array.from(new Set(errors)); }
    const root = roots[0];
    if (SFPE.T8.tags.indexOf(root.tagName.toLowerCase()) < 0) { const msg = prefix + ' 根元素标签 <' + root.tagName.toLowerCase() + '> 不在允许的语义标签白名单内'; if (errors.indexOf(msg) < 0) errors.push(msg); }
    const rootType = root.getAttribute('data-sf-block-type');
    if (!rootType) errors.push(prefix + ' 根元素缺少 data-sf-block-type');
    else if (rootType !== blockType) errors.push(prefix + ' 根元素 data-sf-block-type="' + rootType + '" 与声明类型 "' + blockType + '" 不一致');
    function addOnce(msg) { if (errors.indexOf(msg) < 0) errors.push(msg); }
    function walk(el) {
      const tag = el.tagName.toLowerCase();
      if (SFPE.T8.tags.indexOf(tag) < 0) addOnce(prefix + ' 含不允许的标签 <' + tag + '>（模板片段仅允许中性语义标签与 data-sf-* 标记；禁止脚本/表单/嵌入/外链标签）');
      Array.prototype.forEach.call(el.attributes, function (attr) {
        const name = attr.name.toLowerCase();
        if (name.indexOf('data-sf-') === 0) {
          if (['data-sf-block', 'data-sf-required', 'data-sf-replaceable', 'data-sf-bind'].indexOf(name) >= 0) return;
          if (['data-sf-block-type', 'data-sf-field', 'data-sf-image'].indexOf(name) < 0) addOnce(prefix + ' 含不允许的 data-sf-* 属性：' + name);
          return;
        }
        if (SFPE.T8.attrs.indexOf(name) < 0) addOnce(prefix + ' 含不允许的属性：' + name);
        const val = String(attr.value == null ? '' : attr.value).trim();
        if (name === 'href' || name === 'src') {
          if (/^(?:https?:)?\/\//i.test(val) || /^(?:javascript|vbscript|data):/i.test(val)) addOnce(prefix + ' 的 <' + tag + '> ' + name + ' 使用了不允许的地址：' + val);
          if (name === 'href' && tag !== 'a') addOnce(prefix + ' 仅 <a> 允许 href');
          if (name === 'href' && tag === 'a' && val && !/^#/.test(val) && !/^\/(?!\/)/.test(val) && !/^\.{0,2}\//.test(val)) addOnce(prefix + ' 的 <a> href 仅允许站内相对/根相对地址或 #（禁止协议/target）：' + val);
          if (name === 'src' && tag !== 'img') addOnce(prefix + ' 仅 <img> 允许 src');
          if (name === 'src' && tag === 'img' && val && !/^data:image\//i.test(val)) addOnce(prefix + ' 的 <img> 仅允许 data:image/ 数据 URI：' + val);
        }
        if (name === 'style' && (/!important/i.test(val) || /url\(\s*['"]?\s*(?:https?:)?\/\//i.test(val) || /expression\s*\(/i.test(val))) addOnce(prefix + ' 的 style 属性含 !important 或远程 url()/expression()');
        if ((name === 'href' || name === 'src' || name === 'style' || name === 'class') && /\{\{\s*site\./.test(val)) addOnce(prefix + ' 的 ' + name + ' 属性中不允许出现 {{site.*}} 占位符（仅文本内容或整个 alt/title/aria-label 值允许）');
      });
      Array.prototype.forEach.call(el.children, walk);
    }
    walk(root);
    return Array.from(new Set(errors));
  };

  SFPE.validateTemplateContent = function (blocks, css, tokens) {
    const errors = [], checks = [];
    const keys = blocks ? Object.keys(blocks) : [];
    let blockOk = true;
    keys.forEach(function (bt) {
      const be = SFPE.validateTemplateBlock(bt, blocks[bt]);
      if (be.length) { blockOk = false; errors.push.apply(errors, be); }
    });
    if (blockOk && keys.length) checks.push('blocks/*.html 校验通过（' + keys.length + ' 个片段：单根元素 + data-sf-block-type；仅 data-sf-field / sf-* 类；无 data-sf-block / data-sf-bind / 脚本 / 外链 / 表达式；无受保护类型）');
    if (css && String(css).trim()) {
      const ce = SFPE.validateTemplateCss(css);
      if (ce.length) errors.push.apply(errors, ce);
      else checks.push('theme.css 校验通过（选择器仅 [data-sf-block-type="…"] / [data-sf-block="…"] / .sf-* 组合；无站点类名/标签/伪类/!important/[hidden]/外链）');
    }
    if (tokens && Object.keys(tokens).length) {
      const te = SFPE.validateTemplateTokens(tokens);
      if (te.length) errors.push.apply(errors, te);
      else checks.push('tokens 校验通过（白名单令牌与值格式）');
    }
    return { ok: errors.length === 0, errors: errors, checks: checks };
  };

  SFPE.precheckTemplatePackage = function (pkg) {
    const errors = [], checks = [];
    const sizeMB = Number(pkg.sizeMB || 0);
    if (!(sizeMB <= 10)) errors.push('模板包大小 ' + (pkg.size || sizeMB + ' MB') + '，超过 10 MB 上限（压缩/展开总量上限；请移除未使用的大文件后重试）');
    else checks.push('大小校验通过（' + (pkg.size || sizeMB + ' MB') + ' ≤ 10 MB）');
    const files = Array.isArray(pkg.files) ? pkg.files.slice() : [];
    const manifest = pkg.manifest;
    if (!manifest) {
      errors.push('根目录缺少 manifest.json（必需；需声明 format="siteforge-page-template"、formatVersion=1、id、name、version、license、scope、targets、files；author 建议提供、暂不强制）');
    } else {
      if (manifest.format !== 'siteforge-page-template') errors.push('manifest.json 的 format 必须为 "siteforge-page-template"');
      if (manifest.formatVersion !== 1) errors.push('manifest.json 的 formatVersion 必须为 1');
      if (!manifest.id || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(manifest.id)) errors.push('manifest.json 的 id 不合法（需匹配 [a-z0-9][a-z0-9._-]{0,63}）');
      if (!manifest.name) errors.push('manifest.json 缺少 name');
      if (!manifest.version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.version)) errors.push('manifest.json 缺少合法的 version（语义化版本，如 1.0.0）');
      if (!manifest.license) errors.push('manifest.json 缺少 license（必填，X6）');
      if (!Array.isArray(manifest.scope) || !manifest.scope.length || manifest.scope.some(function (s) { return s !== 'site' && s !== 'page'; })) errors.push('manifest.json 的 scope 必须为 ["site"]、["page"] 或 ["site","page"] 数组');
      if (!Array.isArray(manifest.targets) || !manifest.targets.length) errors.push('manifest.json 缺少 targets（至少一项目标兼容声明）');
      if (!Array.isArray(manifest.files) || !manifest.files.length) errors.push('manifest.json 缺少 files 清单');
      else {
        const declared = manifest.files.map(function (f) { return typeof f === 'string' ? f : (f && f.path); }).filter(Boolean);
        files.forEach(function (f) { if (f !== 'manifest.json' && declared.indexOf(f) < 0) errors.push('文件未在 manifest.json 的 files 中声明：' + f); });
        declared.forEach(function (p) { if (files.indexOf(p) < 0) errors.push('manifest.json 声明的文件不存在于包内：' + p); });
      }
    }
    files.forEach(function (f) {
      if (!f || typeof f !== 'string') { errors.push('文件路径为空或非法'); return; }
      if (/\\/.test(f) || /\0/.test(f)) { errors.push('文件路径含非法字符（反斜杠/控制字符）：' + f); return; }
      if (/(^|\/)\.\.(\/|$)/.test(f) || /^\//.test(f) || /^[A-Za-z]:/.test(f)) { errors.push('文件路径包含上级目录跳转或绝对路径：' + f + '（已拦截；站点文件与模板库零改动）'); return; }
      if (/(^|\/)\.[^/]+/.test(f)) { errors.push('文件路径为隐藏/敏感文件：' + f + '（拒绝隐藏文件、.git、.env 与密钥）'); return; }
      if (f === 'manifest.json') return;
      if (/^theme\/tokens\.json$/.test(f) || /^theme\/theme\.css$/.test(f) || /^blocks\/[a-z0-9-]+\.html$/.test(f) || /^assets\/thumbnail\.(png|jpe?g|webp|avif)$/.test(f)) return;
      if (/\.astro$/i.test(f)) errors.push('发现不允许的文件：' + f + '（模板包不接受 .astro 源码，只接受 blocks/*.html 中性区块片段）');
      else if (/\.(js|mjs|cjs|ts|sh|bat|ps1)$/i.test(f)) errors.push('发现不允许的文件：' + f + '（模板包不得包含任何可执行脚本 .js/.mjs/.ts/.sh；导入过程不执行任何包内代码）');
      else if (/\.(png|jpe?g|webp|avif|svg|gif|woff2?|ttf|otf|eot)$/i.test(f)) errors.push('发现不允许的站点资产：' + f + '（模板不写入站点图片/字体；仅允许 assets/thumbnail.* 作展示缩略图，资产写入为 P1）');
      else errors.push('发现不允许的文件：' + f + '（仅允许 manifest.json、theme/tokens.json、theme/theme.css、blocks/*.html、assets/thumbnail.*）');
    });
    const payload = pkg.payload || {};
    const manifestScope = manifest && Array.isArray(manifest.scope) ? manifest.scope : [];
    const blockKeys = payload.blocks ? Object.keys(payload.blocks) : [];
    const hasTheme = !!(payload.css && String(payload.css).trim()) || !!(payload.tokens && Object.keys(payload.tokens).length);
    if (hasTheme && manifest && Array.isArray(manifest.scope) && manifestScope.indexOf('site') < 0) errors.push('manifest.json 的 scope 未包含 "site"：含 tokens/theme.css 的包必须包含 "site"（X1）');
    if (manifest && manifestScope.indexOf('page') >= 0 && !blockKeys.length) errors.push('manifest.json 的 scope 含 "page" 但包内没有区块片段（含 page 的包必须至少有一个 blocks/*.html）');
    const content = SFPE.validateTemplateContent(payload.blocks, payload.css, payload.tokens);
    if (content.errors.length) errors.push.apply(errors, content.errors);
    checks.push.apply(checks, content.checks);
    if (manifest && !errors.length) checks.unshift('manifest.json 字段/scope/targets/files 校验通过');
    if (files.length) checks.push('文件路径/类型白名单校验通过（无路径穿越、无 .astro/JS/站点图片字体资产）');
    const seen = {}, uniq = [];
    errors.forEach(function (x) { if (!seen[x]) { seen[x] = true; uniq.push(x); } });
    return { ok: uniq.length === 0, errors: uniq, checks: checks };
  };

  /* 计算内置模板与演示包的预检结果（不再硬编码 valid/errors） */
  SFPE.TEMPLATES.forEach(function (t) {
    const r = SFPE.validateTemplateContent(t.blocks, t.css, t.tokens);
    t.t8Ok = r.ok;
    t.t8Checks = r.checks;
    t.t8Errors = r.errors;
  });
  SFPE.DEMO_PACKAGES.forEach(function (p) {
    const r = SFPE.precheckTemplatePackage(p);
    p.valid = r.ok;
    p.errors = r.errors;
    p.checks = r.checks;
  });

  /* 模板包格式规范（导入向导说明；SiteForge v1 受限本地模板包，technical-options v0.2 T8 / §4.2 / §4.4） */
  SFPE.IMPORT_RULES = [
    '根目录必须包含 manifest.json：format="siteforge-page-template"、formatVersion=1、id、name、version（语义化）、license（必填）与 files 清单（覆盖包内除 manifest.json 外的全部文件）；author 建议提供、暂不强制；scope 为 ["site"] / ["page"] / ["site","page"]（含 tokens/theme 必须含 site；含 page 必须至少有一个区块片段）；targets 至少一项；可选 assets/thumbnail.(png|jpg|jpeg|webp|avif) 仅作展示缩略图（≤512 KB），不写入站点；',
    '文件类型仅允许：manifest.json、theme/tokens.json、theme/theme.css、blocks/*.html（中性 HTML 区块片段，恰好一个根元素并声明 data-sf-block-type）、assets/thumbnail.*（仅展示）；片段仅允许 data-sf-field / data-sf-image、sf-* 类与白名单 {{site.*}} 占位符（title/description/author/brand/footer/email/github）；不得携带 data-sf-block / data-sf-required / data-sf-replaceable / data-sf-bind，不得嵌套 data-sf-block；不接受 .astro 源码与站点图片/字体资产（资产写入为 P1）；',
    '禁止可执行内容：.js / .mjs / .cjs / .ts / .sh、<script>、<style>、内联事件、javascript:/vbscript: 链接、<iframe>/<object>/<embed>/<form>/<input>/<button>/<link>/<meta>/<base>/<svg> 等；导入与预览均不执行模板包内任何代码；',
    '禁止外链与不安全资源：@import、url(http…)/url(//…)、远程字体/图片/统计像素、http(s):// 或 // 资源；仅允许 data: URI（单条 ≤32 KB）与 assets/thumbnail.* 缩略图；',
    '受限 CSS（theme/theme.css）：仅允许普通规则与 @media；每个选择器必须以 [data-sf-block-type="…"]、[data-sf-block="…"] 或 .sf-* 起始，其后只能跟 .sf-* / [data-sf-*] 复合（如 [data-sf-block-type="hero"] .sf-hero-title）；禁止 html/body/:root/*、任意站点类名/ID/标签/伪类/子组合器、!important 与任何含 [hidden] 的选择器；',
    '禁止路径穿越（..）、绝对路径/盘符、反斜杠、隐藏/敏感文件（.git、.env、密钥）；单包大小上限 10 MB；只接受本地 .zip 或文件夹，不做 URL / 在线市场 / Git 抓取，不直接导入任意网页主题；',
    '受保护/不可替换类型（prose / article-head / article-foot / post-list / tag-cloud / main / site-header / site-nav / site-footer）的片段在预检阶段直接拒绝（B-05）；模板只替换可替换的静态视觉区块（Hero / 引用 / CTA）；scope=page 只含区块片段且只做标记区块替换（不含 tokens/theme，X1）；占位符按目标页是否导入 site 转换或按当前值内联（B-04）；',
    '模板只作用于视觉层：整站应用更新主题令牌、模板样式（sf:theme 托管段）与可替换标记区块；仅当前页面只替换标记区块（不含 tokens/theme）；不会触碰文章正文、frontmatter、构建/部署配置与依赖；'
  ];
})();
