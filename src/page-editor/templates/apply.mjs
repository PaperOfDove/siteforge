/**
 * 模板 plan/apply：
 *  - plan：只读分析；按 data-sf-block-type 匹配并仅替换 data-sf-replaceable 区块（保留目标块 ID）；
 *    受保护/不可替换区块跳过并产生 SKIPPED_PROTECTED / NO_REPLACEABLE_TARGET warning；
 *    scope=site 才处理 tokens（update-token）与 theme.css（replace-theme-css / ensure-base-css / add-file）；
 *    scope=page 只做标记区块替换（X1）；无有效变更 422 TEMPLATE_NO_APPLICABLE_BLOCK；plan TTL 10 分钟。
 *  - apply：校验写锁/任务锁/租约/幂等 requestId；重新校验 plan、磁盘基线哈希、expected 与目标可替换性
 *    （不一致 → 409 PLAN_STALE）；应用前快照（kind=template-apply）；统一多文件 journal 事务
 *    （原子写 + 回读校验 + 失败补偿）；frontmatter 字节不变、无残留 {{site.；成功后清理旧快照并记录
 *    applied-templates.json（仅展示缓存）。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, sha256, isoNow, atomicWriteFile } from '../../util.mjs';
import { readBrand } from '../../projects.mjs';
import { analyzeSite } from '../policy.mjs';
import { parseContractSource, findFrontmatterSpan, validateContract, DEFAULT_BRAND_FILE } from '../contract.mjs';
import {
  parseManagedCss, ensureManagedCss, defaultManagedCss, parseTokens, replaceTokens, SF_BASE_RULE,
} from '../managed-css.mjs';
import { readEditableFile } from '../files.mjs';
import {
  assertSiteId, beginWrite, defaultIdempotency, resolveSafePath, computeFileState,
  ensureSafeParent, executeJournaledWrite, fireFailpoint, siteDataDir, ensureDataDir,
} from '../tx.mjs';
import { createSnapshot, cleanupSnapshots } from '../snapshots.mjs';
import { getLockManager } from '../locks.mjs';
import { getTemplate } from './library.mjs';
import { templateMatchesSite, TEMPLATE_LEVEL_UNSUPPORTED_REASON } from './manifest.mjs';
import { targetPlaceholderMode, renderFragmentForTarget, hasResidualPlaceholder } from './placeholders.mjs';

export const TEMPLATE_PLAN_TTL_MS = 10 * 60 * 1000;
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]+$/;
const BOM = Buffer.from([0xEF, 0xBB, 0xBF]);
const MAX_PLANS = 100;

/**
 * 模板层级能力强制：L1 与满足契约的 L2a（capabilities.templates=true）才允许模板 plan/apply；
 * L1-old、L2a 无契约、L2b、L3、L4 等 capabilities.templates=false 的站点一律 403 TEMPLATE_LEVEL_UNSUPPORTED。
 */
function assertTemplateLevelSupported(analysis) {
  if (analysis?.capabilities?.templates === true) return;
  const level = analysis?.supportLevel || '未知';
  throw new HttpError(
    403,
    `${TEMPLATE_LEVEL_UNSUPPORTED_REASON}（当前层级：${level}；仅 L1 与满足契约条件的 L2a 支持模板应用）`,
    'TEMPLATE_LEVEL_UNSUPPORTED',
    { supportLevel: level, capability: 'templates' },
  );
}

/** planId -> plan record（进程内存；TTL 10 分钟） */
const templatePlans = new Map();

export function clearTemplatePlansForTests() {
  templatePlans.clear();
}

export function templatePlanCountForTests() {
  return templatePlans.size;
}

function nowFnOf(options = {}) {
  if (typeof options.now === 'function') return options.now;
  if (typeof options.now === 'number' && Number.isFinite(options.now)) return () => options.now;
  return () => Date.now();
}

function assertRequestId(requestId) {
  const value = typeof requestId === 'string' ? requestId.trim() : '';
  if (!value || value.length > 128 || !REQUEST_ID_RE.test(value)) {
    throw new HttpError(400, '缺少或非法的 requestId（1-128 位字母数字/._:-）', 'INVALID_REQUEST_ID');
  }
  return value;
}

function lockCheckDefault(options = {}) {
  return options.lockCheck || ((siteId, lockId) => getLockManager().checkWriteLock(siteId, lockId));
}

function pruneTemplatePlans(nowMs) {
  for (const [id, plan] of templatePlans) {
    if (plan.expiresAtMs <= nowMs) templatePlans.delete(id);
  }
}

function decodeTextBuffer(buffer) {
  let body = buffer;
  let bom = false;
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    body = buffer.subarray(3);
    bom = true;
  }
  if (body.includes(0)) return { ok: false, bom };
  try {
    return { ok: true, bom, text: new TextDecoder('utf-8', { fatal: true }).decode(body) };
  } catch {
    return { ok: false, bom };
  }
}

function assertFrontmatterUnchanged(rel, beforeText, afterText) {
  if (!/\.astro$/i.test(rel)) return;
  const beforeFm = findFrontmatterSpan(beforeText);
  const afterFm = findFrontmatterSpan(afterText);
  const same = (!beforeFm && !afterFm)
    || (beforeFm && afterFm && beforeFm.raw === afterFm.raw && Boolean(beforeFm.unterminated) === Boolean(afterFm.unterminated));
  if (!same) {
    throw new HttpError(409, `模板应用不得修改 ${rel} 的 frontmatter（只读）`, 'TEMPLATE_FRONTMATTER_CHANGED', { rel });
  }
}

function assertRenderedContentSafe(rel, beforeText, afterText, placeholderMode) {
  if (hasResidualPlaceholder(afterText)) {
    throw new HttpError(422, `${rel} 渲染后仍残留 {{site. 占位符`, 'TEMPLATE_PLACEHOLDER_INVALID', { rel });
  }
  if (placeholderMode && placeholderMode !== 'astro-site' && afterText.includes('{site.') && !beforeText.includes('{site.')) {
    throw new HttpError(422, `${rel} 没有 siteImport，渲染后不能产生 {site.*} 表达式`, 'TEMPLATE_PLACEHOLDER_INVALID', { rel });
  }
  assertFrontmatterUnchanged(rel, beforeText, afterText);
}

function collectPeerSources(site, analysis, excludeRels) {
  const exclude = new Set(excludeRels);
  const seen = new Set();
  const peers = [];
  for (const page of analysis.pages || []) {
    const rel = page.rel;
    if (!rel || seen.has(rel) || exclude.has(rel)) continue;
    if (!/\.(?:astro|html)$/i.test(rel)) continue;
    seen.add(rel);
    try {
      const abs = path.join(site.path, ...rel.split('/'));
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 1024 * 1024) continue;
      peers.push({ rel, content: fs.readFileSync(abs, 'utf8') });
    } catch { /* 跳过不可读文件 */ }
  }
  return peers;
}

function validateContractAfterUpdates(site, analysis, updates, brandFile) {
  const textUpdates = updates.filter((u) => /\.(?:astro|html)$/i.test(u.rel));
  if (!textUpdates.length) return;
  const peers = collectPeerSources(site, analysis, textUpdates.map((u) => u.rel));
  const validation = validateContract({
    files: textUpdates.map((u) => ({ rel: u.rel, content: u.afterContent })),
    existing: peers,
    brandFile: brandFile || DEFAULT_BRAND_FILE,
  });
  if (!validation.ok) {
    const first = validation.errors[0] || { message: '区块契约校验失败' };
    const code = first.code === 'BLOCK_ID_DUPLICATE' ? 'TEMPLATE_BLOCK_ID_DUPLICATE' : 'TEMPLATE_CONTRACT_INVALID';
    throw new HttpError(409, `模板应用后的区块契约校验失败：${first.message}`, code, { errors: validation.errors });
  }
}

function brandValuesOf(site, brandFileRel) {
  if (!brandFileRel) return {};
  try {
    const loaded = readBrand({ ...site, brandFile: brandFileRel });
    if (loaded && loaded.data && typeof loaded.data === 'object' && !Array.isArray(loaded.data)) return loaded.data;
  } catch { /* ignore */ }
  try {
    const data = JSON.parse(fs.readFileSync(path.join(site.path, ...brandFileRel.split('/')), 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* ignore */ }
  return {};
}

function pageIdForRel(analysis, rel) {
  const candidates = (analysis.pages || []).filter((p) => p.rel === rel && p.kind !== 'page-type');
  const best = candidates.find((p) => p.kind === 'page') || candidates.find((p) => p.kind === 'layout' || p.kind === 'component') || candidates[0];
  return best ? best.id : `page:${rel}`;
}

function pageTitleForRel(analysis, rel) {
  const candidates = (analysis.pages || []).filter((p) => p.rel === rel && p.kind !== 'page-type');
  const best = candidates.find((p) => p.kind === 'page') || candidates.find((p) => p.kind === 'layout' || p.kind === 'component') || candidates[0];
  return best ? best.title : rel;
}

function computeImpacts(analysis, updates, scope, pageId) {
  const pageEntries = (analysis.pages || []).filter((p) => p.kind === 'page');
  const blockRels = new Set();
  for (const update of updates) {
    if ((update.changes || []).some((c) => c.action === 'replace-block')) blockRels.add(update.rel);
  }
  const impacts = [];
  const seen = new Set();
  const pushImpact = (entry) => {
    if (!entry || seen.has(entry.id)) return;
    seen.add(entry.id);
    impacts.push({ pageId: entry.id, title: entry.title });
  };
  if (blockRels.size === 0) {
    // 仅令牌/主题等整站样式变更：影响全部页面
    for (const p of pageEntries) pushImpact(p);
    return impacts;
  }
  for (const rel of [...blockRels].sort()) {
    const entry = (analysis.pages || []).find((p) => p.rel === rel && p.kind !== 'page-type');
    const shared = Boolean(entry?.shared) || rel.startsWith('src/layouts/') || rel.startsWith('src/components/');
    if (shared) {
      // 共享布局/组件变更：列出全站受影响页面
      for (const p of pageEntries) pushImpact(p);
    } else if (entry) {
      pushImpact(entry);
    } else if (scope === 'page' && pageId) {
      const p = (analysis.pages || []).find((x) => x.id === pageId);
      if (p) pushImpact(p);
    }
  }
  return impacts;
}

function normalizePlanRequest(input = {}) {
  const allowed = ['siteId', 'templateId', 'version', 'scope', 'pageId', 'lockId'];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new HttpError(400, `请求包含未知字段：${key}`, 'UNKNOWN_FIELD');
  }
  if (typeof input.templateId !== 'string' || !input.templateId) throw new HttpError(400, '缺少 templateId', 'INVALID_TEMPLATE_ID');
  if (typeof input.version !== 'string' || !input.version) throw new HttpError(400, '缺少 version', 'INVALID_TEMPLATE_VERSION');
  const scope = input.scope;
  if (scope !== 'site' && scope !== 'page') throw new HttpError(400, 'scope 必须为 site 或 page', 'INVALID_SCOPE');
  let pageId = '';
  if (scope === 'page') {
    if (typeof input.pageId !== 'string' || !input.pageId.trim() || input.pageId.length > 400) {
      throw new HttpError(400, 'scope=page 时必须提供有效 pageId', 'INVALID_PAGE_ID');
    }
    pageId = input.pageId;
  } else if (input.pageId !== undefined && typeof input.pageId !== 'string') {
    throw new HttpError(400, 'pageId 必须为字符串', 'INVALID_PAGE_ID');
  } else if (typeof input.pageId === 'string') {
    pageId = input.pageId;
  }
  if (input.lockId !== undefined && typeof input.lockId !== 'string') {
    throw new HttpError(400, 'lockId 必须为字符串', 'INVALID_LOCK_REQUEST');
  }
  return { templateId: input.templateId, version: input.version, scope, pageId, lockId: input.lockId };
}

/**
 * 生成模板应用计划（需当前写锁）。
 * 返回 { planId, siteId, template:{id,version,name,builtin}, scope, pageId, expiresAt, changes, impacts,
 *        warnings, requiresConfirm, files }。
 */
export async function planTemplate({ site, homeDir, request, options = {} } = {}) {
  const siteId = assertSiteId(site?.id);
  const req = normalizePlanRequest({ ...(request || {}), siteId: request?.siteId ?? siteId });
  if (request && request.siteId !== undefined && String(request.siteId) !== siteId) {
    throw new HttpError(400, 'siteId 与请求站点不一致', 'SITE_ID_MISMATCH');
  }
  const nowFn = nowFnOf(options);
  const nowMs = nowFn();
  pruneTemplatePlans(nowMs);
  const analysis = analyzeSite(site);
  assertTemplateLevelSupported(analysis);
  if (analysis.readOnly) {
    throw new HttpError(403, '当前站点层级仅只读，不能应用模板', 'LEVEL_READ_ONLY', { supportLevel: analysis.supportLevel });
  }
  const lockCheck = lockCheckDefault(options);
  lockCheck(siteId, req.lockId);

  const { template, builtin } = await getTemplate({
    homeDir, id: req.templateId, version: req.version, site, analysis,
  });
  if (!template.scope.includes(req.scope)) {
    const msg = `模板 ${template.id}@${template.version} 不支持应用范围 ${req.scope}（允许：${template.scope.join('/')}）`;
    throw new HttpError(422, msg, 'TEMPLATE_SCOPE_NOT_ALLOWED', { errors: [msg] });
  }
  if (req.scope === 'page' && template.blocks.length === 0) {
    const msg = '该模板不包含区块片段，不能按页面范围应用（scope=page 仅做标记区块替换，不含 tokens/theme）';
    throw new HttpError(422, msg, 'TEMPLATE_NOT_APPLICABLE_TO_PAGE', { errors: [msg] });
  }
  const compat = templateMatchesSite(template, site, analysis);
  if (!compat.ok) {
    throw new HttpError(422, compat.reason, 'TEMPLATE_INCOMPATIBLE', { errors: [compat.reason] });
  }

  const policy = analysis.policy;
  const brandFileRel = policy.brandFile || site.brandFile || DEFAULT_BRAND_FILE;
  const brandValues = brandValuesOf(site, brandFileRel);
  const warnings = [];
  const warningSeen = new Set();
  const addWarning = (warning) => {
    const key = [warning.code, warning.rel || '', warning.pageId || '', warning.blockId || '', warning.key || '', warning.token || '', warning.mode || ''].join('|');
    if (warningSeen.has(key)) return;
    warningSeen.add(key);
    warnings.push(warning);
  };

  const pageEntry = req.scope === 'page'
    ? (analysis.pages || []).find((p) => p.id === req.pageId || (p.kind !== 'page-type' && p.rel === req.pageId))
    : null;
  if (req.scope === 'page' && !pageEntry) {
    throw new HttpError(404, '页面不存在或不在可编辑范围内', 'PAGE_NOT_FOUND');
  }
  let targetRels;
  if (req.scope === 'page') {
    targetRels = (pageEntry.kind === 'page-type' ? (pageEntry.files || []) : [pageEntry.rel])
      .filter((rel) => rel && /\.(?:astro|html)$/i.test(rel));
  } else {
    const rels = new Set();
    for (const p of analysis.pages || []) {
      if (!p.rel || p.kind === 'page-type') continue;
      if (!['page', 'layout', 'component'].includes(p.kind)) continue;
      if (/\.(?:astro|html)$/i.test(p.rel)) rels.add(p.rel);
    }
    targetRels = [...rels].sort();
  }

  const pending = new Map(); // rel -> update record
  const getPending = (rel) => pending.get(rel) || null;

  /* ---------------- 1) 区块替换 ---------------- */
  const targetStates = [];
  for (const rel of [...new Set(targetRels)].sort()) {
    const file = await readEditableFile(site, policy, rel);
    if (!file.exists) continue;
    if (file.readOnly || file.content == null) {
      throw new HttpError(409, `目标文件不可编辑：${rel}（${file.reason || '不可读'}）`, 'TEMPLATE_TARGET_UNREADABLE', { rel });
    }
    const parsed = parseContractSource(rel, file.content, { brandFile: brandFileRel });
    const placeholder = targetPlaceholderMode(rel, file.content, brandFileRel);
    targetStates.push({ rel, file, parsed, placeholder });
  }

  for (const fragment of template.blocks) {
    let matchedReplaceable = false;
    let sawSameType = false;
    for (const state of targetStates) {
      const { rel, file, parsed, placeholder } = state;
      const matching = parsed.blocks.filter((b) => b.type === fragment.blockType);
      if (!matching.length) continue;
      sawSameType = true;
      const replacements = [];
      for (const block of matching) {
        const pageId = pageIdForRel(analysis, rel);
        if (block.replaceable && !block.duplicate) {
          matchedReplaceable = true;
          const rendered = renderFragmentForTarget({
            html: fragment.html,
            mode: placeholder.mode,
            brandValues,
            targetBlockId: block.blockId,
          });
          if (!rendered.ok) {
            throw new HttpError(422, `模板片段 ${fragment.path} 渲染失败：${rendered.errors[0]}`, 'TEMPLATE_PLACEHOLDER_INVALID', {
              errors: rendered.errors, rel, blockId: block.blockId,
            });
          }
          for (const w of rendered.warnings) {
            addWarning({
              ...w,
              rel, pageId, blockId: block.blockId,
              message: w.code === 'PLACEHOLDER_EMPTY'
                ? `站点信息缺少 ${w.key}，已在 ${rel} 内联空串`
                : `目标 ${rel} 未导入 site，占位符 {{site.${w.key}}} 已按当前站点信息内联并转义`,
            });
          }
          replacements.push({
            start: block.start, end: block.end, text: rendered.content,
            blockId: block.blockId, blockType: block.type,
            before: file.content.slice(block.start, block.end), after: rendered.content,
          });
        } else if (block.protected) {
          addWarning({
            code: 'SKIPPED_PROTECTED', rel, pageId, blockId: block.blockId, blockType: block.type,
            reason: (block.protectedReasons || []).join(' / ') || 'protected',
            message: `跳过受保护区块 ${block.blockId}（${block.type}）：模板不会替换受保护/正文承载区块`,
          });
        } else {
          addWarning({
            code: 'NO_REPLACEABLE_TARGET', rel, pageId, blockId: block.blockId, blockType: block.type,
            reason: block.inExpression ? 'in-expression' : (block.nested ? 'nested' : 'not-replaceable'),
            message: `跳过不可替换区块 ${block.blockId}（${block.type}）：仅替换 data-sf-replaceable 且不在表达式内/非嵌套的区块`,
          });
        }
      }
      if (replacements.length) {
        let existing = getPending(rel);
        if (!existing) {
          existing = {
            rel, existed: true, beforeContent: file.content, afterContent: file.content,
            bom: file.bom, beforeSha256: file.sha256, beforeSize: file.size,
            placeholderMode: placeholder.mode, changes: [], replacements: [],
          };
          pending.set(rel, existing);
        }
        existing.replacements.push(...replacements);
      }
    }
    if (!matchedReplaceable && !sawSameType) {
      addWarning({
        code: 'NO_REPLACEABLE_TARGET', rel: null,
        pageId: req.scope === 'page' ? req.pageId : '',
        blockId: null, blockType: fragment.blockType, reason: 'no-matching-block-type',
        message: `模板片段 ${fragment.path}（类型 ${fragment.blockType}）在应用范围内未找到匹配的区块`,
      });
    }
  }

  for (const update of pending.values()) {
    if (!update.replacements.length) continue;
    const reps = [...update.replacements].sort((a, b) => b.start - a.start);
    let text = update.beforeContent;
    let lastStart = Infinity;
    for (const rep of reps) {
      if (rep.end > lastStart) {
        throw new HttpError(409, `目标区块区间重叠，无法替换：${update.rel}`, 'TEMPLATE_PLAN_CONFLICT', { rel: update.rel });
      }
      text = text.slice(0, rep.start) + rep.text + text.slice(rep.end);
      lastStart = rep.start;
    }
    update.afterContent = text;
    update.changes = [...update.replacements]
      .sort((a, b) => a.start - b.start)
      .map((rep) => ({
        rel: update.rel,
        action: 'replace-block',
        blockId: rep.blockId,
        blockType: rep.blockType,
        before: rep.before,
        after: rep.after,
        diffSummary: `替换可替换区块 ${rep.blockId}（类型：${rep.blockType}），保留目标块 ID`,
      }));
    assertRenderedContentSafe(update.rel, update.beforeContent, update.afterContent, update.placeholderMode);
  }

  /* ---------------- 2) 令牌与主题（仅 scope=site） ---------------- */
  const siteScope = req.scope === 'site';
  if (siteScope && template.tokens) {
    const globalRel = policy.tokensFile || 'src/styles/global.css';
    if (!policy.isAllowed(globalRel)) {
      addWarning({ code: 'TOKEN_FILE_MISSING', rel: globalRel, message: `站点缺少可写的 ${globalRel}，已跳过令牌覆盖` });
    } else {
      const file = await readEditableFile(site, policy, globalRel);
      if (!file.exists) {
        addWarning({ code: 'TOKEN_FILE_MISSING', rel: globalRel, message: `站点缺少 ${globalRel}，已跳过令牌覆盖` });
      } else if (file.readOnly || file.content == null) {
        throw new HttpError(409, `目标文件不可编辑：${globalRel}（${file.reason || '不可读'}）`, 'TEMPLATE_TARGET_UNREADABLE', { rel: globalRel });
      } else {
        const parsedTokens = parseTokens(file.content);
        if (parsedTokens.errors && parsedTokens.errors.length) {
          throw new HttpError(409, `目标站点 ${globalRel} CSS 无法解析，无法更新令牌`, 'CSS_INVALID', { errors: parsedTokens.errors, rel: globalRel });
        }
        const updates = { light: {}, dark: {} };
        const tokenChanges = [];
        for (const mode of ['light', 'dark']) {
          const group = template.tokens[mode];
          if (!group) continue;
          for (const [name, newValue] of Object.entries(group)) {
            const current = parsedTokens[mode]?.[name];
            if (!current) {
              addWarning({
                code: 'TOKEN_NOT_FOUND', rel: globalRel, token: name, mode,
                message: `站点 ${globalRel} 缺少令牌 ${name}（${mode}），已跳过`,
              });
              continue;
            }
            const oldValue = String(current.value).trim();
            const nextValue = String(newValue).trim();
            if (oldValue === nextValue) continue;
            updates[mode][name] = nextValue;
            tokenChanges.push({
              rel: globalRel, action: 'update-token', token: name, mode,
              before: oldValue, after: nextValue,
              diffSummary: `更新令牌 ${name}（${mode}）：${oldValue} → ${nextValue}`,
            });
          }
        }
        if (tokenChanges.length) {
          const afterContent = replaceTokens(file.content, updates, { allowMissing: true });
          if (afterContent !== file.content) {
            pending.set(globalRel, {
              rel: globalRel, existed: true, beforeContent: file.content, afterContent,
              bom: file.bom, beforeSha256: file.sha256, beforeSize: file.size,
              placeholderMode: null, changes: tokenChanges, replacements: [],
            });
          }
        }
      }
    }
  }

  if (siteScope && template.themeCss != null) {
    const sfRel = policy.managedCssRel || 'src/styles/sf-custom.css';
    if (!policy.isAllowed(sfRel)) {
      const msg = `当前站点不允许写入 ${sfRel}，无法应用模板主题`;
      throw new HttpError(422, msg, 'TEMPLATE_TARGET_NOT_WRITABLE', { errors: [msg] });
    }
    const file = await readEditableFile(site, policy, sfRel);
    if (file.exists && (file.readOnly || file.content == null)) {
      throw new HttpError(409, `目标文件不可编辑：${sfRel}（${file.reason || '不可读'}）`, 'TEMPLATE_TARGET_UNREADABLE', { rel: sfRel });
    }
    const beforeContent = file.exists ? file.content : null;
    const original = file.exists ? file.content : defaultManagedCss();
    const parsedBefore = parseManagedCss(original);
    if (parsedBefore.broken) {
      throw new HttpError(409, 'sf-custom.css 托管段损坏，无法应用模板主题', 'MANAGED_CSS_BROKEN', { errors: parsedBefore.errors });
    }
    const baseOkBefore = Boolean(parsedBefore.sections.base)
      && parsedBefore.sections.base.content.trim() === SF_BASE_RULE;
    const themeBefore = parsedBefore.sections.theme ? parsedBefore.sections.theme.content.trim() : null;
    let working = ensureManagedCss(original);
    const parsedWorking = parseManagedCss(working);
    if (parsedWorking.broken) {
      throw new HttpError(409, 'sf-custom.css 托管段损坏，无法应用模板主题', 'MANAGED_CSS_BROKEN', { errors: parsedWorking.errors });
    }
    const themeSection = parsedWorking.sections.theme;
    const themeInner = `\n${template.themeCss}${template.themeCss.endsWith('\n') ? '' : '\n'}`;
    working = working.slice(0, themeSection.contentStart) + themeInner + working.slice(themeSection.contentEnd);
    const finalContent = ensureManagedCss(working);
    const newThemeTrim = template.themeCss.trim();
    if (!file.exists || finalContent !== beforeContent) {
      const themeChanges = [];
      if (!file.exists) {
        themeChanges.push({
          rel: sfRel, action: 'add-file', before: '', after: finalContent,
          diffSummary: `新建 ${sfRel}（sf:base 强制隐藏规则 + sf:theme 主题样式）`,
        });
      } else {
        if (!baseOkBefore || themeBefore === null) {
          themeChanges.push({
            rel: sfRel, action: 'ensure-base-css',
            before: parsedBefore.sections.base ? parsedBefore.sections.base.content.trim() : '(缺失)',
            after: SF_BASE_RULE,
            diffSummary: '补齐/规范化 sf:base 强制隐藏规则',
          });
        }
        if (themeBefore === null || themeBefore !== newThemeTrim) {
          themeChanges.push({
            rel: sfRel, action: 'replace-theme-css',
            before: themeBefore === null ? '' : parsedBefore.sections.theme.content.trim(),
            after: newThemeTrim,
            diffSummary: `整段替换 sf:theme 主题样式（${template.themeCss.split('\n').length} 行）`,
          });
        }
        if (!themeChanges.length) {
          themeChanges.push({
            rel: sfRel, action: 'replace-theme-css',
            before: themeBefore || '', after: newThemeTrim,
            diffSummary: '规范化 sf-custom.css 托管段并替换 sf:theme 主题样式',
          });
        }
      }
      pending.set(sfRel, {
        rel: sfRel,
        existed: file.exists,
        beforeContent: file.exists ? beforeContent : null,
        afterContent: finalContent,
        bom: file.exists ? file.bom : false,
        beforeSha256: file.exists ? file.sha256 : null,
        beforeSize: file.exists ? file.size : 0,
        placeholderMode: null,
        changes: themeChanges,
        replacements: [],
      });
    }
  }

  /* ---------------- 3) 过滤无实际变化的文件 + 交叉校验 ---------------- */
  const updates = [];
  for (const update of pending.values()) {
    if (update.existed && update.afterContent === update.beforeContent) continue;
    if (!update.existed && update.afterContent == null) continue;
    updates.push(update);
  }
  updates.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  if (!updates.length) {
    const msg = req.scope === 'page'
      ? '模板在所选页面上没有可应用的变更（未找到可替换区块或替换后内容无变化）'
      : '模板没有可应用的变更（未找到可替换区块，或令牌/主题与当前站点一致）';
    throw new HttpError(422, msg, 'TEMPLATE_NO_APPLICABLE_BLOCK', { warnings, errors: [msg] });
  }
  for (const update of updates) {
    if (update.placeholderMode !== null) {
      assertRenderedContentSafe(update.rel, update.beforeContent, update.afterContent, update.placeholderMode);
    } else {
      if (hasResidualPlaceholder(update.afterContent)) {
        throw new HttpError(422, `${update.rel} 渲染后仍残留 {{site. 占位符`, 'TEMPLATE_PLACEHOLDER_INVALID', { rel: update.rel });
      }
    }
  }
  validateContractAfterUpdates(site, analysis, updates, brandFileRel);
  // 最终托管 CSS 复核
  const sfUpdate = updates.find((u) => u.rel === (policy.managedCssRel || 'src/styles/sf-custom.css'));
  if (sfUpdate) ensureManagedCss(sfUpdate.afterContent);

  const changes = [];
  for (const update of updates) changes.push(...update.changes);
  const impacts = computeImpacts(analysis, updates, req.scope, req.pageId);
  const planId = `plan_${crypto.randomBytes(8).toString('hex')}`;
  const ttlMs = Number(options.planTtlMs) > 0 ? Number(options.planTtlMs) : TEMPLATE_PLAN_TTL_MS;
  const expiresAtMs = nowMs + ttlMs;
  const planRecord = {
    planId,
    siteId,
    template: { id: template.id, version: template.version, name: template.name, builtin: Boolean(builtin) },
    scope: req.scope,
    pageId: req.pageId || '',
    createdAt: nowMs,
    expiresAtMs,
    changes,
    impacts,
    warnings,
    files: updates.map((u) => ({
      rel: u.rel,
      existed: Boolean(u.existed),
      beforeContent: u.beforeContent,
      afterContent: u.afterContent,
      bom: Boolean(u.bom),
      beforeSha256: u.beforeSha256 || null,
      beforeSize: u.beforeSize || 0,
      placeholderMode: u.placeholderMode,
    })),
  };
  templatePlans.set(planId, planRecord);
  while (templatePlans.size > MAX_PLANS) {
    const oldest = templatePlans.keys().next().value;
    if (oldest === undefined) break;
    templatePlans.delete(oldest);
  }
  return {
    planId,
    siteId,
    template: { ...planRecord.template },
    scope: req.scope,
    pageId: req.pageId || '',
    expiresAt: new Date(expiresAtMs).toISOString(),
    changes,
    impacts,
    warnings,
    requiresConfirm: true,
    files: updates.map((u) => u.rel),
  };
}

function normalizeApplyRequest(input = {}) {
  const allowed = ['siteId', 'planId', 'requestId', 'lockId', 'expected'];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new HttpError(400, `请求包含未知字段：${key}`, 'UNKNOWN_FIELD');
  }
  if (typeof input.planId !== 'string' || !input.planId) throw new HttpError(400, '缺少 planId', 'INVALID_PLAN_ID');
  const requestId = assertRequestId(input.requestId);
  if (input.lockId !== undefined && typeof input.lockId !== 'string') {
    throw new HttpError(400, 'lockId 必须为字符串', 'INVALID_LOCK_REQUEST');
  }
  let expected = {};
  if (input.expected !== undefined) {
    if (!input.expected || typeof input.expected !== 'object' || Array.isArray(input.expected)) {
      throw new HttpError(400, 'expected 必须为对象', 'INVALID_EXPECTED');
    }
    expected = input.expected;
  }
  return { planId: input.planId, requestId, lockId: input.lockId, expected };
}

/**
 * 应用模板计划：
 * options: { homeDir, lockCheck?, lease?, failpoint?, idempotencyCache?, now?, keepRecent?, keepDays?, minKeep? }
 */
export async function applyTemplate({ site, homeDir, request, options = {} } = {}) {
  const siteId = assertSiteId(site?.id);
  const req = normalizeApplyRequest({ ...(request || {}), siteId: request?.siteId ?? siteId });
  if (request && request.siteId !== undefined && String(request.siteId) !== siteId) {
    throw new HttpError(400, 'siteId 与请求站点不一致', 'SITE_ID_MISMATCH');
  }
  const cache = options.idempotencyCache || defaultIdempotency;
  // 层级能力在幂等缓存/计划查询之前强制，确保 capabilities.templates=false 的站点不会返回成功结果
  const analysis = analyzeSite(site);
  assertTemplateLevelSupported(analysis);
  const ticket = cache.begin(`template-apply:${siteId}:${req.requestId}`);
  if (ticket.hit) return ticket.result;
  try {
    const result = await runApplyTemplate({ site, siteId, homeDir, req, options, analysis });
    ticket.finish(result);
    return result;
  } catch (e) {
    ticket.abort();
    throw e;
  }
}

async function runApplyTemplate({ site, siteId, homeDir, req, options, analysis }) {
  const nowFn = nowFnOf(options);
  const nowMs = nowFn();
  pruneTemplatePlans(nowMs);
  const plan = templatePlans.get(req.planId);
  if (!plan || plan.siteId !== siteId || plan.expiresAtMs <= nowMs) {
    if (plan) templatePlans.delete(req.planId);
    throw new HttpError(409, '模板应用计划不存在、已过期或与站点不匹配，请重新生成计划', 'PLAN_STALE');
  }
  if (analysis.readOnly) {
    throw new HttpError(403, '当前站点层级仅只读，不能应用模板', 'LEVEL_READ_ONLY', { supportLevel: analysis.supportLevel });
  }
  const policy = analysis.policy;
  const brandFileRel = policy.brandFile || site.brandFile || DEFAULT_BRAND_FILE;
  const session = beginWrite({
    siteId, lockId: req.lockId, label: '应用模板',
    lockCheck: options.lockCheck, lease: options.lease,
  });
  try {
    // 重新校验磁盘基线 / expected / 目标可替换性
    const diskStates = new Map();
    for (const filePlan of plan.files) {
      const rel = filePlan.rel;
      const check = policy.classify(rel);
      if (!check.allowed) {
        throw new HttpError(409, `目标路径已不在可写白名单内：${rel}，请重新生成计划`, 'PLAN_STALE', { rel });
      }
      let resolved;
      try {
        resolved = await resolveSafePath(site.path, rel, { mustExist: false });
        if (!resolved.exists) await ensureSafeParent(site.path, rel);
      } catch (e) {
        throw new HttpError(409, `目标路径已不可用：${rel}（${e?.message || e}），请重新生成计划`, 'PLAN_STALE', { rel });
      }
      const state = resolved.exists
        ? await computeFileState(resolved.abs)
        : { exists: false, buffer: null, sha256: null, size: 0 };
      let mtimeMs = 0;
      if (resolved.exists) {
        try { mtimeMs = (await fsp.stat(resolved.abs)).mtimeMs; } catch { mtimeMs = 0; }
      }
      const disk = {
        exists: state.exists, buffer: state.buffer, sha256: state.sha256, size: state.size,
        mtimeMs, abs: resolved.abs, disk: { exists: state.exists, sha256: state.exists ? state.sha256 : null, size: state.exists ? state.size : 0, mtimeMs },
      };
      if (Boolean(state.exists) !== Boolean(filePlan.existed)) {
        throw new HttpError(409, `文件存在状态在规划后已变化：${rel}，请重新生成计划`, 'PLAN_STALE', { rel, conflicts: [{ rel, reason: state.exists ? 'created' : 'deleted' }] });
      }
      if (state.exists && state.sha256 !== filePlan.beforeSha256) {
        throw new HttpError(409, `文件在规划后已被修改：${rel}，请重新生成计划`, 'PLAN_STALE', {
          rel,
          conflicts: [{ rel, reason: 'modified', baselineSha: filePlan.beforeSha256, diskSha: state.sha256 }],
        });
      }
      if (Object.prototype.hasOwnProperty.call(req.expected, rel)) {
        const exp = req.expected[rel];
        const expOk = state.exists
          ? exp === state.sha256
          : (exp === null || exp === '' || exp === undefined);
        if (!expOk) {
          throw new HttpError(409, `磁盘哈希与 expected 不一致：${rel}，请重新生成计划`, 'PLAN_STALE', {
            rel,
            conflicts: [{ rel, reason: state.exists ? 'modified' : 'deleted', expectedSha: exp ?? null, diskSha: state.exists ? state.sha256 : null }],
          });
        }
      }
      // 重新校验目标可替换性（基于当前磁盘内容）
      const blockChanges = plan.changes.filter((c) => c.rel === rel && c.action === 'replace-block');
      if (blockChanges.length) {
        const decoded = decodeTextBuffer(state.buffer);
        if (!decoded.ok) throw new HttpError(409, `目标文件编码异常：${rel}，请重新生成计划`, 'PLAN_STALE', { rel });
        if (Boolean(decoded.bom) !== Boolean(filePlan.bom)) {
          throw new HttpError(409, `目标文件 BOM 状态在规划后变化：${rel}，请重新生成计划`, 'PLAN_STALE', { rel });
        }
        const parsed = parseContractSource(rel, decoded.text, { brandFile: brandFileRel });
        for (const change of blockChanges) {
          const block = parsed.blocks.find((b) => b.blockId === change.blockId);
          if (!block || block.type !== change.blockType || !block.replaceable || block.duplicate) {
            throw new HttpError(409, `目标区块 ${change.blockId || change.blockType} 已不存在或不再可替换：${rel}，请重新生成计划`, 'PLAN_STALE', {
              rel, blockId: change.blockId || null, blockType: change.blockType || null,
            });
          }
        }
      }
      diskStates.set(rel, disk);
    }

    // 写入前复验 frontmatter / 占位符 / 契约 / 托管 CSS
    for (const filePlan of plan.files) {
      assertRenderedContentSafe(filePlan.rel, filePlan.beforeContent, filePlan.afterContent, filePlan.placeholderMode);
    }
    validateContractAfterUpdates(site, analysis, plan.files, brandFileRel);
    const sfRel = policy.managedCssRel || 'src/styles/sf-custom.css';
    const sfPlan = plan.files.find((f) => f.rel === sfRel);
    if (sfPlan) ensureManagedCss(sfPlan.afterContent);

    // 应用前快照
    await fireFailpoint(options.failpoint, 'snapshot:before', { phase: 'template-apply' });
    const snapshot = await createSnapshot({
      siteId,
      homeDir,
      kind: 'template-apply',
      label: `应用模板 ${plan.template.id}@${plan.template.version}`,
      pageId: plan.pageId || '',
      template: { id: plan.template.id, version: plan.template.version },
      note: plan.planId,
      entries: plan.files.map((f) => {
        const st = diskStates.get(f.rel);
        return st.exists
          ? { rel: f.rel, content: st.buffer }
          : { rel: f.rel, existed: false };
      }),
      now: nowFn(),
    });
    await fireFailpoint(options.failpoint, 'snapshot:after', { snapshotId: snapshot.id });

    // 统一多文件事务：原子写 + 回读校验 + 失败补偿
    const items = plan.files.map((f) => {
      const st = diskStates.get(f.rel);
      const body = Buffer.from(f.afterContent, 'utf8');
      const newBuffer = f.bom ? Buffer.concat([BOM, body]) : body;
      return {
        rel: f.rel,
        abs: st.abs,
        action: 'write',
        oldExists: st.exists,
        oldContent: st.exists ? st.buffer : null,
        oldSha256: st.exists ? st.sha256 : null,
        oldSize: st.exists ? st.size : 0,
        newContent: newBuffer,
        newSha256: sha256(newBuffer),
      };
    });
    await executeJournaledWrite({
      siteId,
      homeDir,
      journal: {
        kind: 'template-apply',
        requestId: req.requestId,
        snapshotId: snapshot.id,
        note: plan.planId,
      },
      items,
      failpoint: options.failpoint,
      verifyParent: async (rel) => { await ensureSafeParent(site.path, rel); },
    });
    templatePlans.delete(plan.planId);

    // 新基线
    const baselines = [];
    for (const f of plan.files) {
      const resolved = await resolveSafePath(site.path, f.rel, { mustExist: false });
      const state = resolved.exists ? await computeFileState(resolved.abs) : { exists: false, sha256: null, size: 0 };
      let mtimeMs = 0;
      if (resolved.exists) { try { mtimeMs = (await fsp.stat(resolved.abs)).mtimeMs; } catch { mtimeMs = 0; } }
      baselines.push({
        rel: f.rel, exists: state.exists, sha256: state.exists ? state.sha256 : null,
        size: state.exists ? state.size : 0, mtimeMs,
      });
    }
    try {
      await cleanupSnapshots({
        siteId, homeDir, now: nowFn(),
        keepRecent: options.keepRecent, keepDays: options.keepDays, minKeep: options.minKeep,
      });
    } catch { /* 清理失败不影响应用结果 */ }
    // applied-templates.json（仅展示缓存，不是事实源）
    try {
      const cacheDir = path.join(siteDataDir(siteId, { homeDir }), 'cache');
      await ensureDataDir(cacheDir);
      const cacheFile = path.join(cacheDir, 'applied-templates.json');
      let applied = [];
      try {
        const old = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
        if (old && Array.isArray(old.applied)) applied = old.applied;
      } catch { applied = []; }
      applied.unshift({
        templateId: plan.template.id,
        version: plan.template.version,
        name: plan.template.name,
        snapshotId: snapshot.id,
        planId: plan.planId,
        scope: plan.scope,
        pageId: plan.pageId || '',
        appliedAt: isoNow(),
      });
      await atomicWriteFile(
        cacheFile,
        `${JSON.stringify({ version: 1, applied: applied.slice(0, 10) }, null, 2)}\n`,
        0o600,
        { tmpPrefix: '.sf-tmp-' },
      );
    } catch { /* 展示缓存失败不影响应用 */ }
    return {
      ok: true,
      snapshotId: snapshot.id,
      files: baselines,
      appliedTemplate: {
        id: plan.template.id,
        version: plan.template.version,
      },
      warnings: plan.warnings,
    };
  } finally {
    session.release();
  }
}
