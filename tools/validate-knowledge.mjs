/* 知识点数据自动化校验（YL-NEXT-EXEC-01 录入规范配套工具）
 *
 * 用法：node tools/validate-knowledge.mjs
 * 校验 data/unit-knowledge.js（纯读取，不修改任何文件）：
 *   1) 文件可解析、units 键白名单（u1-u8）
 *   2) id 规范：u{N}-{sd|ph|sn|gr|ex}-{序号}，单元内唯一且连续
 *   3) 必填字段：phrases/sentences 的 en+zh 非空；grammar/extra 的 id+title+blocks 非空
 *   4) 枚举：phrases.req ∈ {write, read}；blocks.type ∈ 已知类型集合
 *   5) refUnit 有效性：引用单元必须存在，且不允许二次引用（防环）
 *   6) 音频命中统计（信息性）：phrases/sentences 的 en 对照 audio/manifest.js 键的命中率
 *   7) 汇总表输出（各单元分类条数）
 * 退出码：存在错误（非警告）时为 1，否则 0。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const DATA = path.join(REPO, 'data', 'unit-knowledge.js');
const MANIFEST = path.join(REPO, 'audio', 'manifest.js');

const errors = [];
const warns = [];
const err = (m) => errors.push(m);
const warn = (m) => warns.push(m);

// 1) 解析
let data = null;
try {
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(DATA, 'utf8'), ctx);
  data = ctx.window.UNIT_KNOWLEDGE;
  if (!data || !data.units) err('UNIT_KNOWLEDGE.units 缺失');
} catch (e) {
  err('文件解析失败：' + e.message);
}
if (!data) process.exit(1);

// 键白名单
const allowed = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'];
for (const uid of Object.keys(data.units)) {
  if (!allowed.includes(uid)) err(`未知单元键：${uid}`);
}

// 音频 manifest 键（信息性）
let audioKeys = new Set();
try {
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(MANIFEST, 'utf8'), ctx);
  audioKeys = new Set(Object.keys(ctx.window.AUDIO_PACK.files));
} catch (e) {
  warn('audio/manifest.js 解析失败（跳过音频命中统计）：' + e.message);
}
const hit = (t) => audioKeys.has(String(t || '').replace(/\s+/g, ' ').trim());

const BLOCK_TYPES = new Set(['text', 'examples', 'tip', 'formula', 'table']);
const seenIds = new Set();
const summary = {};
let audioTotal = 0, audioHitCount = 0;

for (const [uid, u] of Object.entries(data.units)) {
  const s = summary[uid] = { title: u.title, sounds: 0, phrases: 0, sentences: 0, grammar: 0, extra: 0 };
  const counters = {};

  const nextId = (cat) => {
    counters[cat] = (counters[cat] || 0) + 1;
    return `${uid}-${cat}-${counters[cat]}`;
  };
  const checkId = (it, cat, i) => {
    if (!it.id) { err(`${uid} ${cat}[${i}] 缺 id`); return; }
    if (seenIds.has(it.id)) err(`重复 id：${it.id}`);
    seenIds.add(it.id);
    const expect = nextId(cat);
    if (it.id !== expect) err(`id 不连续：期望 ${expect}，实际 ${it.id}（${uid} ${cat}[${i}]）`);
  };
  const checkText = (v, where) => { if (typeof v !== 'string' || !v.trim()) err(`${where} 文本为空`); };

  // sounds
  if (u.sounds) {
    if (u.sounds.refUnit) {
      if (!data.units[u.sounds.refUnit]) err(`${uid}.sounds.refUnit 指向不存在的单元：${u.sounds.refUnit}`);
      if (u.sounds.refUnit === uid) err(`${uid}.sounds.refUnit 自引用`);
    }
    for (const [i, r] of (u.sounds.rules || []).entries()) {
      s.sounds++;
      checkId(r, 'sd', i);
      checkText(r.letter, `${r.id} letter`);
      checkText(r.rule, `${r.id} rule`);
      if (!Array.isArray(r.examples) || !r.examples.length) warn(`${r.id} 无例词`);
    }
  }
  // phrases
  for (const [i, p] of (u.phrases || []).entries()) {
    s.phrases++;
    checkId(p, 'ph', i);
    checkText(p.en, `${p.id} en`);
    checkText(p.zh, `${p.id} zh`);
    if (p.req && !['write', 'read'].includes(p.req)) err(`${p.id}.req 非法值：${p.req}`);
    audioTotal++;
    if (hit(p.en)) audioHitCount++; else if (p.req === 'write') warn(`${p.id}「${String(p.en).slice(0, 30)}」会读会默条目暂无语音包音频（点读将使用设备英文语音）`);
  }
  // sentences
  for (const [i, sn] of (u.sentences || []).entries()) {
    s.sentences++;
    checkId(sn, 'sn', i);
    checkText(sn.en, `${sn.id} en`);
    checkText(sn.zh, `${sn.id} zh`);
    audioTotal++;
    if (hit(sn.en)) audioHitCount++;
  }
  // grammar / extra
  for (const key of ['grammar', 'extra']) {
    for (const [i, g] of (u[key] || []).entries()) {
      s[key]++;
      checkId(g, key === 'grammar' ? 'gr' : 'ex', i);
      checkText(g.title, `${g.id} title`);
      if (!Array.isArray(g.blocks) || !g.blocks.length) err(`${g.id} blocks 为空`);
      for (const [bi, b] of (g.blocks || []).entries()) {
        if (!BLOCK_TYPES.has(b.type)) err(`${g.id}.blocks[${bi}].type 非法：${b.type}`);
        if (b.type === 'text' || b.type === 'tip' || b.type === 'formula') checkText(b.text, `${g.id}.blocks[${bi}].text`);
        if (b.type === 'examples') {
          if (!Array.isArray(b.items) || !b.items.length) err(`${g.id}.blocks[${bi}].items 为空`);
          else for (const [ii, it] of b.items.entries()) {
            checkText(it.en, `${g.id}.blocks[${bi}].items[${ii}].en`);
            checkText(it.zh, `${g.id}.blocks[${bi}].items[${ii}].zh`);
          }
        }
        if (b.type === 'table' && !Array.isArray(b.rows)) err(`${g.id}.blocks[${bi}].table rows 缺失`);
      }
    }
  }
}

// refUnit 防二次引用
for (const [uid, u] of Object.entries(data.units)) {
  const ref = u.sounds && u.sounds.refUnit;
  if (ref && data.units[ref] && data.units[ref].sounds && data.units[ref].sounds.refUnit) {
    err(`${uid}.sounds.refUnit=${ref}，但 ${ref} 自身又引用了 ${data.units[ref].sounds.refUnit}（不允许嵌套引用）`);
  }
}

// 汇总
console.log('=== 单元知识点校验汇总 ===');
for (const [uid, s] of Object.entries(summary)) {
  console.log(`${uid} ${s.title}: sounds ${s.sounds} / phrases ${s.phrases} / sentences ${s.sentences} / grammar ${s.grammar} / extra ${s.extra}`);
}
console.log(`音频命中（信息性）：${audioHitCount}/${audioTotal}（未命中回退设备英文语音，属既有行为）`);
if (warns.length) { console.log(`\n警告 ${warns.length} 条：`); warns.forEach(w => console.log('  ⚠ ' + w)); }
if (errors.length) { console.log(`\n错误 ${errors.length} 条：`); errors.forEach(e => console.log('  ✗ ' + e)); process.exit(1); }
console.log('\n校验通过：零错误。');
