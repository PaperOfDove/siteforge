/**
 * 零依赖 ZIP 最小读取器（store/deflate），用于 SiteForge v1 受限模板包导入。
 * 安全口径：单包原始/解压总量 ≤10MB、条目数 ≤256、单文件解压 ≤2MB（模板校验层进一步收紧
 * 到文本 ≤1MB / 缩略图 ≤512KB）、拒绝加密/分卷/ZIP64/不支持压缩方法/符号链接/目录条目/
 * 隐藏条目/路径穿越/绝对路径/盘符/ADS/保留名/重复条目（大小写不敏感）/压缩比异常。
 */
import zlib from 'node:zlib';

export const ZIP_LIMITS = {
  maxEntries: 256,
  maxArchiveBytes: 10 * 1024 * 1024,
  maxFileUncompressed: 2 * 1024 * 1024,
  maxTotalUncompressed: 10 * 1024 * 1024,
  maxCompressionRatio: 100,
};

export class ZipReadError extends Error {
  constructor(message, code = 'ZIP_INVALID') {
    super(message);
    this.name = 'ZipReadError';
    this.code = code;
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const INVALID_PATH_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/;
const MAX_PATH_LENGTH = 260;

/**
 * 校验并返回模板包内相对路径（POSIX 形式）。
 * 拒绝：空路径/绝对路径/盘符/反斜杠/空段/./../隐藏段（含 .DS_Store）/目录条目/控制字符/
 * 冒号(ADS)/非法字符/段尾点或空格/Windows 保留设备名/超长。
 */
export function validateEntryPath(rawPath) {
  if (typeof rawPath !== 'string') throw new ZipReadError('模板包条目路径必须为字符串');
  const rel = rawPath;
  if (!rel) throw new ZipReadError('模板包包含空路径条目');
  if (rel.length > MAX_PATH_LENGTH) throw new ZipReadError(`模板包条目路径过长（超过 ${MAX_PATH_LENGTH} 字符）：${rel.slice(0, 40)}…`);
  if (rel.includes('\\')) throw new ZipReadError(`模板包条目路径不能包含反斜杠：${rel}`);
  if (rel.endsWith('/')) throw new ZipReadError(`模板包不允许目录条目：${rel}`);
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) throw new ZipReadError(`模板包条目不能使用绝对路径或盘符：${rel}`);
  if (rel.includes('//')) throw new ZipReadError(`模板包条目路径包含空段：${rel}`);
  if (INVALID_PATH_CHARS.test(rel)) throw new ZipReadError(`模板包条目路径包含非法字符：${rel}`);
  const segs = rel.split('/');
  for (const seg of segs) {
    if (!seg) throw new ZipReadError(`模板包条目路径包含空段：${rel}`);
    if (seg === '.' || seg === '..') throw new ZipReadError(`模板包条目路径不允许 . 或 .. 段：${rel}`);
    if (seg.startsWith('.')) throw new ZipReadError(`模板包不允许隐藏条目：${rel}`);
    if (seg === '__MACOSX') throw new ZipReadError(`模板包不允许系统元数据目录：${rel}`);
    if (seg !== seg.trim() || seg.endsWith('.') || seg.endsWith(' ')) {
      throw new ZipReadError(`模板包条目路径段不能以空白或点结尾：${rel}`);
    }
    if (WINDOWS_RESERVED.test(seg.split('.')[0])) {
      throw new ZipReadError(`模板包条目路径包含 Windows 保留设备名：${rel}`);
    }
  }
  return rel;
}

/** 严格 base64 解码（允许空白字符，但必须是合法标准 base64；空串解码为空 Buffer）。 */
export function decodeBase64Strict(value, label = 'base64') {
  if (typeof value !== 'string') throw new ZipReadError(`${label} 必须为字符串`);
  const compact = value.replace(/\s+/g, '');
  if (compact.length % 4 !== 0) throw new ZipReadError(`${label} 不是合法的 base64 编码`);
  let pad = 0;
  if (compact.endsWith('==')) pad = 2;
  else if (compact.endsWith('=')) pad = 1;
  const dataLen = compact.length - pad;
  // 逐字符校验：避免超长字符串上的正则回溯/栈溢出（请求体上限 14MB）
  for (let i = 0; i < compact.length; i += 1) {
    const code = compact.charCodeAt(i);
    if (i >= dataLen) {
      if (code !== 61) throw new ZipReadError(`${label} 不是合法的 base64 编码`);
      continue;
    }
    const ok = (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 43 || code === 47;
    if (!ok) throw new ZipReadError(`${label} 不是合法的 base64 编码`);
  }
  return Buffer.from(compact, 'base64');
}

function readUInt16(buf, offset) {
  if (offset + 2 > buf.length) throw new ZipReadError('ZIP 数据截断');
  return buf.readUInt16LE(offset);
}

function readUInt32(buf, offset) {
  if (offset + 4 > buf.length) throw new ZipReadError('ZIP 数据截断');
  return buf.readUInt32LE(offset);
}

/**
 * 规范化模板包条目：
 *  - 校验路径/重复（大小写不敏感）/单文件 ≤2MB/条目数 ≤256/总量 ≤10MB；
 *  - 若条目位于单一顶层目录（如 paper-warm-1.0.0/manifest.json），剥离该公共前缀；
 *  - 最终必须存在根级 manifest.json。
 */
export function normalizePackageEntries(entries, options = {}) {
  const limits = { ...ZIP_LIMITS, ...(options.limits || {}) };
  if (!Array.isArray(entries)) throw new ZipReadError('模板包条目列表不合法');
  if (entries.length === 0) throw new ZipReadError('模板包为空（缺少 manifest.json 与模板文件）');
  if (entries.length > limits.maxEntries) {
    throw new ZipReadError(`模板包条目数超过上限（最多 ${limits.maxEntries} 个）`);
  }
  const seen = new Set();
  let total = 0;
  const raw = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') throw new ZipReadError('模板包条目格式不合法');
    const path = validateEntryPath(entry.path);
    const key = path.toLowerCase();
    if (seen.has(key)) throw new ZipReadError(`模板包包含重复条目（大小写不敏感）：${path}`);
    seen.add(key);
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '');
    if (data.length > limits.maxFileUncompressed) {
      throw new ZipReadError(`模板包单文件解压后超过 2MB 上限：${path}`);
    }
    total += data.length;
    if (total > limits.maxTotalUncompressed) {
      throw new ZipReadError('模板包解压后总量超过 10MB 上限');
    }
    raw.push({ path, data });
  }

  // 单一顶层目录包裹（常见 zip 形态）：剥离前缀，使 manifest 路径为包内相对路径
  let list = raw;
  const hasRootManifest = raw.some((e) => e.path === 'manifest.json');
  if (!hasRootManifest) {
    const wrapperCandidates = raw
      .map((e) => { const m = e.path.match(/^([^/]+)\/manifest\.json$/); return m ? m[1] : null; })
      .filter(Boolean);
    if (wrapperCandidates.length !== 1) {
      throw new ZipReadError('模板包缺少根级 manifest.json（若使用顶层目录包裹，必须只包含一个模板目录）');
    }
    const prefix = `${wrapperCandidates[0]}/`;
    if (!raw.every((e) => e.path.startsWith(prefix))) {
      throw new ZipReadError('模板包顶层目录结构不合法（条目不在同一包裹目录下）');
    }
    list = raw.map((e) => ({ path: e.path.slice(prefix.length), data: e.data }));
    if (!list.some((e) => e.path === 'manifest.json')) throw new ZipReadError('模板包缺少根级 manifest.json');
  }
  return list;
}

/**
 * 读取 ZIP（store/deflate）并返回规范化条目 [{path, data}]。
 * 任何结构/安全/大小问题抛 ZipReadError（message 为中文原因）。
 */
export function readZip(input, options = {}) {
  const limits = { ...ZIP_LIMITS, ...(options.limits || {}) };
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  if (buf.length === 0) throw new ZipReadError('ZIP 文件为空');
  if (buf.length > limits.maxArchiveBytes) {
    throw new ZipReadError(`模板包原始大小超过 10MB 上限（当前 ${buf.length} 字节）`);
  }
  if (buf.length < 22) throw new ZipReadError('不是合法的 ZIP 文件（长度不足）');
  // 查找 EOCD（从尾部向前，最多 65535 字节注释）
  let eocd = -1;
  const minOffset = Math.max(0, buf.length - 22 - 0xFFFF);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = readUInt16(buf, i + 20);
      if (i + 22 + commentLen === buf.length) { eocd = i; break; }
    }
  }
  if (eocd < 0) throw new ZipReadError('不是合法的 ZIP 文件（未找到中央目录结尾）');
  const diskNumber = readUInt16(buf, eocd + 4);
  const cdStartDisk = readUInt16(buf, eocd + 6);
  const entriesOnDisk = readUInt16(buf, eocd + 8);
  const totalEntries = readUInt16(buf, eocd + 10);
  const cdSize = readUInt32(buf, eocd + 12);
  const cdOffset = readUInt32(buf, eocd + 16);
  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ZipReadError('不支持分卷/多磁盘 ZIP');
  }
  if (totalEntries === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
    throw new ZipReadError('不支持 ZIP64 或条目数异常');
  }
  if (totalEntries === 0) throw new ZipReadError('ZIP 中没有任何条目');
  if (totalEntries > limits.maxEntries) {
    throw new ZipReadError(`ZIP 条目数超过上限（最多 ${limits.maxEntries} 个）`);
  }
  if (cdOffset + cdSize > buf.length || cdOffset + cdSize > eocd) {
    throw new ZipReadError('ZIP 中央目录越界（文件损坏）');
  }

  const entries = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;
  const seen = new Set();
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > cdOffset + cdSize) throw new ZipReadError('ZIP 中央目录条目截断');
    if (readUInt32(buf, cursor) !== 0x02014b50) throw new ZipReadError('ZIP 中央目录签名不正确');
    const flags = readUInt16(buf, cursor + 8);
    const method = readUInt16(buf, cursor + 10);
    const crcExpected = readUInt32(buf, cursor + 16);
    const compSize = readUInt32(buf, cursor + 20);
    const uncompSize = readUInt32(buf, cursor + 24);
    const nameLen = readUInt16(buf, cursor + 28);
    const extraLen = readUInt16(buf, cursor + 30);
    const commentLen = readUInt16(buf, cursor + 32);
    const diskStart = readUInt16(buf, cursor + 34);
    const externalAttr = readUInt32(buf, cursor + 38);
    const localOffset = readUInt32(buf, cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) throw new ZipReadError('ZIP 中央目录条目越界');
    const nameBytes = buf.subarray(nameStart, nameEnd);
    let name;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
      throw new ZipReadError('ZIP 条目名不是合法 UTF-8');
    }
    cursor = nameEnd + extraLen + commentLen;

    if (flags & 0x0001 || flags & 0x0040 || flags & 0x2000) throw new ZipReadError(`ZIP 包含加密条目，不支持：${name}`);
    if (diskStart !== 0) throw new ZipReadError(`不支持分卷 ZIP（条目位于其他磁盘）：${name}`);
    if (method !== 0 && method !== 8) throw new ZipReadError(`ZIP 使用了不支持的压缩方法（${method}）：${name}`);
    if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
      throw new ZipReadError(`不支持 ZIP64 条目：${name}`);
    }
    const mode = (externalAttr >>> 16) & 0xFFFF;
    const fileType = mode & 0xF000;
    if (fileType === 0xA000) throw new ZipReadError(`ZIP 包含符号链接条目，不支持：${name}`);
    if (fileType === 0x4000 || name.endsWith('/')) throw new ZipReadError(`ZIP 包含目录条目，不支持：${name}`);
    if (fileType !== 0 && fileType !== 0x8000) throw new ZipReadError(`ZIP 包含特殊文件条目，不支持：${name}`);
    const path = validateEntryPath(name);
    const lower = path.toLowerCase();
    if (seen.has(lower)) throw new ZipReadError(`ZIP 包含重复条目（大小写不敏感）：${path}`);
    seen.add(lower);

    if (uncompSize > limits.maxFileUncompressed) {
      throw new ZipReadError(`ZIP 条目解压后超过 2MB 上限：${path}`);
    }
    if (uncompSize > 0 && (compSize === 0 || uncompSize / Math.max(compSize, 1) > limits.maxCompressionRatio)) {
      throw new ZipReadError(`ZIP 条目压缩比异常（疑似 ZIP 炸弹）：${path}`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > limits.maxTotalUncompressed) {
      throw new ZipReadError('ZIP 解压后总量超过 10MB 上限');
    }

    // 本地文件头
    if (localOffset + 30 > buf.length || readUInt32(buf, localOffset) !== 0x04034b50) {
      throw new ZipReadError(`ZIP 本地文件头损坏：${path}`);
    }
    const localFlags = readUInt16(buf, localOffset + 6);
    if (localFlags & 0x0001 || localFlags & 0x0040) throw new ZipReadError(`ZIP 包含加密条目，不支持：${path}`);
    const localNameLen = readUInt16(buf, localOffset + 26);
    const localExtraLen = readUInt16(buf, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) throw new ZipReadError(`ZIP 数据越界（文件损坏）：${path}`);
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      if (compSize !== uncompSize) throw new ZipReadError(`ZIP store 条目大小不一致：${path}`);
      data = Buffer.from(compressed);
    } else {
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: limits.maxFileUncompressed + 1 });
      } catch (e) {
        if (e?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength/i.test(String(e?.message || ''))) {
          throw new ZipReadError(`ZIP 条目解压后超过 2MB 上限：${path}`);
        }
        throw new ZipReadError(`ZIP deflate 解压失败：${path}`);
      }
      if (data.length !== uncompSize) throw new ZipReadError(`ZIP 条目解压大小与声明不一致（文件损坏）：${path}`);
    }
    if (crc32(data) !== crcExpected) throw new ZipReadError(`ZIP 条目 CRC32 校验失败（文件损坏）：${path}`);
    entries.push({ path, data });
  }
  if (cursor > cdOffset + cdSize) throw new ZipReadError('ZIP 中央目录长度不一致（文件损坏）');
  return normalizePackageEntries(entries, { limits });
}

/**
 * 从文件夹导入形态读取模板包：files=[{path, base64}]。
 * 与 ZIP 共用路径/重复/大小/包裹目录规范化规则。
 */
export function readPackageFromFiles(files, options = {}) {
  const limits = { ...ZIP_LIMITS, ...(options.limits || {}) };
  if (!Array.isArray(files) || files.length === 0) throw new ZipReadError('files 必须为非空数组');
  if (files.length > limits.maxEntries) throw new ZipReadError(`模板包文件数超过上限（最多 ${limits.maxEntries} 个）`);
  const entries = [];
  let total = 0;
  for (const item of files) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ZipReadError('files 元素必须为对象');
    for (const key of Object.keys(item)) {
      if (!['path', 'base64'].includes(key)) throw new ZipReadError(`files 元素包含未知字段：${key}`);
    }
    if (typeof item.path !== 'string') throw new ZipReadError('files 元素缺少 path');
    const path = validateEntryPath(item.path);
    const data = decodeBase64Strict(item.base64, `files[${path}]`);
    if (data.length > limits.maxFileUncompressed) throw new ZipReadError(`模板包单文件解压后超过 2MB 上限：${path}`);
    total += data.length;
    if (total > limits.maxTotalUncompressed) throw new ZipReadError('模板包解压后总量超过 10MB 上限');
    entries.push({ path, data });
  }
  return normalizePackageEntries(entries, { limits });
}
