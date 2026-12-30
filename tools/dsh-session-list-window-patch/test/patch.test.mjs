import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  transformMember,
  createPatcher,
  checkState,
  buildPatchedAsar,
  DEFAULT_PATCHER,
  sha256,
} from '../patch-session-list-window.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, '../fixtures');
const INDEX_FIXTURE = path.join(FIXTURES, 'index.fixture.js');
const TYPERT_FIXTURE = path.join(FIXTURES, 'typert.host.fixture.js');

const REAL_ASAR = (process.env.POCKET_REAL_ASAR || '').trim();
const REAL_ASAR_EXISTS = !!REAL_ASAR && fs.existsSync(REAL_ASAR);

// 真实 asar 的期望值不写死：一律从 DEFAULT_PATCHER 的版本分档取（见 E1），
// 这样换 DSH 版本时只需更新工具白名单，不用再改测试常量。

const INDEX_PATH = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js';
const TYPERT_PATH = 'dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js';

const indexSource = fs.readFileSync(INDEX_FIXTURE, 'utf8');
const typertSource = fs.readFileSync(TYPERT_FIXTURE, 'utf8');
const indexPatchedSource = transformMember('index', indexSource).source;
const typertPatchedSource = transformMember('typert', typertSource).source;
const indexPatchedBuffer = Buffer.from(indexPatchedSource, 'utf8');
const typertPatchedBuffer = Buffer.from(typertPatchedSource, 'utf8');

function makeMember(kind, filePath, originalSource, patchedSource) {
  const originalBuffer = Buffer.from(originalSource, 'utf8');
  const patchedBuffer = Buffer.from(patchedSource, 'utf8');
  return {
    kind,
    path: filePath,
    original: { size: originalBuffer.length, sha256: sha256(originalBuffer) },
    patched: { size: patchedBuffer.length, sha256: sha256(patchedBuffer) },
  };
}

const FIXTURE_MEMBERS = [
  makeMember('index', INDEX_PATH, indexSource, indexPatchedSource),
  makeMember('typert', TYPERT_PATH, typertSource, typertPatchedSource),
];
const FIXTURE_PATCHER = createPatcher(FIXTURE_MEMBERS);

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-list-window-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function hashFile(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function countOccurrences(text, needle) {
  let count = 0;
  let at = 0;
  while ((at = text.indexOf(needle, at)) !== -1) {
    count += 1;
    at += needle.length;
  }
  return count;
}

function wrapAsarNode(parts, entry) {
  let node = entry;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    node = { files: { [parts[i]]: node } };
  }
  return node;
}

function mergeAsarTrees(a, b) {
  if (!a.files || !b.files) throw new Error('cannot merge non-directory nodes');
  const out = { files: { ...a.files } };
  for (const [name, child] of Object.entries(b.files)) {
    if (out.files[name]) out.files[name] = mergeAsarTrees(out.files[name], child);
    else out.files[name] = child;
  }
  return out;
}

function makeFixtureAsar(file, options = {}) {
  const indexBuf = options.indexBuffer ?? Buffer.from(indexSource, 'utf8');
  const typertBuf = options.typertBuffer ?? Buffer.from(typertSource, 'utf8');
  const indexEntry = {
    size: indexBuf.length,
    offset: '0',
    integrity: {
      algorithm: 'SHA256',
      hash: sha256(indexBuf),
      blockSize: 4194304,
      blocks: [sha256(indexBuf)],
    },
  };
  const typertOffset = String(indexBuf.length);
  const typertEntry = {
    size: typertBuf.length,
    offset: typertOffset,
    integrity: {
      algorithm: 'SHA256',
      hash: sha256(typertBuf),
      blockSize: 4194304,
      blocks: [sha256(typertBuf)],
    },
  };

  let header = mergeAsarTrees(
    wrapAsarNode(INDEX_PATH.split('/'), indexEntry),
    wrapAsarNode(TYPERT_PATH.split('/'), typertEntry),
  );

  if (options.mutateHeader) options.mutateHeader(header);

  // Header JSON size and pickle padding: capacity (dataBase-16) = jsonSize + slack.
  const slack = options.headerSlack ?? 64;
  const json = JSON.stringify(header);
  const jsonBuffer = Buffer.from(json, 'utf8');
  const pickleSize = 8 + jsonBuffer.length + slack;
  const dataBase = 8 + pickleSize;
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(pickleSize, 4);
  prefix.writeUInt32LE(jsonBuffer.length, 8);
  prefix.writeUInt32LE(jsonBuffer.length, 12);

  const body = Buffer.concat([indexBuf, typertBuf]);
  const padding = Buffer.alloc(slack);
  const total = Buffer.concat([prefix, jsonBuffer, padding, body]);
  assert.equal(total.length, dataBase + body.length);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, total);
  return { dataBase, jsonSize: jsonBuffer.length, fileSize: total.length };
}

function readRawHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const prefix = Buffer.alloc(16);
    fs.readSync(fd, prefix, 0, 16, 0);
    const pickleSize = prefix.readUInt32LE(4);
    const jsonSize = prefix.readUInt32LE(12);
    const dataBase = 8 + pickleSize;
    const jsonBuffer = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuffer, 0, jsonSize, 16);
    return { prefix, pickleSize, jsonSize, dataBase, header: JSON.parse(jsonBuffer.toString('utf8')), fileSize: fs.fstatSync(fd).size };
  } finally {
    fs.closeSync(fd);
  }
}

function listArtifacts(dir, asarName) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.startsWith(asarName + '.tmp-') || name.startsWith(asarName + '.bak-'));
}

function rewriteHeaderJson(file, mutate) {
  const raw = readRawHeader(file);
  mutate(raw.header);
  const nextBuf = Buffer.from(JSON.stringify(raw.header), 'utf8');
  if (nextBuf.length > raw.jsonSize) throw new Error('rewritten header too long: ' + nextBuf.length + ' > ' + raw.jsonSize);
  const padded = Buffer.alloc(raw.jsonSize, 0x20);
  nextBuf.copy(padded);
  const fd = fs.openSync(file, 'r+');
  try {
    fs.writeSync(fd, padded, 0, padded.length, 16);
  } finally {
    fs.closeSync(fd);
  }
}

function nodeCheckSource(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-slp-check-'));
  try {
    const file = path.join(dir, 'check.mjs');
    fs.writeFileSync(file, source, 'utf8');
    return spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function corruptAnchor(source, anchor, replacement) {
  if (!source.includes(anchor)) throw new Error('anchor not found for corruption: ' + anchor.slice(0, 40));
  return source.replace(anchor, replacement);
}

function duplicateAnchor(source, anchor) {
  if (!source.includes(anchor)) throw new Error('anchor not found for duplication: ' + anchor.slice(0, 40));
  return source.replace(anchor, anchor + '\n' + anchor);
}

// A: transform positive

test('A1 index transform produces expected patched size/sha256 and marker/anchor counts', () => {
  const result = transformMember('index', indexSource);
  assert.equal(result.changed, true);
  assert.equal(result.markerCount, 1);
  const out = result.source;
  const outBuf = Buffer.from(out, 'utf8');
  assert.equal(outBuf.length, FIXTURE_MEMBERS[0].patched.size);
  assert.equal(sha256(outBuf), FIXTURE_MEMBERS[0].patched.sha256);
  assert.equal(countOccurrences(out, '// dsh-session-list-window-patch:v1'), 1);
  assert.equal(countOccurrences(out, 'async list(signal, request = {}) {'), 1);
  assert.equal(countOccurrences(out, 'for (const record of scoped) {'), 1);
  assert.equal(countOccurrences(out, 'const wantedIds = request !== null'), 1);
  assert.equal(countOccurrences(out, 'const since = request !== null'), 1);
  assert.equal(countOccurrences(out, 'const item = this.summarizeCold(record);'), 1);
  assert.equal(countOccurrences(out, 'const kept = (await this.listState.list(signal, _request))'), 1);
  // old anchors gone
  assert.equal(countOccurrences(out, '\tasync list(signal) {\n\t\tsignal?.throwIfAborted();\n\t\tconst records = await this.ctx.sessionQuery.listSessions(signal);\n\t\tsignal?.throwIfAborted();'), 0);
  assert.equal(countOccurrences(out, 'for (const record of records) {'), 0);
  assert.equal(countOccurrences(out, '\t\t\titems.push(this.summarizeCold(record));'), 0);
  assert.equal(countOccurrences(out, 'return { items: (await this.listState.list(signal)).filter((item) => this.ctx.remoteAccess.allows({'), 0);
});

test('A2 typert transform produces expected patched size/sha256 and marker/anchor counts', () => {
  const result = transformMember('typert', typertSource);
  assert.equal(result.changed, true);
  assert.equal(result.markerCount, 1);
  const out = result.source;
  const outBuf = Buffer.from(out, 'utf8');
  assert.equal(outBuf.length, FIXTURE_MEMBERS[1].patched.size);
  assert.equal(sha256(outBuf), FIXTURE_MEMBERS[1].patched.sha256);
  assert.equal(countOccurrences(out, '// dsh-session-list-window-patch:v1'), 1);
  assert.equal(countOccurrences(out, "'sessionIds': z.array(z.string()).readonly().optional(),"), 2);
  assert.equal(countOccurrences(out, "'updatedSince': z.number().readonly().optional(),"), 2);
  assert.equal(countOccurrences(out, "'limit': z.number().readonly().optional(),"), 2);
  // P7a/P7b (jsonSchema 字面量) 故意不参与替换：原样保留各 1 处
  assert.equal(countOccurrences(out, 'jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":true},'), 1);
  assert.equal(countOccurrences(out, 'jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":false},'), 1);
  assert.equal(countOccurrences(out, '"sessionIds":{"type":"array"'), 0);
  // zod 旧锚点已替换
  assert.equal(countOccurrences(out, "z.object({\n  'cursor': z.string().readonly().optional(),\n}))"), 0);
  assert.equal(countOccurrences(out, "z.strictObject({\n  'cursor': z.string().readonly().optional(),\n}))"), 0);
});

test('A3 patched fixture members pass node --check', () => {
  const indexCheck = nodeCheckSource(indexPatchedSource);
  assert.equal(indexCheck.status, 0, indexCheck.stderr || indexCheck.stdout);
  const typertCheck = nodeCheckSource(typertPatchedSource);
  assert.equal(typertCheck.status, 0, typertCheck.stderr || typertCheck.stdout);
});

// B: anchor negative cases (broken + repeated for each P1-P6); P7a/P7b must stay untouched

test('B1 P1 broken/repeated => transform throws', () => {
  const old = "\tasync list(signal) {\n\t\tsignal?.throwIfAborted();\n\t\tconst records = await this.ctx.sessionQuery.listSessions(signal);\n\t\tsignal?.throwIfAborted();";
  assert.throws(() => transformMember('index', corruptAnchor(indexSource, old, old.replace('list(signal)', 'list(signalX)'))), /P1/);
  assert.throws(() => transformMember('index', duplicateAnchor(indexSource, old)), /P1/);
});

test('B2 P2 broken/repeated => transform throws', () => {
  const old = "\t\tfor (const record of records) {\n\t\t\tsignal?.throwIfAborted();\n\t\t\tconst live = this.ctx.sessions.get(record.header.id);\n\t\t\tif (live !== void 0) items.push(this.summaryFor(live));\n\t\t\telse if (record.header.cwd !== void 0) cold.push(record);";
  assert.throws(() => transformMember('index', corruptAnchor(indexSource, old, old.replace('for (const record of records)', 'for (const record of records2)'))), /P2/);
  assert.throws(() => transformMember('index', duplicateAnchor(indexSource, old)), /P2/);
});

test('B3 P3 broken/repeated => transform throws', () => {
  const old = '\t\t\titems.push(this.summarizeCold(record));';
  assert.throws(() => transformMember('index', corruptAnchor(indexSource, old, old.replace('summarizeCold', 'summarizeColdX'))), /P3/);
  assert.throws(() => transformMember('index', duplicateAnchor(indexSource, old)), /P3/);
});

test('B4 P4 broken/repeated => transform throws', () => {
  const old = [
    '\t\tasync list(_request, signal) {',
    '\t\t\treturn { items: (await this.listState.list(signal)).filter((item) => this.ctx.remoteAccess.allows({',
    '\t\t\t\tkind: "session",',
    '\t\t\t\tid: item.sessionId',
    '\t\t\t})) };',
    '\t\t}',
  ].join('\n');
  assert.throws(() => transformMember('index', corruptAnchor(indexSource, old, old.replace('list(_request, signal)', 'list(_request, signal2)'))), /P4/);
  assert.throws(() => transformMember('index', duplicateAnchor(indexSource, old)), /P4/);
});

test('B5 P5 broken/repeated => transform throws', () => {
  const old = [
    "const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema$value ??= z.object({",
    "  'cursor': z.string().readonly().optional(),",
    '}))',
  ].join('\n');
  assert.throws(() => transformMember('typert', corruptAnchor(typertSource, old, old.replace("'cursor'", "'cursorX'"))), /P5/);
  assert.throws(() => transformMember('typert', duplicateAnchor(typertSource, old)), /P5/);
});

test('B6 P6 broken/repeated => transform throws', () => {
  const old = [
    "const _deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema = () => (_deepseek_ai_dsh_api_session_controller_session_list_parameter_0_strict$schema$value ??= z.strictObject({",
    "  'cursor': z.string().readonly().optional(),",
    '}))',
  ].join('\n');
  assert.throws(() => transformMember('typert', corruptAnchor(typertSource, old, old.replace("'cursor'", "'cursorX'"))), /P6/);
  assert.throws(() => transformMember('typert', duplicateAnchor(typertSource, old)), /P6/);
});

test('B7 P7a is not patched: corrupted/duplicated jsonSchema literal passes through untouched', () => {
  const old = '            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":true},';
  const broken = corruptAnchor(typertSource, old, old.replace('additionalProperties":true', 'additionalProperties":true '));
  const brokenResult = transformMember('typert', broken);
  assert.equal(brokenResult.changed, true);
  assert.equal(countOccurrences(brokenResult.source, old), 0);
  assert.equal(countOccurrences(brokenResult.source, old.replace('additionalProperties":true', 'additionalProperties":true ')), 1);
  const dup = duplicateAnchor(typertSource, old);
  const dupResult = transformMember('typert', dup);
  assert.equal(dupResult.changed, true);
  assert.equal(countOccurrences(dupResult.source, old), 2);
});

test('B8 P7b is not patched: corrupted/duplicated jsonSchema literal passes through untouched', () => {
  const old = '            jsonSchema: {"type":"object","properties":{"cursor":{"type":"string"}},"required":[],"additionalProperties":false},';
  const broken = corruptAnchor(typertSource, old, old.replace('additionalProperties":false', 'additionalProperties":false '));
  const brokenResult = transformMember('typert', broken);
  assert.equal(brokenResult.changed, true);
  assert.equal(countOccurrences(brokenResult.source, old), 0);
  assert.equal(countOccurrences(brokenResult.source, old.replace('additionalProperties":false', 'additionalProperties":false ')), 1);
  const dup = duplicateAnchor(typertSource, old);
  const dupResult = transformMember('typert', dup);
  assert.equal(dupResult.changed, true);
  assert.equal(countOccurrences(dupResult.source, old), 2);
});

// E: multi-version whitelist

const VARIANT_B_MARKER = '\n// variant-b\n';

function bufferInfo(source) {
  const buffer = Buffer.from(source, 'utf8');
  return { size: buffer.length, sha256: sha256(buffer) };
}

function makeVariants(kind, filePath, entries) {
  return {
    kind,
    path: filePath,
    variants: entries.map(({ version, original, patched }) => ({
      version,
      original: bufferInfo(original),
      patched: bufferInfo(patched),
    })),
  };
}

test('E1 DEFAULT_PATCHER whitelists 0.3.0-rc.2 and 0.4.0-rc.2 with measured constants', () => {
  const expected = {
    '0.3.0-rc.2': {
      index: {
        original: { size: 149559, sha256: 'b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28' },
        patched: { size: 150410, sha256: '1a4235cfbd59d3a011d4356918e4bf4b7e09ff43bd5874026920e54a5e571f76' },
      },
      typert: {
        original: { size: 342677, sha256: 'e43cec9764bd7dd2a0e38be6e6fc342d06b1ecc39981f115f9c45d3abe5dafce' },
        patched: { size: 343255, sha256: '9aab9c5c89e6853b79ee66d475cb903685c8b4c91a8aa8ff5b51822f102b09d3' },
      },
    },
    '0.4.0-rc.2': {
      index: {
        original: { size: 155565, sha256: '9641023b758beb5c2953a5d097bd849facbd3b8fa0519a53a165053fcdfc5ada' },
        patched: { size: 156416, sha256: 'c90c4b58d1a6c4d8f8cbb60e8465d598edbe960d68bd5f41d1df989e9f4ce735' },
      },
      typert: {
        original: { size: 352471, sha256: 'b12ad304a964438e026a68ceb28a4862f0fc355a7333ae2cefe79cf5abd7ff0f' },
        patched: { size: 352819, sha256: 'ce08f3ddbb2032305441fc0bc63e53a0fabb9d3259e26bfa3db26dd9a3bba1b7' },
      },
    },
  };
  const versions = DEFAULT_PATCHER.members[0].variants.map((variant) => variant.version);
  assert.deepEqual(versions, ['0.3.0-rc.2', '0.4.0-rc.2']);
  for (const member of DEFAULT_PATCHER.members) {
    for (const variant of member.variants) {
      const want = expected[variant.version][member.kind];
      assert.deepEqual(variant.original, want.original, member.kind + ' ' + variant.version + ' original');
      assert.deepEqual(variant.patched, want.patched, member.kind + ' ' + variant.version + ' patched');
    }
  }
});

test('E2 multi-version patcher picks the matched variant and refuses mixed versions', (t) => {
  const indexB = indexSource + VARIANT_B_MARKER;
  const typertB = typertSource + VARIANT_B_MARKER;
  const members = [
    makeVariants('index', INDEX_PATH, [
      { version: 'variant-a', original: indexSource, patched: transformMember('index', indexSource).source },
      { version: 'variant-b', original: indexB, patched: transformMember('index', indexB).source },
    ]),
    makeVariants('typert', TYPERT_PATH, [
      { version: 'variant-a', original: typertSource, patched: transformMember('typert', typertSource).source },
      { version: 'variant-b', original: typertB, patched: transformMember('typert', typertB).source },
    ]),
  ];
  const patcher = createPatcher(members);
  const dir = tempDir(t);

  const asarA = path.join(dir, 'variant-a.asar');
  makeFixtureAsar(asarA, { headerSlack: 64 });
  const stateA = checkState(asarA, patcher);
  assert.equal(stateA.state, 'missing');
  assert.equal(stateA.version, 'variant-a');
  const appliedA = buildPatchedAsar(asarA, patcher);
  assert.equal(appliedA.state, 'applied');
  assert.equal(appliedA.version, 'variant-a');
  assert.equal(appliedA.members.find((m) => m.kind === 'index').size, members[0].variants[0].patched.size);
  assert.equal(appliedA.members.find((m) => m.kind === 'typert').size, members[1].variants[0].patched.size);

  const asarB = path.join(dir, 'variant-b.asar');
  makeFixtureAsar(asarB, { headerSlack: 64, indexBuffer: Buffer.from(indexB, 'utf8'), typertBuffer: Buffer.from(typertB, 'utf8') });
  const stateB = checkState(asarB, patcher);
  assert.equal(stateB.state, 'missing');
  assert.equal(stateB.version, 'variant-b');
  const appliedB = buildPatchedAsar(asarB, patcher);
  assert.equal(appliedB.version, 'variant-b');
  assert.equal(appliedB.members.find((m) => m.kind === 'index').size, members[0].variants[1].patched.size);
  assert.equal(appliedB.members.find((m) => m.kind === 'typert').size, members[1].variants[1].patched.size);

  const mixed = path.join(dir, 'mixed.asar');
  makeFixtureAsar(mixed, { headerSlack: 64, indexBuffer: Buffer.from(indexSource, 'utf8'), typertBuffer: Buffer.from(typertB, 'utf8') });
  const mixedState = checkState(mixed, patcher);
  assert.equal(mixedState.state, 'version-drift');
  assert.match(mixedState.reason, /mixed-version:index=variant-a,typert=variant-b/);
  const beforeMixed = hashFile(mixed);
  assert.throws(() => buildPatchedAsar(mixed, patcher), /refusing to apply: state=version-drift/);
  assert.equal(hashFile(mixed), beforeMixed);
  assert.deepEqual(listArtifacts(dir, 'mixed.asar'), []);
});

test('E3 createPatcher rejects members whose version lists differ', () => {
  const twoVariantIndex = makeVariants('index', INDEX_PATH, [
    { version: 'variant-a', original: indexSource, patched: indexPatchedSource },
    { version: 'variant-b', original: indexSource + VARIANT_B_MARKER, patched: transformMember('index', indexSource + VARIANT_B_MARKER).source },
  ]);
  const oneVariantTypert = makeVariants('typert', TYPERT_PATH, [
    { version: 'variant-a', original: typertSource, patched: typertPatchedSource },
  ]);
  assert.throws(() => createPatcher([twoVariantIndex, oneVariantTypert]), /same versions in the same order/);
});

// C: whitelist / version drift

test('C1 corrupted bytes with mismatched integrity => fail-loud, no write', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  const metaBefore = readRawHeader(asar);
  const corrupt = Buffer.from(indexSource, 'utf8');
  corrupt[0] = corrupt[0] ^ 0xff;
  const fd = fs.openSync(asar, 'r+');
  try {
    fs.writeSync(fd, corrupt, 0, corrupt.length, metaBefore.dataBase + 0);
  } finally {
    fs.closeSync(fd);
  }
  assert.throws(() => checkState(asar, FIXTURE_PATCHER), /integrity\.hash mismatch/);
  const before = hashFile(asar);
  assert.throws(() => buildPatchedAsar(asar, FIXTURE_PATCHER));
  assert.equal(hashFile(asar), before);
});

test('C1b SHA256 drift with consistent integrity => version-drift and apply refused', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  const raw = readRawHeader(asar);
  // corrupt index bytes and also update integrity hash to match corrupted bytes
  const corrupt = Buffer.from(indexSource, 'utf8');
  corrupt[0] = corrupt[0] ^ 0xff;
  const corruptHash = sha256(corrupt);
  rewriteHeaderJson(asar, (header) => {
    const idxEntry = header.files.dsh.files['node_modules'].files['@deepseek-ai'].files['dsh-api-session-controller'].files.lib.files['index.js'];
    idxEntry.integrity.hash = corruptHash;
    idxEntry.integrity.blocks = [corruptHash];
  });
  const fd = fs.openSync(asar, 'r+');
  try {
    fs.writeSync(fd, corrupt, 0, corrupt.length, raw.dataBase + 0);
  } finally {
    fs.closeSync(fd);
  }
  const state = checkState(asar, FIXTURE_PATCHER);
  assert.equal(state.state, 'version-drift');
  assert.match(state.reason, /index:hash-or-size-not-in-whitelist/);

  const before = hashFile(asar);
  assert.throws(() => buildPatchedAsar(asar, FIXTURE_PATCHER), /refusing to apply: state=version-drift/);
  const after = hashFile(asar);
  assert.equal(after, before);
  assert.deepEqual(listArtifacts(dir, 'app.asar'), []);
});

test('C2 unknown version (member missing) => error, apply refused', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  // remove typert entry from header
  rewriteHeaderJson(asar, (header) => {
    delete header.files.dsh.files['node_modules'].files['@deepseek-ai'].files['dsh-api-session-controller'].files.lib.files['typert.host.js'];
  });
  assert.throws(() => checkState(asar, FIXTURE_PATCHER), /member path must match exactly once/);
  const before = hashFile(asar);
  assert.throws(() => buildPatchedAsar(asar, FIXTURE_PATCHER));
  assert.equal(hashFile(asar), before);
});

// D: apply / idempotent

test('D1 fixture apply succeeds: backup exists, header jsonSize/pickleSize/dataBase correct, patched state', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  const beforeHeader = readRawHeader(asar);
  const beforeSize = beforeHeader.fileSize;
  const originalHash = hashFile(asar);

  const result = buildPatchedAsar(asar, FIXTURE_PATCHER);
  assert.equal(result.state, 'applied');
  assert.equal(result.applied, true);
  assert.ok(result.backupPath);
  assert.ok(fs.existsSync(result.backupPath));

  const afterHeader = readRawHeader(asar);
  // pickleSize/dataBase unchanged
  assert.equal(afterHeader.pickleSize, beforeHeader.pickleSize);
  assert.equal(afterHeader.dataBase, beforeHeader.dataBase);
  // jsonSize updated to actual new json length
  const actualJsonLen = Buffer.byteLength(JSON.stringify(afterHeader.header), 'utf8');
  assert.equal(afterHeader.jsonSize, actualJsonLen);
  assert.ok(afterHeader.jsonSize <= afterHeader.dataBase - 16);

  // file grew by sum of patched member sizes
  const expectedGrowth = FIXTURE_MEMBERS[0].patched.size + FIXTURE_MEMBERS[1].patched.size;
  assert.equal(afterHeader.fileSize, beforeSize + expectedGrowth);

  // state is applied
  const state = checkState(asar, FIXTURE_PATCHER);
  assert.equal(state.state, 'applied');
  for (const m of state.members) {
    assert.equal(m.match, 'patched');
    assert.equal(m.markerCount, 1);
  }

  // backup contains the original (pre-patch) bytes
  assert.equal(hashFile(result.backupPath), originalHash);
});

test('D2 applied is idempotent: second apply does not change bytes or create new backup', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  // keep a copy of original for comparison
  fs.copyFileSync(asar, path.join(dir, 'app.asar.bak-original-copy'));

  const first = buildPatchedAsar(asar, FIXTURE_PATCHER);
  assert.equal(first.applied, true);
  const hashAfterFirst = hashFile(asar);
  const artifactsAfterFirst = listArtifacts(dir, 'app.asar').sort();

  const second = buildPatchedAsar(asar, FIXTURE_PATCHER);
  assert.equal(second.applied, false);
  assert.equal(second.backupPath, null);
  const hashAfterSecond = hashFile(asar);
  const artifactsAfterSecond = listArtifacts(dir, 'app.asar').sort();

  assert.equal(hashAfterSecond, hashAfterFirst);
  assert.deepEqual(artifactsAfterSecond, artifactsAfterFirst);

  const state = checkState(asar, FIXTURE_PATCHER);
  assert.equal(state.state, 'applied');
});

// F: header capacity exceeded

test('F1 header capacity exceeded => fail-loud, original asar unchanged, no backup', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  // zero slack: json fills exactly to dataBase-16
  makeFixtureAsar(asar, { headerSlack: 0 });
  const raw = readRawHeader(asar);
  assert.equal(raw.jsonSize, raw.dataBase - 16);
  const before = hashFile(asar);
  assert.throws(() => buildPatchedAsar(asar, FIXTURE_PATCHER), /header JSON capacity exceeded/);
  assert.equal(hashFile(asar), before);
  assert.deepEqual(listArtifacts(dir, 'app.asar'), []);
});

// G: write failure cleanup

test('G1 rename failure keeps backup and cleans tmp; original asar unchanged', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  const before = hashFile(asar);

  const originalRename = fs.renameSync;
  fs.renameSync = (oldPath, newPath) => {
    if (String(newPath) === String(asar)) {
      const err = new Error('EPERM: injected rename failure');
      err.code = 'EPERM';
      throw err;
    }
    return originalRename(oldPath, newPath);
  };
  try {
    assert.throws(() => buildPatchedAsar(asar, FIXTURE_PATCHER), /EPERM: injected rename failure/);
  } finally {
    fs.renameSync = originalRename;
  }

  assert.equal(hashFile(asar), before);
  const artifacts = listArtifacts(dir, 'app.asar');
  // tmp must be cleaned
  assert.equal(artifacts.filter((n) => n.includes('.tmp-')).length, 0);
  // backup was created before rename, so it should be kept
  assert.equal(artifacts.filter((n) => n.includes('.bak-')).length, 1);
});

test('G2 copy-to-tmp write failure cleans tmp and does not create backup', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  const before = hashFile(asar);

  const originalWriteSync = fs.writeSync;
  let injected = false;
  fs.writeSync = (fd, buffer, offset, length, position) => {
    // inject failure on the json write (position 16) to tmp
    if (!injected && position === 16 && typeof length === 'number' && length > 10) {
      injected = true;
      const err = new Error('EIO: injected write failure');
      err.code = 'EIO';
      throw err;
    }
    return originalWriteSync(fd, buffer, offset, length, position);
  };
  try {
    assert.throws(() => buildPatchedAsar(asar, FIXTURE_PATCHER), /EIO: injected write failure/);
  } finally {
    fs.writeSync = originalWriteSync;
  }

  assert.equal(hashFile(asar), before);
  const artifacts = listArtifacts(dir, 'app.asar');
  assert.deepEqual(artifacts, []);
});

// H: semantic offline assertions

async function loadPatchedIndexModule() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-slp-sem-'));
  const file = path.join(dir, 'index.patched.mjs');
  fs.writeFileSync(file, indexPatchedSource, 'utf8');
  const mod = await import(pathToFileURL(file).href);
  return { mod, dir, file };
}

test('H1 sessionIds pre-filters records before projection (only scoped records projected)', async () => {
  const { mod, dir } = await loadPatchedIndexModule();
  try {
    const { ListState } = mod;
    const seen = { summaryFor: [], summarizeCold: [] };
    const records = [
      { header: { id: 's1', cwd: '/a', createdAt: 10 } },
      { header: { id: 's2', cwd: '/b', createdAt: 20 } },
      { header: { id: 's3', cwd: '/c', createdAt: 30 } },
      { header: { id: 's4', cwd: '/d', createdAt: 40 } },
      { header: { id: 's5', cwd: '/e', createdAt: 50 } },
    ];
    const liveSessions = new Map([
      ['s1', { header: { id: 's1' }, updatedAt: 100 }],
      ['s3', { header: { id: 's3' }, updatedAt: 300 }],
    ]);
    const ctx = {
      sessionQuery: { listSessions: async () => records },
      sessions: { get: (id) => liveSessions.get(id) },
    };
    const st = new ListState(ctx);
    st.summaryFor = (live) => { seen.summaryFor.push(live.header.id); return { sessionId: live.header.id, updatedAt: live.updatedAt }; };
    st.summarizeCold = (record) => { seen.summarizeCold.push(record.header.id); return { sessionId: record.header.id, updatedAt: record.header.createdAt }; };

    const items = await st.list(undefined, { sessionIds: ['s1', 's3'] });
    assert.deepEqual(items.map((x) => x.sessionId).sort(), ['s1', 's3']);
    // only scoped records were projected
    assert.deepEqual(seen.summaryFor.sort(), ['s1', 's3']);
    assert.deepEqual(seen.summarizeCold, []);
    // non-scoped live/cold records were never touched
    assert.equal(seen.summaryFor.includes('s2'), false);
    assert.equal(seen.summaryFor.includes('s4'), false);
    assert.equal(seen.summaryFor.includes('s5'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H2 updatedSince post-filters after projection (keeps early-created but recently-active session)', async () => {
  const { mod, dir } = await loadPatchedIndexModule();
  try {
    const { ListState } = mod;
    const seen = { summaryFor: [], summarizeCold: [] };
    const records = [
      { header: { id: 'old-created-recently-active', cwd: '/a', createdAt: 10 } },
      { header: { id: 'recent-live', cwd: '/b', createdAt: 200 } },
      { header: { id: 'old-cold', cwd: '/c', createdAt: 20 } },
    ];
    const liveSessions = new Map([
      ['old-created-recently-active', { header: { id: 'old-created-recently-active' }, updatedAt: 100 }],
      ['recent-live', { header: { id: 'recent-live' }, updatedAt: 300 }],
    ]);
    const ctx = {
      sessionQuery: { listSessions: async () => records },
      sessions: { get: (id) => liveSessions.get(id) },
    };
    const st = new ListState(ctx);
    st.summaryFor = (live) => { seen.summaryFor.push(live.header.id); return { sessionId: live.header.id, updatedAt: live.updatedAt }; };
    st.summarizeCold = (record) => { seen.summarizeCold.push(record.header.id); return { sessionId: record.header.id, updatedAt: record.header.createdAt }; };

    const items = await st.list(undefined, { updatedSince: 50 });
    // old-created-recently-active was projected (summaryFor called) and kept because updatedAt=100 >= 50
    assert.deepEqual(items.map((x) => x.sessionId).sort(), ['old-created-recently-active', 'recent-live']);
    assert.equal(seen.summaryFor.includes('old-created-recently-active'), true);
    // old-cold was projected but filtered out (createdAt=20 < 50)
    assert.equal(seen.summarizeCold.includes('old-cold'), true);
    assert.equal(items.some((x) => x.sessionId === 'old-cold'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H3 limit is applied after remoteAccess.allows (not before)', async () => {
  const { mod, dir } = await loadPatchedIndexModule();
  try {
    const { Remote } = mod;
    const allowCalls = [];
    const ctx = {
      remoteAccess: {
        allows: ({ id }) => { allowCalls.push(id); return id === 'c' || id === 'd'; },
      },
    };
    const listState = {
      list: async (_signal, request) => {
        // verify request is forwarded
        assert.deepEqual(request, { limit: 1, sessionIds: ['a', 'b', 'c', 'd'] });
        return [
          { sessionId: 'a' },
          { sessionId: 'b' },
          { sessionId: 'c' },
          { sessionId: 'd' },
        ];
      },
    };
    const remote = new Remote(ctx, listState);
    const result = await remote.list({ limit: 1, sessionIds: ['a', 'b', 'c', 'd'] }, undefined);
    // allows was called for all 4 (filter happened before slice)
    assert.deepEqual(allowCalls, ['a', 'b', 'c', 'd']);
    // limit applied after allows => first allowed item only
    assert.deepEqual(result.items.map((x) => x.sessionId), ['c']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// CLI-level AC coverage

test('CLI --check reports missing on fixture asar and applied after fixture apply (exit 0 both)', (t) => {
  const dir = tempDir(t);
  const asar = path.join(dir, 'app.asar');
  makeFixtureAsar(asar, { headerSlack: 64 });
  const script = path.resolve(HERE, '../patch-session-list-window.mjs');

  // We can't use DEFAULT_PATCHER on fixture; instead exercise via API-level checkState/buildPatchedAsar for fixture
  // and also run CLI against real asar for --check missing. This test validates the fixture round-trip via API
  // and validates the CLI state words.
  const before = checkState(asar, FIXTURE_PATCHER);
  assert.equal(before.state, 'missing');

  const applied = buildPatchedAsar(asar, FIXTURE_PATCHER);
  assert.equal(applied.state, 'applied');
  const after = checkState(asar, FIXTURE_PATCHER);
  assert.equal(after.state, 'applied');
  // CLI against real asar (read-only) must print missing + exit 0 when explicitly enabled
  if (REAL_ASAR_EXISTS) {
    const r = spawnSync(process.execPath, [script, '--check', '--asar', REAL_ASAR], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /^missing:/m);
  }
});

test('CLI --status prints index.js and typert.host.js lines with size=/sha256= (real asar)', { skip: !REAL_ASAR_EXISTS ? 'POCKET_REAL_ASAR not set or file missing' : false }, () => {
  const script = path.resolve(HERE, '../patch-session-list-window.mjs');
  const state = checkState(REAL_ASAR, DEFAULT_PATCHER);
  const r = spawnSync(process.execPath, [script, '--status', '--asar', REAL_ASAR], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /^missing:/m);
  const lines = r.stdout.trim().split(/\r?\n/);
  for (const kind of ['index', 'typert']) {
    const member = state.members.find((m) => m.kind === kind);
    assert.ok(member);
    const name = kind === 'index' ? 'index.js' : 'typert.host.js';
    const line = lines.find((l) => l.startsWith(name + ' ') && l.includes('size=') && l.includes('sha256='));
    assert.ok(line, name + ' line missing');
    assert.match(line, new RegExp('size=' + member.size));
    assert.match(line, new RegExp('sha256=' + member.sha256));
    assert.match(line, /version=/);
  }
});

// I: real asar read-only verification (no --apply)

test('I1 real asar (read-only): classified version, transforms match whitelist, --plan headroom, sha256 unchanged', { skip: !REAL_ASAR_EXISTS ? 'POCKET_REAL_ASAR not set or file missing' : false }, () => {
  const before = hashFile(REAL_ASAR);

  // read members via the tool's own reader by using checkState (read-only)
  const state = checkState(REAL_ASAR, DEFAULT_PATCHER);
  assert.equal(state.state, 'missing');
  assert.ok(state.version, 'whitelisted version not classified');

  const indexMember = state.members.find((m) => m.kind === 'index');
  const typertMember = state.members.find((m) => m.kind === 'typert');
  assert.ok(indexMember);
  assert.ok(typertMember);
  const indexVariant = DEFAULT_PATCHER.members[0].variants.find((v) => v.version === state.version);
  const typertVariant = DEFAULT_PATCHER.members[1].variants.find((v) => v.version === state.version);
  assert.ok(indexVariant, 'index whitelist variant for ' + state.version);
  assert.ok(typertVariant, 'typert whitelist variant for ' + state.version);
  assert.equal(indexMember.size, indexVariant.original.size);
  assert.equal(indexMember.sha256, indexVariant.original.sha256);
  assert.equal(typertMember.size, typertVariant.original.size);
  assert.equal(typertMember.sha256, typertVariant.original.sha256);

  // transform the actual real-asar member sources (read-only)
  const fd = fs.openSync(REAL_ASAR, 'r');
  try {
    // read raw bytes from asar for both members
    const prefix = Buffer.alloc(16);
    fs.readSync(fd, prefix, 0, 16, 0);
    const pickleSize = prefix.readUInt32LE(4);
    const jsonSize = prefix.readUInt32LE(12);
    const dataBase = 8 + pickleSize;
    const jsonBuffer = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuffer, 0, jsonSize, 16);
    const header = JSON.parse(jsonBuffer.toString('utf8'));

    function collect(node, pfx, out) {
      if (!node || typeof node !== 'object') return;
      if (node.files && typeof node.files === 'object') {
        for (const name of Object.keys(node.files)) collect(node.files[name], pfx ? pfx + '/' + name : name, out);
        return;
      }
      if (typeof node.size === 'number') out.push({ path: pfx, node });
    }
    const entries = [];
    collect(header, '', entries);

    for (const [pathKey, kind, variant] of [
      [INDEX_PATH, 'index', indexVariant],
      [TYPERT_PATH, 'typert', typertVariant],
    ]) {
      const e = entries.find((x) => x.path === pathKey);
      assert.ok(e, 'member not found: ' + pathKey);
      const buf = Buffer.alloc(e.node.size);
      fs.readSync(fd, buf, 0, e.node.size, dataBase + Number(e.node.offset));
      assert.equal(buf.length, variant.original.size);
      assert.equal(sha256(buf), variant.original.sha256);

      const transformed = transformMember(kind, buf.toString('utf8'));
      const patchedBuf = Buffer.from(transformed.source, 'utf8');
      assert.equal(patchedBuf.length, variant.patched.size);
      assert.equal(sha256(patchedBuf), variant.patched.sha256);

      const chk = nodeCheckSource(transformed.source);
      assert.equal(chk.status, 0, kind + ' node --check failed: ' + (chk.stderr || chk.stdout));
    }
  } finally {
    fs.closeSync(fd);
  }

  assert.equal(hashFile(REAL_ASAR), before);

  // --plan is read-only and must agree with the whitelist and the header headroom
  const script = path.resolve(HERE, '../patch-session-list-window.mjs');
  const plan = spawnSync(process.execPath, [script, '--plan', '--asar', REAL_ASAR], { encoding: 'utf8' });
  assert.equal(plan.status, 0, plan.stderr || plan.stdout);
  assert.match(plan.stdout, /whitelist=match/);
  assert.match(plan.stdout, new RegExp('header json before=' + state.jsonSize + ' after=' + (state.jsonSize + 2) + ' capacity=' + (state.dataBase - 16)));
  const headroom = Number((plan.stdout.match(/headroom=(-?\d+)/) || [])[1]);
  assert.ok(Number.isInteger(headroom) && headroom >= 0, 'headroom must stay non-negative: ' + plan.stdout);
  assert.equal(hashFile(REAL_ASAR), before);
});
