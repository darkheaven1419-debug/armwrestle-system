'use strict';

/*
 * V2.7 赛情图人数上限 20 → 35 的专项回归。
 *
 * 覆盖：
 * - 21～35 人的模板阶段容量与 3～20 人使用同一套收缩规则；
 * - 多人数 × 多随机种子的完整双败模拟；
 * - 位置图始终映射真实比赛（不丢场、不造场、不伪造对阵）；
 * - 奇数人轮空、总决赛 BO3、冠军节点；
 * - 36 人明确提示超出支持范围；
 * - 用最小 DOM 垫片真实加载 ui.js，验证 35 人可渲染、36 人显示提示。
 *
 * 全部使用合成选手与内存 localStorage，不接触真实赛事数据。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  createApp,
  makeLevel,
  startLevel,
  step,
  runToEnd,
} = require('./harness');

const ROOT = path.resolve(__dirname, '..');

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/* ---------------- 数据/布局一致性 ---------------- */

function actualMatches(level) {
  const map = new Map();
  for (const h of level.history || []) {
    map.set(h.id, { status: 'done', p1: h.p1, p2: h.p2, bracket: h.bracket });
  }
  for (const t of level.tables || []) {
    if (t && t.match) {
      const m = t.match;
      map.set(m.id, { status: 'live', p1: m.p1, p2: m.p2, bracket: m.bracket });
    }
  }
  for (const m of level.pendingMatches || []) {
    map.set(m.id, { status: 'waiting', p1: m.p1, p2: m.p2, bracket: m.bracket });
  }
  return map;
}

function assertLayoutMatchesRealMatches(level, layout, label) {
  assert.equal(layout.supported, true, `${label}: 布局应支持`);
  const actual = actualMatches(level);
  const displayed = new Map();
  const nodes = [...layout.wNodes.flat(), ...layout.lNodes.flat()];
  for (const node of nodes) {
    assert.ok(node.x >= 0 && node.y >= 0, `${label}: 节点坐标不能为负`);
    assert.ok(node.x + node.w <= layout.width + 0.5, `${label}: 节点不能超出画布宽度`);
    assert.ok(node.y + node.h <= layout.height + 0.5, `${label}: 节点不能超出画布高度`);
    assert.ok(node.h >= layout.seatH * 2 - 0.5, `${label}: 节点高度应容纳两个座位`);
    if (!node.matchId) {
      assert.equal(node.p1, null, `${label}: 空节点不应有 p1`);
      assert.equal(node.p2, null, `${label}: 空节点不应有 p2`);
      continue;
    }
    assert.equal(displayed.has(node.matchId), false, `${label}: 同一比赛不能重复占位`);
    const real = actual.get(node.matchId);
    assert.ok(real, `${label}: 位置图出现真实数据中不存在的比赛 ${node.matchId}`);
    assert.equal(node.status, real.status, `${label}: 比赛状态必须与真实数据一致`);
    const ids = [node.p1 && node.p1.id, node.p2 && node.p2.id].filter(Boolean).sort();
    assert.deepEqual(ids, [real.p1, real.p2].sort(), `${label}: 座位选手必须等于真实对阵`);
    displayed.set(node.matchId, node);
  }
  assert.equal(displayed.size, actual.size, `${label}: 真实比赛应全部出现在位置图中`);
  for (const id of actual.keys()) {
    assert.ok(displayed.has(id), `${label}: 缺少比赛 ${id}`);
  }
  const done = nodes.filter((n) => n.matchId && n.status === 'done').length;
  assert.equal(done, (level.history || []).length, `${label}: 已完成比赛数应与历史一致`);

  // 同一列（同 x）的节点不能上下重叠。
  for (const stages of [layout.wNodes, layout.lNodes]) {
    for (const stageNodes of stages) {
      const sorted = stageNodes.slice().sort((a, b) => a.y - b.y);
      for (let i = 1; i < sorted.length; i += 1) {
        assert.ok(
          sorted[i].y - sorted[i - 1].y >= sorted[i - 1].h - 0.5,
          `${label}: 同一阶段节点发生重叠`,
        );
      }
    }
  }

  // 左侧名单不能跑出名单区域。
  const rosterBottom = layout.rosterTop + layout.rosterH;
  for (const entry of layout.entries || []) {
    assert.ok(entry.y >= layout.rosterTop - 0.5, `${label}: 选手条目超出名单顶部`);
    assert.ok(entry.y + entry.h <= rosterBottom + 0.5, `${label}: 选手条目超出名单底部`);
  }

  // 连线端点必须是有限坐标。
  for (const edge of layout.edges || []) {
    for (const key of ['x1', 'y1', 'x2', 'y2']) {
      assert.ok(Number.isFinite(edge[key]), `${label}: 连线坐标 ${key} 必须有限`);
    }
    assert.match(edge.d, /^M-?\d/, `${label}: 连线路径格式非法`);
  }
}

/* 历史顺序不变量：胜者组双方向 0 负，败者组双方向 1 负；首负后再不能回到胜者组。 */
function assertHistoryOrdering(level, label) {
  const losses = new Map(Object.keys(level.players).map((id) => [id, 0]));
  const dropped = new Set();
  const seenMatchIds = new Set();
  for (const h of level.history || []) {
    assert.equal(seenMatchIds.has(h.id), false, `${label}: 历史比赛 id 重复`);
    seenMatchIds.add(h.id);
    assert.notEqual(h.p1, h.p2, `${label}: 不能自己打自己`);
    assert.ok(h.winnerId === h.p1 || h.winnerId === h.p2, `${label}: 胜者必须在场上`);
    const lp1 = losses.get(h.p1);
    const lp2 = losses.get(h.p2);
    assert.notEqual(lp1, undefined, `${label}: 历史出现未知选手`);
    assert.notEqual(lp2, undefined, `${label}: 历史出现未知选手`);
    if (h.bracket === 'W') {
      assert.equal(lp1, 0, `${label}: 胜者组比赛双方必须 0 负`);
      assert.equal(lp2, 0, `${label}: 胜者组比赛双方必须 0 负`);
      assert.equal(dropped.has(h.p1), false, `${label}: 已进败者组的选手不能再打胜者组`);
      assert.equal(dropped.has(h.p2), false, `${label}: 已进败者组的选手不能再打胜者组`);
    } else if (h.bracket === 'L') {
      assert.equal(lp1, 1, `${label}: 败者组比赛双方必须各 1 负`);
      assert.equal(lp2, 1, `${label}: 败者组比赛双方必须各 1 负`);
      assert.equal(dropped.has(h.p1), true, `${label}: 败者组选手必须已经输过一场`);
      assert.equal(dropped.has(h.p2), true, `${label}: 败者组选手必须已经输过一场`);
    } else {
      assert.fail(`${label}: 普通历史中不应出现 ${h.bracket} 比赛`);
    }
    const loser = h.winnerId === h.p1 ? h.p2 : h.p1;
    const next = (losses.get(loser) || 0) + 1;
    losses.set(loser, next);
    if (next === 1) dropped.add(loser);
  }
}

function assertFinishedTournament(level, layout, label) {
  assertHistoryOrdering(level, label);
  assert.equal(level.finished, true, `${label}: 应已结束`);
  assert.equal(layout.gf.completed, true, `${label}: 总决赛应已完成`);
  const gf = level.grandFinal;
  assert.ok(gf && gf.winnerId && gf.runnerUpId, `${label}: 应产生冠亚军`);
  assert.notEqual(gf.winnerId, gf.runnerUpId, `${label}: 冠亚军不能是同一人`);
  assert.equal(gf.wins1 >= 2 || gf.wins2 >= 2, true, `${label}: BO3 必须以 2 胜结束`);

  const champion = level.players[gf.winnerId];
  assert.equal(champion.placement, 1, `${label}: 冠军名次应为 1`);
  assert.equal(champion.eliminatedAt, null, `${label}: 冠军不应被淘汰`);

  const ranking = layout.rank.rows;
  assert.equal(ranking.length, layout.n, `${label}: 排名人数应等于参赛人数`);
  assert.equal(ranking.every((r) => r.status === 'decided'), true, `${label}: 名次应全部决出`);
  assert.deepEqual(
    plain(ranking.map((r) => r.place)),
    Array.from({ length: layout.n }, (_, i) => i + 1),
    `${label}: 名次必须 1..N 连续`,
  );
  assert.equal(ranking.filter((r) => r.place === 1).length, 1, `${label}: 只能有一名冠军`);

  // 除冠军外全部两人负；冠军最多一负。
  for (const [id, p] of Object.entries(level.players)) {
    if (id === gf.winnerId) {
      assert.ok(p.losses <= 1, `${label}: 冠军最多 1 负`);
      continue;
    }
    assert.equal(p.losses, 2, `${label}: 非冠军最终必须 2 负`);
    assert.ok(!!p.eliminatedAt, `${label}: 非冠军必须已淘汰`);
  }
}

/* ---------------- 模板结构 ---------------- */

const EXPECTED_21_35 = {
  21: { w: [21, 11, 6, 3, 2], l: [10, 10, 8, 5, 4, 2] },
  24: { w: [24, 12, 6, 3, 2], l: [12, 12, 9, 6, 4, 2] },
  31: { w: [31, 16, 8, 4, 2], l: [15, 16, 12, 8, 5, 3, 2] },
  32: { w: [32, 16, 8, 4, 2], l: [16, 16, 12, 8, 5, 3, 2] },
  33: { w: [33, 17, 9, 5, 3, 2], l: [16, 16, 12, 8, 5, 4, 2] },
  34: { w: [34, 17, 9, 5, 3, 2], l: [17, 17, 13, 9, 6, 4, 2] },
  35: { w: [35, 18, 9, 5, 3, 2], l: [17, 18, 13, 9, 6, 4, 2] },
};

test('21～35 人模板阶段容量符合双败收缩规则', () => {
  const { W } = createApp();
  for (const [n, expected] of Object.entries(EXPECTED_21_35)) {
    const tpl = W.situationTemplate(Number(n));
    assert.equal(tpl.supported, true);
    assert.deepEqual(plain(tpl.wStages.map((s) => s.capacity)), expected.w, `${n} 人胜者组容量`);
    assert.deepEqual(plain(tpl.lStages.map((s) => s.capacity)), expected.l, `${n} 人败者组容量`);
    assert.equal(tpl.templateRounds, null, `${n} 人没有 Excel 模板，不应编造轮次`);
    assert.equal(tpl.stageColumns, Math.max(tpl.wStages.length, tpl.lStages.length));
  }
});

/* ---------------- 完整双败模拟 ---------------- */

const MATRIX_COUNTS = [3, 8, 16, 19, 20, 21, 24, 31, 32, 33, 34, 35];
const MATRIX_SEEDS = [101, 202, 303];

test('人数矩阵：3～35 人完整双败模拟，规则与位置图不变量不变', () => {
  for (const n of MATRIX_COUNTS) {
    for (const seed of MATRIX_SEEDS) {
      const label = `${n} 人 / 种子 ${seed}`;
      const { W } = createApp({ seed });
      const { level } = makeLevel(W, n);
      startLevel(W, level);
      const startLayout = W.buildSituationLayout(level);
      assert.equal(startLayout.entries.length, n, `${label}: 赛前名单应完整`);
      assertLayoutMatchesRealMatches(level, startLayout, `${label} 赛前`);

      runToEnd(W, level);
      const layout = W.buildSituationLayout(level);
      assertFinishedTournament(level, layout, label);
      assertLayoutMatchesRealMatches(level, layout, label);

      // 阶段编号不能超出模板列，否则会被布局静默裁掉。
      let maxW = 0;
      let maxL = 0;
      for (const h of level.history) {
        if (h.bracket === 'W') maxW = Math.max(maxW, h.round);
        if (h.bracket === 'L') maxL = Math.max(maxL, h.stage);
      }
      assert.ok(maxW <= layout.template.wStages.length, `${label}: 胜者组阶段溢出`);
      assert.ok(maxL <= layout.template.lStages.length, `${label}: 败者组阶段溢出`);

      // 所有选手都至少打过一场（轮空只发生在胜者组且不会直接淘汰）。
      const played = new Set();
      for (const h of level.history) { played.add(h.p1); played.add(h.p2); }
      assert.equal(played.size, n, `${label}: 不应有选手从未上场`);
    }
  }
});

test('21/33/35 人奇数首轮：轮空不计负、不生成虚假比赛', () => {
  for (const n of [21, 33, 35]) {
    const { W } = createApp({ seed: 900 + n });
    const { level } = makeLevel(W, n);
    startLevel(W, level);

    const first = [
      ...level.pendingMatches,
      ...level.tables.filter((t) => t.match).map((t) => t.match),
    ].filter((m) => m.bracket === 'W' && m.round === 1);
    assert.equal(first.length, (n - 1) / 2, `${n} 人首轮场数`);
    assert.equal(level.history.length, 0, `${n} 人首轮尚未产生历史`);

    const wByes = level.byes.filter((b) => b.bracket === 'W' && b.round === 1);
    assert.equal(wByes.length, 1, `${n} 人首轮应恰好一个轮空`);
    const byeId = wByes[0].playerId;
    for (const m of first) {
      assert.notEqual(m.p1, byeId, `${n} 人轮空选手不能参加首轮比赛`);
      assert.notEqual(m.p2, byeId, `${n} 人轮空选手不能参加首轮比赛`);
    }
    assert.equal(level.players[byeId].losses, 0, `${n} 人轮空不增加负场`);

    const model = W.buildSituation(level);
    const w2 = model.wStages[1].slots.filter(Boolean);
    const byeCard = w2.find((c) => c.id === byeId);
    assert.ok(byeCard, `${n} 人轮空选手应出现在胜者组下一轮`);
    assert.ok(byeCard.bye, `${n} 人轮空卡片应带轮空标记`);
    assert.equal(byeCard.losses, 0, `${n} 人轮空进入下一轮时仍 0 负`);

    const layout = W.buildSituationLayout(level);
    assertLayoutMatchesRealMatches(level, layout, `${n} 人首轮`);
  }
});

/* ---------------- 35 人全程逐阶段 ---------------- */

test('35 人全程逐步：未开始/进行中/总决赛/冠军各阶段位置图都等于真实状态', () => {
  const { W } = createApp({ seed: 777 });
  const { level } = makeLevel(W, 35);

  const before = W.buildSituationLayout(level);
  assert.equal(before.supported, true);
  assert.equal(before.entries.length, 35);
  assert.equal(before.gf.status, 'empty');
  assert.equal(before.current, null);
  assert.equal(before.entries.filter((e) => e.no != null).length, 0, '未开赛不固定编号');
  assertLayoutMatchesRealMatches(level, before, '35 人未开赛');

  startLevel(W, level);
  const started = W.buildSituationLayout(level);
  assert.ok(started.current, '开赛后应有当前比赛');
  assert.equal(started.entries.every((e) => e.no != null), true, '开赛后全部固定编号');
  assertLayoutMatchesRealMatches(level, started, '35 人刚开赛');

  let sawW = false;
  let sawL = false;
  let sawGf = false;
  let guard = 0;
  while (!level.finished && guard < 1000) {
    const layout = W.buildSituationLayout(level);
    assertLayoutMatchesRealMatches(level, layout, `35 人第 ${guard} 步`);
    assertHistoryOrdering(level, `35 人第 ${guard} 步`);

    const brackets = new Set(level.history.map((h) => h.bracket));
    if (brackets.has('W')) sawW = true;
    if (brackets.has('L')) sawL = true;
    if (level.grandFinal && !level.grandFinal.completed) {
      sawGf = true;
      assert.equal(layout.gf.p1.id, level.grandFinal.p1);
      assert.equal(layout.gf.p2.id, level.grandFinal.p2);
      assert.equal(layout.current && layout.current.source, 'grandFinal');
    }

    const result = step(W, level, 'p1');
    if (!result) break;
    guard += 1;
  }

  assert.equal(level.finished, true, '35 人比赛应能打完');
  assert.equal(sawW, true, '应出现胜者组比赛');
  assert.equal(sawL, true, '应出现败者组比赛');
  assert.equal(sawGf, true, '应出现总决赛');

  const done = W.buildSituationLayout(level);
  assertFinishedTournament(level, done, '35 人完赛');
  assertLayoutMatchesRealMatches(level, done, '35 人完赛');
  assert.equal(done.current, null);
  assert.equal(done.gf.completed, true);
  assert.equal(done.gf.p1.id, level.grandFinal.winnerId);
  assert.equal(done.gf.p2.id, level.grandFinal.runnerUpId);
});

/* ---------------- 布局规模与性能 ---------------- */

test('35 人布局规模有界，生成耗时可接受', (t) => {
  const { W } = createApp({ seed: 424242 });
  const { level } = makeLevel(W, 35);
  startLevel(W, level);
  runToEnd(W, level);

  const layout = W.buildSituationLayout(level);
  const tpl = layout.template;
  const templateMatches = [...tpl.wStages, ...tpl.lStages]
    .reduce((sum, stage) => sum + stage.matches, 0);
  const nodeCount = layout.wNodes.flat().length + layout.lNodes.flat().length;
  assert.equal(nodeCount, templateMatches, '比赛节点数应等于阶段场数，不重复生成');
  assert.ok(nodeCount <= 80, `35 人节点数应远低于渲染上限，实际 ${nodeCount}`);
  assert.ok(layout.edges.length <= level.history.length * 2 + 2, '连线数应与真实流转成正比');

  const iterations = 100;
  const begin = process.hrtime.bigint();
  for (let i = 0; i < iterations; i += 1) W.buildSituationLayout(level);
  const avgMs = Number(process.hrtime.bigint() - begin) / 1e6 / iterations;
  t.diagnostic(`35 人布局平均 ${avgMs.toFixed(2)} ms/次，节点 ${nodeCount}，连线 ${layout.edges.length}`);
  assert.ok(avgMs < 50, `35 人布局生成过慢：${avgMs.toFixed(2)} ms`);
});

/* ---------------- 36 人提示 ---------------- */

test('36 人明确提示最多支持 35 人，不生成位置图', () => {
  const { W } = createApp({ seed: 36 });
  const { level } = makeLevel(W, 36);
  const layout = W.buildSituationLayout(level);

  assert.equal(layout.supported, false);
  assert.equal(layout.n, 36);
  assert.equal(layout.minPlayers, 3);
  assert.equal(layout.maxPlayers, 35);
  assert.equal(layout.message, '当前赛情功能仅支持3～35名选手');
  assert.equal(layout.entries, undefined);
  assert.equal(layout.wNodes, undefined);
  assert.equal(layout.lNodes, undefined);
  assert.equal(layout.rank, undefined);
  assert.equal(layout.gf, undefined);

  const model = W.buildSituation(level);
  assert.equal(model.template.supported, false);
});

/* ---------------- UI 真实渲染（最小 DOM 垫片） ---------------- */

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentNode = null;
    this.attributes = Object.create(null);
    this._classes = new Set();
    this._listeners = Object.create(null);
    this.style = {};
    this.textContent = '';
    this._html = '';
  }

  get className() { return Array.from(this._classes).join(' '); }
  set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }

  get classList() {
    const self = this;
    return {
      add: (...cs) => cs.forEach((c) => self._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => self._classes.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !self._classes.has(c) : !!force;
        if (on) self._classes.add(c); else self._classes.delete(c);
        return on;
      },
      contains: (c) => self._classes.has(c),
    };
  }

  appendChild(n) { n.parentNode = this; this.children.push(n); return n; }
  setAttribute(k, v) { this.attributes[String(k)] = String(v); }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
  }
  addEventListener(t, fn) { (this._listeners[t] || (this._listeners[t] = [])).push(fn); }
  removeEventListener() {}
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i !== -1) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); if (v === '') this.children = []; }
}

function loadUi(app) {
  const nodes = Object.create(null);
  for (const id of ['app', 'topActions', 'toasts', 'modalBackdrop', 'modalTitle', 'modalBody', 'modalFooter', 'modalCloseBtn']) {
    nodes[id] = new FakeNode('div');
  }
  const body = new FakeNode('body');
  app.sandbox.document = {
    body,
    getElementById: (id) => nodes[id] || null,
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    createElementNS: (ns, tag) => new FakeNode(tag),
  };
  const code = fs.readFileSync(path.join(ROOT, 'ui.js'), 'utf8');
  vm.runInContext(code, app.context, { filename: 'ui.js' });
  return nodes.app;
}

function walk(node, out = []) {
  if (!node) return out;
  if (node.nodeType === 1) out.push(node);
  for (const c of node.children || []) walk(c, out);
  return out;
}

function byClass(root, cls) {
  return walk(root).filter((n) => n.nodeType === 1 && n.classList.contains(cls));
}

function textOf(node) {
  let s = String(node.textContent || '');
  for (const c of node.children || []) s += ' ' + textOf(c);
  return s.trim();
}

test('UI 真实渲染：35 人出现完整画布，36 人显示上限提示', () => {
  // 35 人
  const app = createApp({ seed: 3500 });
  const { W } = app;
  const root = loadUi(app);
  const { level, tournament } = makeLevel(W, 35);
  startLevel(W, level);
  const layout = W.buildSituationLayout(level);
  W.state.ui.route = { name: 'situation', tournamentId: tournament.id, levelId: level.id };
  W.render();

  assert.equal(byClass(root, 'sx-unsupported').length, 0, '35 人不应显示不支持提示');
  assert.equal(byClass(root, 'sx-canvas').length, 1, '35 人应生成赛情画布');
  assert.equal(byClass(root, 'sx-entry').length, 35, '名单应有 35 人');
  assert.equal(
    byClass(root, 'sx-match').length,
    layout.wNodes.flat().length + layout.lNodes.flat().length,
    '比赛节点数应与布局一致',
  );
  assert.equal(byClass(root, 'sx-col-head').length, layout.headers.length, '轮次表头应完整');
  assert.equal(byClass(root, 'sx-gf').length, 1, '总决赛节点应存在');
  assert.equal(byClass(root, 'sx-lane').length, 2, '胜者组/败者组泳道应存在');
  const canvas = byClass(root, 'sx-canvas')[0];
  const canvasStyle = String(canvas.getAttribute('style') || '');
  assert.ok(canvasStyle.includes(`width:${layout.width}px`), '画布宽度应等于布局宽度');
  assert.ok(canvasStyle.includes(`height:${layout.height}px`), '画布高度应等于布局高度');

  // 36 人
  const app36 = createApp({ seed: 3600 });
  const W36 = app36.W;
  const root36 = loadUi(app36);
  const mk36 = makeLevel(W36, 36);
  W36.state.ui.route = {
    name: 'situation',
    tournamentId: mk36.tournament.id,
    levelId: mk36.level.id,
  };
  W36.render();

  assert.equal(byClass(root36, 'sx-unsupported').length, 1, '36 人应显示不支持提示');
  assert.equal(byClass(root36, 'sx-canvas').length, 0, '36 人不应生成画布');
  const text = textOf(root36);
  assert.ok(text.includes('仅支持3～35名选手'), '提示应写明 3～35 人支持范围');
  assert.ok(text.includes('当前 36 人'), '提示应显示当前人数');
});
