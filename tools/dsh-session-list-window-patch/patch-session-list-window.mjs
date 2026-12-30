import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const INDEX_PATH = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js';
const TYPERT_PATH = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js';
// 默认 asar：--asar 显式 > DSH_APP_ASAR > 常见布局，取第一个真实存在的文件；
// 2026-12-30：旧默认只认 %ProgramFiles% 会让手动 --status 读不到非默认安装目录的 asar。
const ASAR_CANDIDATES = [
  process.env.DSH_APP_ASAR?.trim(),
  path.join(process.env.ProgramFiles || 'C:\\Program Files', 'DeepSeek Harness', 'resources', 'app.asar'),
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'DeepSeek Harness', 'resources', 'app.asar'),
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'DeepSeek Harness', 'resources', 'app.asar'),
].filter(Boolean);
const DEFAULT_ASAR = ASAR_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || ASAR_CANDIDATES[ASAR_CANDIDATES.length - 1];
const MARKER = '// dsh-session-list-window-patch:v1';

// 白名单按 DSH 版本分档：每个实测过的版本保留 original（安装包原样）与 patched
// （本工具打完后的）size+sha256；两档都命中同一版本才算 missing/applied。
// 新增版本：对未打补丁的现役 asar 副本跑 `--plan --asar <副本>`，把打印出的 patched
// size/sha256 填进来（见 README「新增版本」）。
const PRODUCTION_MEMBERS = Object.freeze([
  Object.freeze({
    kind: 'index',
    path: INDEX_PATH,
    variants: Object.freeze([
      Object.freeze({
        version: '0.3.0-rc.2',
        original: Object.freeze({
          size: 149559,
          sha256: 'b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28',
        }),
        patched: Object.freeze({
          size: 150410,
          sha256: '1a4235cfbd59d3a011d4356918e4bf4b7e09ff43bd5874026920e54a5e571f76',
        }),
      }),
      Object.freeze({
        version: '0.4.0-rc.2',
        original: Object.freeze({
          size: 155565,
          sha256: '9641023b758beb5c2953a5d097bd849facbd3b8fa0519a53a165053fcdfc5ada',
        }),
        patched: Object.freeze({
          size: 156416,
          sha256: 'c90c4b58d1a6c4d8f8cbb60e8465d598edbe960d68bd5f41d1df989e9f4ce735',
        }),
      }),
    ]),
  }),
  Object.freeze({
    kind: 'typert',
    path: TYPERT_PATH,
    variants: Object.freeze([
      Object.freeze({
        version: '0.3.0-rc.2',
        original: Object.freeze({
          size: 342677,
          sha256: 'e43cec9764bd7dd2a0e38be6e6fc342d06b1ecc39981f115f9c45d3abe5dafce',
        }),
        patched: Object.freeze({
          size: 343255,
          sha256: '9aab9c5c89e6853b79ee66d475cb903685c8b4c91a8aa8ff5b51822f102b09d3',
        }),
      }),
      Object.freeze({
        version: '0.4.0-rc.2',
        original: Object.freeze({
          size: 352471,
          sha256: 'b12ad304a964438e026a68ceb28a4862f0fc355a7333ae2cefe79cf5abd7ff0f',
        }),
        patched: Object.freeze({
          size: 352819,
          sha256: 'ce08f3ddbb2032305441fc0bc63e53a0fabb9d3259e26bfa3db26dd9a3bba1b7',
        }),
      }),
    ]),
  }),
]);

const P1_OLD = [
  '\tasync list(signal) {',
  '\t\tsignal?.throwIfAborted();',
  '\t\tconst records = await this.ctx.sessionQuery.listSessions(signal);',
  '\t\tsignal?.throwIfAborted();',
].join('\n');

const P1_NEW = [
  '\t// dsh-session-list-window-patch:v1',
  '\tasync list(signal, request = {}) {',
  '\t\tsignal?.throwIfAborted();',
  '\t\tconst records = await this.ctx.sessionQuery.listSessions(signal);',
  '\t\tsignal?.throwIfAborted();',
  '\t\tconst wantedIds = request !== null && typeof request === "object" && Array.isArray(request.sessionIds) && request.sessionIds.length > 0 ? request.sessionIds : void 0;',
  '\t\tconst scoped = wantedIds === void 0 ? records : records.filter((record) => wantedIds.includes(record.header.id));',
  '\t\tconst since = request !== null && typeof request === "object" && typeof request.updatedSince === "number" ? request.updatedSince : void 0;',
].join('\n');

const P2_OLD = [
  '\t\tfor (const record of records) {',
  '\t\t\tsignal?.throwIfAborted();',
  '\t\t\tconst live = this.ctx.sessions.get(record.header.id);',
  '\t\t\tif (live !== void 0) items.push(this.summaryFor(live));',
  '\t\t\telse if (record.header.cwd !== void 0) cold.push(record);',
].join('\n');

const P2_NEW = [
  '\t\tfor (const record of scoped) {',
  '\t\t\tsignal?.throwIfAborted();',
  '\t\t\tconst live = this.ctx.sessions.get(record.header.id);',
  '\t\t\tif (live !== void 0) {',
  '\t\t\t\tconst item = this.summaryFor(live);',
  '\t\t\t\tif (since === void 0 || item.updatedAt >= since) items.push(item);',
  '\t\t\t}',
  '\t\t\telse if (record.header.cwd !== void 0) cold.push(record);',
].join('\n');

const P3_OLD = '\t\t\titems.push(this.summarizeCold(record));';

const P3_NEW = [
  '\t\t\tconst item = this.summarizeCold(record);',
  '\t\t\tif (since === void 0 || item.updatedAt >= since) items.push(item);',
].join('\n');

const P4_OLD = [
  '\t\tasync list(_request, signal) {',
  '\t\t\treturn { items: (await this.listState.list(signal)).filter((item) => this.ctx.remoteAccess.allows({',
  '\t\t\t\tkind: "session",',
  '\t\t\t\tid: item.sessionId',
  '\t\t\t})) };',
  '\t\t}',
].join('\n');

const P4_NEW = [
  '\t\tasync list(_request, signal) {',
  '\t\t\tconst kept = (await this.listState.list(signal, _request)).filter((item) => this.ctx.remoteAccess.allows({',
  '\t\t\t\tkind: "session",',
  '\t\t\t\tid: item.sessionId',
  '\t\t\t}));',
  '\t\t\tconst limit = _request === null || typeof _request !== "object" ? void 0 : _request.limit;',
  '\t\t\treturn { items: typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? kept.slice(0, limit) : kept };',
  '\t\t}',
].join('\n');

const P5_OLD = [
  "const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema$value ??= z.object({",
  "  'cursor': z.string().readonly().optional(),",
  '}))',
].join('\n');

const P5_NEW = [
  '// dsh-session-list-window-patch:v1',
  "const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema$value ??= z.object({",
  "  'cursor': z.string().readonly().optional(),",
  "  'sessionIds': z.array(z.string()).readonly().optional(),",
  "  'updatedSince': z.number().readonly().optional(),",
  "  'limit': z.number().readonly().optional(),",
  '}))',
].join('\n');

const P6_OLD = [
  "const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema$value ??= z.strictObject({",
  "  'cursor': z.string().readonly().optional(),",
  '}))',
].join('\n');

const P6_NEW = [
  "const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema$value ??= z.strictObject({",
  "  'cursor': z.string().readonly().optional(),",
  "  'sessionIds': z.array(z.string()).readonly().optional(),",
  "  'updatedSince': z.number().readonly().optional(),",
  "  'limit': z.number().readonly().optional(),",
  '}))',
].join('\n');

// P7A/P7B（对外公布的 jsonSchema 字面量）故意不参与替换。每处约 +113 B，而现役
// asar 头部 JSON 余量只有 2 B，两处都要打就必须重建 asar 头（整体移位所有绝对偏移）。
// 宿主实际解码走 zod（P5/P6），0.4 前的实机行为也证明多余字段是被 zod strip 而不是
// 被 jsonSchema 拒绝，所以这两行字面量保持原样。下面的常量作为死代码保留，供将来
// 若重建头部时再启用；不要把它们接进 transformTypertHost。
const P7A_OLD = '            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":true},';
const P7A_NEW = '            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"},"sessionIds":{"type":"array","items":{"type":"string"}},"updatedSince":{"type":"number"},"limit":{"type":"number"}},"required":[],"additionalProperties":true},';

const P7B_OLD = '            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":false},';
const P7B_NEW = '            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"},"sessionIds":{"type":"array","items":{"type":"string"}},"updatedSince":{"type":"number"},"limit":{"type":"number"}},"required":[],"additionalProperties":false},';

function countOccurrences(text, needle) {
  if (needle.length === 0) return 0;
  let count = 0;
  let at = 0;
  while ((at = text.indexOf(needle, at)) !== -1) {
    count += 1;
    at += needle.length;
  }
  return count;
}

function assertCount(text, needle, expected, label) {
  const actual = countOccurrences(text, needle);
  if (actual !== expected) {
    throw new Error(label + ': expected ' + expected + ' occurrence(s), got ' + actual);
  }
}

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function removeSelfCreated(filePath) {
  if (filePath === null) return;
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // cleanup failure must not replace the original error
  }
}

function replaceOnce(source, oldStr, newStr, label) {
  assertCount(source, oldStr, 1, label + ' old anchor before patch');
  assertCount(source, newStr, 0, label + ' new anchor before patch');
  const next = source.replace(oldStr, newStr);
  assertCount(next, oldStr, 0, label + ' old anchor after patch');
  assertCount(next, newStr, 1, label + ' new anchor after patch');
  return next;
}

export function transformIndexJs(source) {
  const markerCount = countOccurrences(source, MARKER);
  if (markerCount === 1) {
    assertCount(source, P1_NEW, 1, 'P1 new anchor (already patched)');
    assertCount(source, P2_NEW, 1, 'P2 new anchor (already patched)');
    assertCount(source, P3_NEW, 1, 'P3 new anchor (already patched)');
    assertCount(source, P4_NEW, 1, 'P4 new anchor (already patched)');
    assertCount(source, P1_OLD, 0, 'P1 old anchor (already patched)');
    assertCount(source, P2_OLD, 0, 'P2 old anchor (already patched)');
    assertCount(source, P3_OLD, 0, 'P3 old anchor (already patched)');
    assertCount(source, P4_OLD, 0, 'P4 old anchor (already patched)');
    return { source, changed: false, markerCount: 1 };
  }
  if (markerCount > 1) {
    throw new Error('index.js marker count ' + markerCount + ' > 1');
  }

  let next = source;
  next = replaceOnce(next, P1_OLD, P1_NEW, 'P1');
  next = replaceOnce(next, P2_OLD, P2_NEW, 'P2');
  next = replaceOnce(next, P3_OLD, P3_NEW, 'P3');
  next = replaceOnce(next, P4_OLD, P4_NEW, 'P4');

  assertCount(next, MARKER, 1, 'index.js marker after patch');
  assertCount(next, P1_OLD, 0, 'P1 old anchor final');
  assertCount(next, P2_OLD, 0, 'P2 old anchor final');
  assertCount(next, P3_OLD, 0, 'P3 old anchor final');
  assertCount(next, P4_OLD, 0, 'P4 old anchor final');
  return { source: next, changed: true, markerCount: 1 };
}

export function transformTypertHost(source) {
  const markerCount = countOccurrences(source, MARKER);
  // P7A/P7B (jsonSchema literals) are never rewritten: only their occurrence count must be preserved.
  const p7aCount = countOccurrences(source, P7A_OLD);
  const p7bCount = countOccurrences(source, P7B_OLD);
  if (markerCount === 1) {
    assertCount(source, P5_NEW, 1, 'P5 new anchor (already patched)');
    assertCount(source, P6_NEW, 1, 'P6 new anchor (already patched)');
    assertCount(source, P5_OLD, 0, 'P5 old anchor (already patched)');
    assertCount(source, P6_OLD, 0, 'P6 old anchor (already patched)');
    assertCount(source, P7A_OLD, p7aCount, 'P7a untouched (never patched)');
    assertCount(source, P7B_OLD, p7bCount, 'P7b untouched (never patched)');
    return { source, changed: false, markerCount: 1 };
  }
  if (markerCount > 1) {
    throw new Error('typert.host.js marker count ' + markerCount + ' > 1');
  }

  let next = source;
  next = replaceOnce(next, P5_OLD, P5_NEW, 'P5');
  next = replaceOnce(next, P6_OLD, P6_NEW, 'P6');

  assertCount(next, MARKER, 1, 'typert.host.js marker after patch');
  assertCount(next, P5_OLD, 0, 'P5 old anchor final');
  assertCount(next, P6_OLD, 0, 'P6 old anchor final');
  assertCount(next, P7A_OLD, p7aCount, 'P7a untouched final');
  assertCount(next, P7B_OLD, p7bCount, 'P7b untouched final');
  return { source: next, changed: true, markerCount: 1 };
}

export function transformMember(kind, source) {
  if (kind === 'index') return transformIndexJs(source);
  if (kind === 'typert') return transformTypertHost(source);
  throw new Error('unknown member kind: ' + kind);
}

function normalizeVariants(member) {
  const raw = Array.isArray(member.variants)
    ? member.variants
    : [{ version: 'unlabeled', original: member.original, patched: member.patched }];
  if (raw.length === 0) throw new Error('member.variants must not be empty');
  return raw.map((variant) => {
    if (!variant || typeof variant !== 'object') throw new Error('member variant must be object');
    for (const slot of ['original', 'patched']) {
      const info = variant[slot];
      if (!info || typeof info !== 'object') throw new Error('member variant.' + slot + ' missing');
      if (!Number.isInteger(info.size) || info.size <= 0) throw new Error('member variant.' + slot + '.size invalid');
      if (typeof info.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(info.sha256)) {
        throw new Error('member variant.' + slot + '.sha256 invalid');
      }
    }
    const version = typeof variant.version === 'string' && variant.version.length > 0 ? variant.version : 'unlabeled';
    return {
      version,
      original: { size: variant.original.size, sha256: variant.original.sha256 },
      patched: { size: variant.patched.size, sha256: variant.patched.sha256 },
    };
  });
}

export function createPatcher(members) {
  if (!Array.isArray(members) || members.length !== 2) {
    throw new Error('patcher requires exactly 2 members');
  }
  const normalized = members.map((member) => {
    if (!member || typeof member !== 'object') throw new Error('member must be object');
    if (typeof member.kind !== 'string' || (member.kind !== 'index' && member.kind !== 'typert')) {
      throw new Error('member.kind must be index or typert');
    }
    if (typeof member.path !== 'string' || member.path.length === 0) {
      throw new Error('member.path must be non-empty string');
    }
    return {
      kind: member.kind,
      path: member.path,
      variants: normalizeVariants(member),
    };
  });
  const kinds = new Set(normalized.map((m) => m.kind));
  if (kinds.size !== 2 || !kinds.has('index') || !kinds.has('typert')) {
    throw new Error('patcher must contain index and typert members');
  }
  // Both members must list the same version labels in the same order so that a
  // matched variant index identifies one DSH version across both members.
  const first = normalized[0];
  for (const member of normalized) {
    const sameShape = member.variants.length === first.variants.length
      && member.variants.every((variant, i) => variant.version === first.variants[i].version);
    if (!sameShape) throw new Error('members must list the same versions in the same order');
  }
  return Object.freeze({ members: Object.freeze(normalized.map((m) => Object.freeze({ kind: m.kind, path: m.path, variants: Object.freeze(m.variants.map((v) => Object.freeze(v))) }))) });
}

export const DEFAULT_PATCHER = createPatcher(PRODUCTION_MEMBERS);

function readAsarHeader(fd) {
  const prefix = Buffer.alloc(16);
  const prefixRead = fs.readSync(fd, prefix, 0, 16, 0);
  if (prefixRead !== 16) throw new Error('asar prefix truncated');
  const pickleSize = prefix.readUInt32LE(4);
  const jsonSize = prefix.readUInt32LE(12);
  const dataBase = 8 + pickleSize;
  const fileSize = fs.fstatSync(fd).size;
  if (dataBase < 16 + jsonSize) throw new Error('invalid asar header size');
  if (fileSize < dataBase) throw new Error('asar file truncated');
  const jsonBuffer = Buffer.alloc(jsonSize);
  const jsonRead = fs.readSync(fd, jsonBuffer, 0, jsonSize, 16);
  if (jsonRead !== jsonSize) throw new Error('asar header JSON truncated');
  const header = JSON.parse(jsonBuffer.toString('utf8'));
  return { prefix, pickleSize, jsonSize, jsonBuffer, dataBase, fileSize, header };
}

function collectEntries(node, prefix, out) {
  if (!node || typeof node !== 'object') return;
  if (node.files && typeof node.files === 'object') {
    for (const name of Object.keys(node.files)) {
      const childPath = prefix ? prefix + '/' + name : name;
      collectEntries(node.files[name], childPath, out);
    }
    return;
  }
  if (typeof node.size === 'number') out.push({ path: prefix, node });
}

function findMember(header, targetPath) {
  const entries = [];
  collectEntries(header, '', entries);
  const matches = entries.filter((entry) => entry.path === targetPath);
  if (matches.length !== 1) {
    throw new Error('member path must match exactly once: ' + targetPath + ' (matches=' + matches.length + ')');
  }
  return matches[0].node;
}

function readMemberBytes(fd, meta, entry) {
  const offset = Number(entry.offset);
  const size = Number(entry.size);
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(size) || size < 0) {
    throw new Error('invalid member offset or size');
  }
  const start = meta.dataBase + offset;
  if (start + size > meta.fileSize) {
    throw new Error('member range out of bounds');
  }
  const buffer = Buffer.alloc(size);
  const bytesRead = fs.readSync(fd, buffer, 0, size, start);
  if (bytesRead !== size) throw new Error('member short read: ' + bytesRead + '/' + size);
  return buffer;
}

function assertIntegrity(entry, actualHash, label) {
  const integrity = entry && entry.integrity;
  if (!integrity || typeof integrity !== 'object') {
    throw new Error(label + ': integrity missing');
  }
  if (integrity.algorithm !== 'SHA256') {
    throw new Error(label + ': integrity.algorithm mismatch: ' + integrity.algorithm);
  }
  if (!Number.isInteger(integrity.blockSize) || integrity.blockSize !== 4194304) {
    throw new Error(label + ': integrity.blockSize mismatch: ' + integrity.blockSize);
  }
  if (integrity.hash !== actualHash) {
    throw new Error(label + ': integrity.hash mismatch: ' + integrity.hash + ' expected ' + actualHash);
  }
  if (!Array.isArray(integrity.blocks) || integrity.blocks.length !== 1 || integrity.blocks[0] !== actualHash) {
    throw new Error(label + ': integrity.blocks mismatch');
  }
}

function inspectMember(fd, meta, memberDef) {
  const entry = findMember(meta.header, memberDef.path);
  const bytes = readMemberBytes(fd, meta, entry);
  const actualHash = sha256(bytes);
  const actualSize = bytes.length;
  const source = bytes.toString('utf8');
  const markerCount = countOccurrences(source, MARKER);
  if (Number(entry.size) !== actualSize) {
    throw new Error(memberDef.path + ': header size mismatch: ' + entry.size + ' != ' + actualSize);
  }
  assertIntegrity(entry, actualHash, memberDef.path);

  const originalIndices = [];
  const patchedIndices = [];
  for (let i = 0; i < memberDef.variants.length; i += 1) {
    const variant = memberDef.variants[i];
    if (actualSize === variant.original.size && actualHash === variant.original.sha256) originalIndices.push(i);
    if (actualSize === variant.patched.size && actualHash === variant.patched.sha256) patchedIndices.push(i);
  }
  if (originalIndices.length > 1 || patchedIndices.length > 1) {
    throw new Error(memberDef.kind + ': ambiguous whitelist variant match');
  }
  const originalVariantIndex = originalIndices.length === 1 ? originalIndices[0] : null;
  const patchedVariantIndex = patchedIndices.length === 1 ? patchedIndices[0] : null;
  const matchedIndex = originalVariantIndex !== null ? originalVariantIndex : patchedVariantIndex;

  return {
    kind: memberDef.kind,
    path: memberDef.path,
    entry,
    bytes,
    source,
    actualHash,
    actualSize,
    markerCount,
    originalVariantIndex,
    patchedVariantIndex,
    version: matchedIndex === null ? null : memberDef.variants[matchedIndex].version,
    offset: Number(entry.offset),
  };
}

function classifyState(memberInfos) {
  const originals = memberInfos.map((m) => m.originalVariantIndex);
  const patcheds = memberInfos.map((m) => m.patchedVariantIndex);
  const sameIndex = (indices) => indices.every((i) => i !== null && i === indices[0]);

  if (sameIndex(originals) && memberInfos.every((m) => m.markerCount === 0)) {
    return { state: 'missing', reason: '', variantIndex: originals[0], version: memberInfos[0].version };
  }
  if (sameIndex(patcheds) && memberInfos.every((m) => m.markerCount === 1)) {
    return { state: 'applied', reason: '', variantIndex: patcheds[0], version: memberInfos[0].version };
  }

  const reasons = [];
  for (const m of memberInfos) {
    if (m.originalVariantIndex === null && m.patchedVariantIndex === null) {
      reasons.push(m.kind + ':hash-or-size-not-in-whitelist(actualSize=' + m.actualSize + ',actualSha256=' + m.actualHash + ')');
    } else if (m.originalVariantIndex !== null && m.markerCount !== 0) {
      reasons.push(m.kind + ':marker-count-unexpected-for-original(' + m.markerCount + ')');
    } else if (m.patchedVariantIndex !== null && m.markerCount !== 1) {
      reasons.push(m.kind + ':marker-count-unexpected-for-patched(' + m.markerCount + ')');
    }
  }
  const mixedState = originals.some((i) => i !== null) && patcheds.some((i) => i !== null);
  if (mixedState) reasons.push('mixed-state:one-member-original-one-member-patched');
  const mixedVersion = originals.every((i) => i !== null) && new Set(originals).size > 1;
  if (mixedVersion) {
    reasons.push('mixed-version:' + memberInfos.map((m) => m.kind + '=' + m.version).join(','));
  }
  if (reasons.length === 0) reasons.push('version-drift:unclassified-state');
  return { state: 'version-drift', reason: reasons.join('; '), variantIndex: null, version: null };
}

function makeResult(state, reason, asarPath, meta, memberInfos, version = null) {
  return {
    state,
    reason,
    version,
    asarPath,
    dataBase: meta.dataBase,
    pickleSize: meta.pickleSize,
    jsonSize: meta.jsonSize,
    fileSize: meta.fileSize,
    members: memberInfos.map((m) => ({
      kind: m.kind,
      path: m.path,
      offset: m.offset,
      size: m.actualSize,
      sha256: m.actualHash,
      markerCount: m.markerCount,
      version: m.version,
      match: m.patchedVariantIndex !== null
        ? (m.markerCount === 1 ? 'patched' : 'patched-marker-mismatch')
        : (m.originalVariantIndex !== null ? 'original' : 'none'),
    })),
  };
}

export function checkState(asarPath, patcher = DEFAULT_PATCHER) {
  let fd = null;
  try {
    fd = fs.openSync(asarPath, 'r');
    const meta = readAsarHeader(fd);
    const memberInfos = patcher.members.map((memberDef) => inspectMember(fd, meta, memberDef));
    const classified = classifyState(memberInfos);
    return makeResult(classified.state, classified.reason, asarPath, meta, memberInfos, classified.version);
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function printResult(result) {
  const lines = [];
  lines.push(result.state + ': ' + result.asarPath + (result.version ? ' version=' + result.version : ''));
  for (const m of result.members) {
    const name = m.kind === 'index' ? 'index.js' : 'typert.host.js';
    lines.push(name + ' offset=' + m.offset + ' size=' + m.size + ' sha256=' + m.sha256 + ' marker=' + m.markerCount + ' match=' + m.match + (m.version ? ' version=' + m.version : ''));
  }
  if (result.reason) lines.push('reason=' + result.reason);
  return lines.join('\n');
}

function tempPathFor(asarPath, label) {
  const dir = path.dirname(asarPath);
  const base = path.basename(asarPath);
  return path.join(dir, base + '.' + label + '-' + process.pid + '-' + Date.now());
}

function timestampToken(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return String(date.getFullYear())
    + pad(date.getMonth() + 1)
    + pad(date.getDate())
    + '-'
    + pad(date.getHours())
    + pad(date.getMinutes())
    + pad(date.getSeconds());
}

function runNodeCheck(source, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-list-window-check-'));
  const file = path.join(dir, label + '.mjs');
  try {
    fs.writeFileSync(file, source, 'utf8');
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout || '').trim();
      throw new Error('node --check failed for ' + label + (detail ? ': ' + detail : ''));
    }
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // cleanup failure must not replace the original error
    }
  }
}

function cloneHeader(header) {
  return JSON.parse(JSON.stringify(header));
}

function setMemberEntry(header, memberPath, newEntry) {
  const parts = memberPath.split('/');
  let node = header;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!node.files || typeof node.files !== 'object' || !node.files[parts[i]]) {
      throw new Error('header path missing while writing: ' + memberPath);
    }
    node = node.files[parts[i]];
  }
  const last = parts[parts.length - 1];
  if (!node.files || typeof node.files !== 'object' || !node.files[last]) {
    throw new Error('header leaf missing while writing: ' + memberPath);
  }
  node.files[last] = newEntry;
}

function collectPatchedMembers(meta, memberInfos, patcher, variantIndex, options = {}) {
  const strict = options.strict !== false;
  const patched = [];
  const nextHeader = cloneHeader(meta.header);
  let appendOffset = meta.fileSize - meta.dataBase;
  for (const memberDef of patcher.members) {
    const info = memberInfos.find((m) => m.kind === memberDef.kind);
    if (!info) throw new Error('member inspection missing: ' + memberDef.kind);
    const variant = memberDef.variants[variantIndex];
    if (!variant) throw new Error(memberDef.kind + ': no whitelist variant at index ' + variantIndex);
    const transformed = transformMember(memberDef.kind, info.source);
    const patchedBuffer = Buffer.from(transformed.source, 'utf8');
    const patchedHash = sha256(patchedBuffer);
    const listed = patchedBuffer.length === variant.patched.size && patchedHash === variant.patched.sha256;
    if (!listed && strict) {
      throw new Error(
        memberDef.kind + ': patched output not in whitelist: size=' + patchedBuffer.length
        + ' sha256=' + patchedHash + ' (whitelist size=' + variant.patched.size
        + ' sha256=' + variant.patched.sha256 + ')'
      );
    }
    runNodeCheck(transformed.source, memberDef.kind + '-patched');
    const originalEntry = findMember(meta.header, memberDef.path);
    const newEntry = {
      ...originalEntry,
      size: patchedBuffer.length,
      offset: String(appendOffset),
      integrity: {
        ...originalEntry.integrity,
        hash: patchedHash,
        blocks: [patchedHash],
      },
    };
    // blockSize/algorithm preserved via spread above; enforce known algorithm stays sha256
    if (!newEntry.integrity || newEntry.integrity.algorithm !== 'SHA256') {
      throw new Error(memberDef.kind + ': integrity.algorithm changed unexpectedly');
    }
    setMemberEntry(nextHeader, memberDef.path, newEntry);
    appendOffset += patchedBuffer.length;
    patched.push({
      kind: memberDef.kind,
      size: patchedBuffer.length,
      sha256: patchedHash,
      whitelist: listed ? 'match' : 'mismatch',
      expectedSize: variant.patched.size,
      expectedSha256: variant.patched.sha256,
      buffer: patchedBuffer,
    });
  }
  const nextJsonBuffer = Buffer.from(JSON.stringify(nextHeader), 'utf8');
  return { patched, nextJsonBuffer };
}

export function planPatch(asarPath, patcher = DEFAULT_PATCHER, options = {}) {
  let fd = null;
  try {
    fd = fs.openSync(asarPath, 'r');
    const meta = readAsarHeader(fd);
    const memberInfos = patcher.members.map((memberDef) => inspectMember(fd, meta, memberDef));
    const classified = classifyState(memberInfos);
    const capacity = meta.dataBase - 16;
    const preState = makeResult(classified.state, classified.reason, asarPath, meta, memberInfos, classified.version);
    const plan = {
      preState,
      state: classified.state,
      version: classified.version,
      variantIndex: classified.variantIndex,
      meta,
      memberInfos,
      patched: null,
      nextJsonBuffer: null,
      jsonSizeAfter: meta.jsonSize,
      capacity,
      headroom: capacity - meta.jsonSize,
    };
    if (classified.variantIndex !== null) {
      const built = collectPatchedMembers(meta, memberInfos, patcher, classified.variantIndex, { strict: options.strict !== false });
      plan.patched = built.patched;
      plan.nextJsonBuffer = built.nextJsonBuffer;
      plan.jsonSizeAfter = built.nextJsonBuffer.length;
      plan.headroom = capacity - plan.jsonSizeAfter;
    }
    return plan;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function printPlan(plan) {
  const lines = [];
  lines.push('plan: ' + plan.preState.asarPath + ' state=' + plan.state + (plan.version ? ' version=' + plan.version : ''));
  if (plan.patched) {
    for (const patched of plan.patched) {
      const name = patched.kind === 'index' ? 'index.js' : 'typert.host.js';
      lines.push('plan ' + name + ' size=' + patched.size + ' sha256=' + patched.sha256 + ' whitelist=' + patched.whitelist);
      if (patched.whitelist !== 'match') {
        lines.push('plan ' + name + ' whitelist-expects size=' + patched.expectedSize + ' sha256=' + patched.expectedSha256);
      }
    }
  }
  lines.push('header json before=' + plan.preState.jsonSize + ' after=' + plan.jsonSizeAfter + ' capacity=' + plan.capacity + ' headroom=' + plan.headroom);
  if (plan.preState.reason) lines.push('reason=' + plan.preState.reason);
  return lines.join('\n');
}

export function buildPatchedAsar(asarPath, patcher = DEFAULT_PATCHER) {
  let tmpPath = null;
  let backupPath = null;
  let backupCreated = false;

  try {
    // planPatch opens/closes the read handle itself (Windows cannot rename over an open handle).
    const plan = planPatch(asarPath, patcher, { strict: true });

    if (plan.state === 'applied') {
      return { ...plan.preState, applied: false, backupPath: null, dryRun: false };
    }
    if (plan.state !== 'missing') {
      const err = new Error('refusing to apply: state=' + plan.state + (plan.preState.reason ? ' reason=' + plan.preState.reason : ''));
      err.code = 'VERSION_DRIFT';
      err.state = plan.preState;
      throw err;
    }

    const meta = plan.meta;
    const nextJsonBuffer = plan.nextJsonBuffer;
    const capacity = plan.capacity;
    if (nextJsonBuffer.length > capacity) {
      throw new Error(
        'header JSON capacity exceeded: ' + nextJsonBuffer.length + ' > ' + capacity
        + ' (dataBase=' + meta.dataBase + ' pickleSize=' + meta.pickleSize + ' jsonSize(old)=' + meta.jsonSize + ')'
      );
    }

    // Build temp asar
    tmpPath = tempPathFor(asarPath, 'tmp');
    backupPath = path.join(path.dirname(asarPath), path.basename(asarPath) + '.bak-' + timestampToken() + '-' + process.pid);

    fs.copyFileSync(asarPath, tmpPath);
    const tfd = fs.openSync(tmpPath, 'r+');
    try {
      const prefix = Buffer.alloc(16);
      meta.prefix.copy(prefix);
      prefix.writeUInt32LE(nextJsonBuffer.length, 12);
      fs.writeSync(tfd, prefix, 0, 16, 0);
      fs.writeSync(tfd, nextJsonBuffer, 0, nextJsonBuffer.length, 16);
      const zeroFillStart = 16 + nextJsonBuffer.length;
      const zeroFillLen = meta.dataBase - zeroFillStart;
      if (zeroFillLen > 0) {
        fs.writeSync(tfd, Buffer.alloc(zeroFillLen, 0), 0, zeroFillLen, zeroFillStart);
      }
      let appendPos = meta.fileSize;
      for (const patched of plan.patched) {
        fs.writeSync(tfd, patched.buffer, 0, patched.buffer.length, appendPos);
        appendPos += patched.buffer.length;
      }
      fs.fsyncSync(tfd);
    } finally {
      fs.closeSync(tfd);
    }

    // Verify temp header parses and state will be applied before touching original
    const tempState = checkState(tmpPath, patcher);
    if (tempState.state !== 'applied') {
      throw new Error('post-write temp verification failed: ' + tempState.state + (tempState.reason ? ' reason=' + tempState.reason : ''));
    }

    fs.copyFileSync(asarPath, backupPath);
    backupCreated = true;
    fs.renameSync(tmpPath, asarPath);
    tmpPath = null;

    const finalState = checkState(asarPath, patcher);
    if (finalState.state !== 'applied') {
      throw new Error('post-apply verification failed: ' + finalState.state + (finalState.reason ? ' reason=' + finalState.reason : '') + (backupCreated ? ' (backup kept at ' + backupPath + ')' : ''));
    }

    return { ...finalState, applied: true, backupPath, dryRun: false };
  } catch (err) {
    // On failure: clean self-created tmp; keep backup if it was already created.
    if (tmpPath !== null) removeSelfCreated(tmpPath);
    if (backupCreated && err && typeof err === 'object') {
      err.backupPath = backupPath;
      err.backupKept = true;
    }
    throw err;
  }
}

function parseArgs(argv) {
  const out = { mode: null, asarPath: DEFAULT_ASAR, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      if (out.mode && out.mode !== 'check') throw new Error('conflicting modes');
      out.mode = 'check';
    } else if (arg === '--plan') {
      if (out.mode && out.mode !== 'plan') throw new Error('conflicting modes');
      out.mode = 'plan';
    } else if (arg === '--apply') {
      if (out.mode && out.mode !== 'apply') throw new Error('conflicting modes');
      out.mode = 'apply';
    } else if (arg === '--status') {
      if (out.mode && out.mode !== 'status') throw new Error('conflicting modes');
      out.mode = 'status';
    } else if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--asar') {
      i += 1;
      if (i >= argv.length) throw new Error('--asar requires a path');
      out.asarPath = argv[i];
    } else if (arg.startsWith('--asar=')) {
      out.asarPath = arg.slice('--asar='.length);
      if (!out.asarPath) throw new Error('--asar requires a path');
    } else {
      throw new Error('unknown argument: ' + arg);
    }
  }
  return out;
}

function helpText() {
  return [
    'Usage:',
    '  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --check [--asar <path>]',
    '  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --plan [--asar <path>]',
    '  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --apply [--asar <path>]',
    '  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --status [--asar <path>]',
    '',
    'Options:',
    '  --check       Read-only state check (missing/applied => exit 0, version-drift/error => exit 2)',
    '  --plan        Read-only dry-run: print patched member size/sha256 and header JSON headroom; no write',
    '  --apply       Apply patch when state is missing (idempotent when applied). Refuses version-drift.',
    '  --status      Print current member offset/size/sha256 + marker count + state',
    '  --asar <p>    Target asar path (default: $DSH_APP_ASAR or %ProgramFiles%/DeepSeek Harness/resources/app.asar)',
    '  -h, --help    Show this help',
    '',
    'States:',
    '  missing       Both members match original whitelist (size+sha256) and marker count is 0',
    '  applied       Both members match patched whitelist (size+sha256) and marker count is 1',
    '  version-drift Hash/size/marker not in either whitelist, or mixed state',
    '',
    'Notes:',
    '  - --apply creates a backup <asar>.bak-<YYYYMMDD-HHMMSS>-<pid> before writing.',
    '  - --apply only writes when state is missing. It never writes on applied/version-drift.',
    '  - Restart DSH after a real apply; this tool does not restart the host.',
  ].join('\n');
}

export function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error('错误：' + err.message);
    console.error('');
    console.error(helpText());
    process.exit(2);
  }

  if (args.help) {
    console.log(helpText());
    return;
  }

  if (!args.mode) {
    console.error('错误：mode required (--check | --apply | --status)');
    console.error('');
    console.error(helpText());
    process.exit(2);
  }

  const asarPath = path.resolve(args.asarPath);

  try {
    if (args.mode === 'check' || args.mode === 'status') {
      const result = checkState(asarPath, DEFAULT_PATCHER);
      console.log(printResult(result));
      if (result.state === 'missing' || result.state === 'applied') process.exit(0);
      process.exit(2);
    }

    if (args.mode === 'plan') {
      const plan = planPatch(asarPath, DEFAULT_PATCHER, { strict: false });
      console.log(printPlan(plan));
      if ((plan.state === 'missing' || plan.state === 'applied') && plan.headroom >= 0) process.exit(0);
      process.exit(2);
    }

    if (args.mode === 'apply') {
      const result = buildPatchedAsar(asarPath, DEFAULT_PATCHER);
      if (result.applied) {
        console.log(printResult(result));
        console.log('backup=' + result.backupPath);
        for (const m of result.members) {
          const name = m.kind === 'index' ? 'index.js' : 'typert.host.js';
          console.log('patched ' + name + ' offset=' + m.offset + ' size=' + m.size + ' sha256=' + m.sha256);
        }
      } else {
        console.log(printResult(result));
        console.log('already-applied: no write, no backup');
      }
      process.exit(0);
    }

    throw new Error('unhandled mode: ' + args.mode);
  } catch (err) {
    if (err && typeof err === 'object' && err.state && err.code === 'VERSION_DRIFT') {
      console.log(printResult(err.state));
      console.error('错误：' + err.message);
      process.exit(2);
    }
    const state = (() => {
      try { return checkState(asarPath, DEFAULT_PATCHER); } catch { return null; }
    })();
    if (state) console.log(printResult(state));
    console.error('错误：' + (err && err.message ? err.message : String(err)));
    if (err && err.backupKept && err.backupPath) {
      console.error('backup kept at: ' + err.backupPath);
    }
    process.exit(2);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  main();
}
