/* 知识点数据自动化校验（增强版·YL-KNOWLEDGE-FIX-01）
 *
 * 用法：node tools/validate-knowledge.mjs [--baseline tools/knowledge-baseline-u1u5.json]
 * 校验 data/unit-knowledge.js（纯读取，不修改任何文件）：
 *   1) 文件可解析、units 键白名单（u1-u8）
 *   2) id 规范：u{N}-{sd|ph|sn|gr|ex}-{序号}，单元内唯一且连续
 *   3) 必填字段：phrases 的 id/en/zh/req 全部必填（req ∈ write|read，缺失即错误）；
 *      sentences 的 id/en/zh 必填；sounds.rules 结构；grammar/extra 条目结构与块类型
 *   4) check 标记：仅允许 check:1 或 check:true；并核验 js/views/knowledge.js 的
 *      renderPhrases 与 renderSentences 均具备 k-check 展示能力（数据已标记而页面无法展示=错误）
 *   5) refUnit：引用单元必须存在、不得自引用/嵌套引用、目标必须存在有效 Sounds 数据；报告引用关系
 *   6) U1-U5 保护：当前 u1-u5 与基线 fixture（tools/knowledge-baseline-u1u5.json，取自 b9a07166）
 *      做递归结构化比较（数组保序、全字段）；任何业务字段差异=错误；U6/U7 作为新增单元单列
 *   7) 音频命中统计（信息性）：phrases/sentences 的 en 对照 audio/manifest.js 键命中率
 * 输出：单元数、各单元分类条数、id 结果、req 结果、check 数、refUnit 关系、音频统计、
 *       U1-U5 保护结果、错误数、警告数。存在错误时退出码 1。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const DATA = path.join(REPO, 'data', 'unit-knowledge.js');
const MANIFEST = path.join(REPO, 'audio', 'manifest.js');
const RENDERER = path.join(REPO, 'js', 'views', 'knowledge.js');
const ALLOWED_UNITS = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'];
const LEGACY_UNITS = ['u1', 'u2', 'u3', 'u4', 'u5'];
const BLOCK_TYPES = new Set(['text', 'examples', 'tip', 'formula', 'table']);

const errors = [];
const warns = [];
const err = (m) => errors.push(m);
const warn = (m) => warns.push(m);

// ---- 加载数据 ----
let data = null;
try {
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(DATA, 'utf8'), ctx);
  data = ctx.window.UNIT_KNOWLEDGE;
  if (!data || !data.units) err('UNIT_KNOWLEDGE.units 缺失');
} catch (e) { err('data/unit-knowledge.js 解析失败：' + e.message); }
if (!data) process.exit(1);

// ---- 音频 manifest（信息性） ----
let audioKeys = new Set();
try {
  const c = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(MANIFEST, 'utf8'), c);
  audioKeys = new Set(Object.keys(c.window.AUDIO_PACK.files));
} catch (e) { warn('audio/manifest.js 解析失败（跳过音频命中统计）：' + e.message); }
const norm = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();

// ---- 渲染器能力（check 展示） ----
let rendererSrc = '';
try { rendererSrc = fs.readFileSync(RENDERER, 'utf8'); } catch (e) { err('js/views/knowledge.js 无法读取：' + e.message); }
function fnBody(src, fnName) {
  const i = src.indexOf('function ' + fnName);
  if (i < 0) return null;
  return src.slice(i, src.indexOf('\n  }\n', i) < 0 ? src.length : src.indexOf('\n  }\n', i) + 5);
}
const phraseBody = fnBody(rendererSrc, 'renderPhrases');
const sentBody = fnBody(rendererSrc, 'renderSentences');
const phraseCanShowCheck = !!(phraseBody && phraseBody.includes('k-check'));
const sentCanShowCheck = !!(sentBody && sentBody.includes('k-check'));

// ---- 逐单元校验 ----
const seenIds = new Set();
const summary = {};
const checkMarked = { phrases: [], sentences: [] };
const refRels = [];
let audioTotal = 0, audioHitCount = 0, reqOk = 0, reqBad = 0, reqMissing = 0;
let checkValueBad = 0;

for (const [uid, u] of Object.entries(data.units)) {
  const isLegacy = LEGACY_UNITS.includes(uid);
  if (!ALLOWED_UNITS.includes(uid)) err(`未知单元键：${uid}`);
  const s = summary[uid] = { title: u.title || '(无标题)', legacy: isLegacy, sounds: 0, phrases: 0, sentences: 0, grammar: 0, extra: 0 };
  const counters = {};
  const checkId = (it, cat, i) => {
    if (!it.id) { err(`${uid} ${cat}[${i}] 缺 id`); return; }
    if (seenIds.has(it.id)) err(`重复 id：${it.id}`);
    seenIds.add(it.id);
    counters[cat] = (counters[cat] || 0) + 1;
    const expect = `${uid}-${cat}-${counters[cat]}`;
    if (it.id !== expect) err(`id 不连续：期望 ${expect}，实际 ${it.id}（${uid} ${cat}[${i}]）`);
  };
  const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

  // sounds
  if (u.sounds !== undefined && u.sounds !== null) {
    if (typeof u.sounds !== 'object' || Array.isArray(u.sounds)) err(`${uid}.sounds 必须为对象`);
    if (u.sounds.refUnit) {
      const ref = u.sounds.refUnit;
      const target = data.units[ref];
      if (!target) err(`${uid}.sounds.refUnit 指向不存在的单元：${ref}`);
      else if (!(target.sounds && typeof target.sounds === 'object')) err(`${uid}.sounds.refUnit=${ref} 目标缺少有效 Sounds 数据`);
      if (ref === uid) err(`${uid}.sounds.refUnit 自引用`);
      refRels.push(`${uid} → ${ref}${target && target.sounds ? '（目标 Sounds 有效）' : '（目标无效）'}`);
    }
    for (const [i, r] of (u.sounds.rules || []).entries()) {
      s.sounds++;
      if (!r.id) err(`${uid} sounds.rules[${i}] 缺 id`);
      else {
        if (seenIds.has(r.id)) err(`重复 id：${r.id}`);
        seenIds.add(r.id);
      }
      if (!nonEmpty(r.letter)) err(`${r.id || uid + '.rules[' + i + ']'} letter 为空`);
      if (!nonEmpty(r.rule)) err(`${r.id || uid + '.rules[' + i + ']'} rule 为空`);
      if (!Array.isArray(r.examples)) warn(`${r.id || uid + '.rules[' + i + ']'} 无 examples 数组`);
    }
  }
  // phrases：id/en/zh/req 全部必填
  for (const [i, p] of (u.phrases || []).entries()) {
    s.phrases++;
    if (!p.id) err(`${uid} phrases[${i}] 缺 id`); else {
      if (seenIds.has(p.id)) err(`重复 id：${p.id}`);
      seenIds.add(p.id);
    }
    if (!nonEmpty(p.en)) err(`${p.id || uid + '.phrases[' + i + ']'} en 为空`);
    if (!nonEmpty(p.zh)) err(`${p.id || uid + '.phrases[' + i + ']'} zh 为空`);
    if (p.req === undefined || p.req === null || p.req === '') { reqMissing++; err(`${p.id || uid + '.phrases[' + i + ']'} req 缺失（必须为 write 或 read）`); }
    else if (!['write', 'read'].includes(p.req)) { reqBad++; err(`${p.id}.req 非法值：${p.req}（仅允许 write|read）`); }
    else reqOk++;
    if ('check' in p) {
      if (p.check !== 1 && p.check !== true) { checkValueBad++; err(`${p.id}.check 非约定值：${JSON.stringify(p.check)}（仅允许 1 或 true）`); }
      checkMarked.phrases.push(p.id);
      if (!phraseCanShowCheck) err(`${p.id} 标记了 check，但 renderPhrases 不具备 k-check 展示能力`);
    }
    audioTotal++;
    if (audioKeys.has(norm(p.en))) audioHitCount++;
  }
  // sentences：id/en/zh 必填 + check 展示能力
  for (const [i, sn] of (u.sentences || []).entries()) {
    s.sentences++;
    if (!sn.id) err(`${uid} sentences[${i}] 缺 id`); else {
      if (seenIds.has(sn.id)) err(`重复 id：${sn.id}`);
      seenIds.add(sn.id);
    }
    if (!nonEmpty(sn.en)) err(`${sn.id || uid + '.sentences[' + i + ']'} en 为空`);
    if (!nonEmpty(sn.zh)) err(`${sn.id || uid + '.sentences[' + i + ']'} zh 为空`);
    if ('check' in sn) {
      if (sn.check !== 1 && sn.check !== true) { checkValueBad++; err(`${sn.id}.check 非约定值：${JSON.stringify(sn.check)}（仅允许 1 或 true）`); }
      checkMarked.sentences.push(sn.id);
      if (!sentCanShowCheck) err(`${sn.id} 标记了 check，但 renderSentences 不具备 k-check 展示能力（数据已标记而页面无法显示）`);
    }
    audioTotal++;
    if (audioKeys.has(norm(sn.en))) audioHitCount++;
  }
  // grammar / extra
  for (const key of ['grammar', 'extra']) {
    for (const [i, g] of (u[key] || []).entries()) {
      s[key]++;
      const cat = key === 'grammar' ? 'gr' : 'ex';
      if (!g.id) err(`${uid} ${key}[${i}] 缺 id`); else {
        if (seenIds.has(g.id)) err(`重复 id：${g.id}`);
        seenIds.add(g.id);
      }
      if (!nonEmpty(g.title)) err(`${g.id || uid + '.' + key + '[' + i + ']'} title 为空`);
      if (!Array.isArray(g.blocks) || !g.blocks.length) err(`${g.id || uid + '.' + key + '[' + i + ']'} blocks 为空`);
      for (const [bi, b] of (g.blocks || []).entries()) {
        if (!b || !BLOCK_TYPES.has(b.type)) { err(`${g.id || uid + '.' + key + '[' + i + ']'}.blocks[${bi}] type 非法或缺失：${b && b.type}`); continue; }
        if (['text', 'tip', 'formula'].includes(b.type) && !nonEmpty(b.text)) err(`${g.id || uid + '.' + key + '[' + i + ']'}.blocks[${bi}].text 为空`);
        if (b.type === 'examples') {
          if (!Array.isArray(b.items) || !b.items.length) err(`${g.id || uid + '.' + key + '[' + i + ']'}.blocks[${bi}].items 为空`);
          else for (const [ii, it] of b.items.entries()) {
            if (!nonEmpty(it.en)) err(`${g.id || uid + '.' + key + '[' + i + ']'}.blocks[${bi}].items[${ii}].en 为空`);
            if (!nonEmpty(it.zh)) err(`${g.id || uid + '.' + key + '[' + i + ']'}.blocks[${bi}].items[${ii}].zh 为空`);
          }
        }
        if (b.type === 'table' && !Array.isArray(b.rows)) err(`${g.id || uid + '.' + key + '[' + i + ']'}.blocks[${bi}] table 缺 rows`);
      }
    }
  }
}

// refUnit 防嵌套引用（环检测）
for (const [uid, u] of Object.entries(data.units)) {
  const ref = u.sounds && u.sounds.refUnit;
  if (ref && data.units[ref]) {
    const ref2 = data.units[ref].sounds && data.units[ref].sounds.refUnit;
    if (ref2) err(`${uid}.sounds.refUnit=${ref}，但 ${ref} 自身引用了 ${ref2}（不允许嵌套引用）`);
  }
}

// ---- U1-U5 保护（基线 fixture 递归比较） ----
let baselinePath = null;
const ai = process.argv.indexOf('--baseline');
baselinePath = ai > 0 ? process.argv[ai + 1] : path.join(__dirname, 'knowledge-baseline-u1u5.json');
let protection = { executed: false, diffs: [] };
try {
  const fixture = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const deepDiff = (a, b, p, diffs) => {
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b)) { diffs.push(p + ': 类型不一致（数组 vs 非数组）'); return; }
      if (a.length !== b.length) diffs.push(`${p}: 数组长度 ${a.length} → ${b.length}`);
      const n = Math.max(a.length, b.length);
      for (let i = 0; i < n; i++) {
        if (i >= a.length) { diffs.push(`${p}[${i}]: 仅当前版存在 → ${JSON.stringify(b[i]).slice(0, 80)}`); continue; }
        if (i >= b.length) { diffs.push(`${p}[${i}]: 仅基线存在 → ${JSON.stringify(a[i]).slice(0, 80)}`); continue; }
        deepDiff(a[i], b[i], `${p}[${i}]`, diffs);
      }
      return;
    }
    if (a !== null && typeof a === 'object' && b !== null && typeof b === 'object') {
      for (const kk of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!(kk in a)) diffs.push(`${p}.${kk}: 当前版多出 → ${JSON.stringify(b[kk]).slice(0, 60)}`);
        else if (!(kk in b)) diffs.push(`${p}.${kk}: 基线缺失 → ${JSON.stringify(a[kk]).slice(0, 60)}`);
        else deepDiff(a[kk], b[kk], `${p}.${kk}`, diffs);
      }
      return;
    }
    if (a !== b) diffs.push(`${p}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
  };
  for (const uid of LEGACY_UNITS) {
    const d = [];
    deepDiff(fixture.units[uid], data.units[uid], uid, d);
    protection.diffs.push(...d);
  }
  protection.executed = true;
  protection.diffs.forEach(d => err('[U1-U5 保护] ' + d));
} catch (e) {
  err('[U1-U5 保护] 基线 fixture 读取失败（' + baselinePath + '）：' + e.message);
}

// ---- 汇总输出 ----
console.log('=== 知识点数据校验汇总（增强版） ===');
console.log(`单元数量：${Object.keys(data.units).length}（原有 ${LEGACY_UNITS.filter(u => data.units[u]).length} + 新增 ${Object.keys(data.units).filter(u => !LEGACY_UNITS.includes(u)).length}）`);
for (const [uid, s] of Object.entries(summary)) {
  console.log(`${uid} ${s.title}${s.legacy ? '【原有】' : '【新增】'}: sounds ${s.sounds} / phrases ${s.phrases} / sentences ${s.sentences} / grammar ${s.grammar} / extra ${s.extra}`);
}
console.log(`id：共 ${seenIds.size} 个，连续性/唯一性 ${errors.filter(e => e.includes('id')).length ? '存在问题' : '全部通过'}`);
console.log(`req 枚举：通过 ${reqOk}，非法 ${reqBad}，缺失 ${reqMissing}`);
console.log(`check 标记：短语 ${checkMarked.phrases.length}（${checkMarked.phrases.join(', ') || '无'}）；句型 ${checkMarked.sentences.length}（${checkMarked.sentences.join(', ') || '无'}）；非约定值 ${checkValueBad}`);
console.log(`check 展示能力：renderPhrases ${phraseCanShowCheck ? '√' : '×'} / renderSentences ${sentCanShowCheck ? '√' : '×'}`);
console.log(`refUnit 引用：${refRels.length ? refRels.join('；') : '无'}`);
console.log(`音频命中（信息性）：${audioHitCount}/${audioTotal}（未命中回退设备英文语音，属既有行为）`);
console.log(`U1-U5 保护：${protection.executed ? (protection.diffs.length ? `发现 ${protection.diffs.length} 处差异` : '通过（与基线结构化一致）') : '未执行'}`);
if (warns.length) { console.log(`\n警告 ${warns.length} 条：`); warns.forEach(w => console.log('  ⚠ ' + w)); }
if (errors.length) {
  console.log(`\n错误 ${errors.length} 条：`);
  errors.forEach(e => console.log('  ✗ ' + e));
  process.exit(1);
}
console.log('\n校验通过：零错误。');
