'use strict';

/*
 * UI 层双桌回归：用最小 DOM 垫片真实加载 ui.js，驱动真实点击事件。
 *
 * 验证：
 * - 每个获胜按钮都带唯一的 data-match-id + data-table-no；
 * - 点击桌子 1 只推进桌子 1，桌子 2 的 matchId/选手不变；
 * - 同一桌快速连点不会重复提交；
 * - 双桌时候场区渲染「候场 1」「候场 2」两组真实对阵。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createApp, makeLevel, startLevel } = require('./harness');

const ROOT = path.resolve(__dirname, '..');

/* ---------------- 最小 DOM 垫片 ---------------- */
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
  removeEventListener(t, fn) {
    const arr = this._listeners[t] || [];
    const i = arr.indexOf(fn);
    if (i !== -1) arr.splice(i, 1);
  }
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

function makeDocument() {
  const nodes = Object.create(null);
  for (const id of ['app', 'topActions', 'toasts', 'modalBackdrop', 'modalTitle', 'modalBody', 'modalFooter', 'modalCloseBtn']) {
    nodes[id] = new FakeNode('div');
  }
  const body = new FakeNode('body');
  return {
    body,
    getElementById: (id) => nodes[id] || null,
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    createElementNS: (ns, tag) => new FakeNode(tag),
  };
}

function loadUi(app) {
  const document = makeDocument();
  app.sandbox.document = document;
  const code = fs.readFileSync(path.join(ROOT, 'ui.js'), 'utf8');
  vm.runInContext(code, app.context, { filename: 'ui.js' });
  return document;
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

function click(node) {
  const handlers = node._listeners.click || [];
  assert.ok(handlers.length > 0, '按钮必须有 click 处理器');
  handlers[0]();
}

function textOf(node) {
  let s = String(node.textContent || '');
  for (const c of node.children || []) s += ' ' + textOf(c);
  return s.trim();
}

/* ---------------- 测试 ---------------- */
test('UI 双桌：按钮绑定唯一 matchId，点桌子 1 只推进桌子 1，连点不重复', async () => {
  const app = createApp({ seed: 4242 });
  const { W } = app;
  const document = loadUi(app);
  const { level, tournament } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);
  W.state.ui.route = { name: 'level', tournamentId: tournament.id, levelId: level.id };
  W.render();

  const root = document.getElementById('app');
  const winButtons = byClass(root, 'win-btn');
  assert.equal(winButtons.length, 4, '两桌 × 两名选手 = 4 个获胜按钮');

  const t1 = level.tables.find((t) => t.tableNo === 1).match;
  const t2 = level.tables.find((t) => t.tableNo === 2).match;
  const t1Buttons = winButtons.filter((b) => b.getAttribute('data-table-no') === '1');
  const t2Buttons = winButtons.filter((b) => b.getAttribute('data-table-no') === '2');
  assert.equal(t1Buttons.length, 2);
  assert.equal(t2Buttons.length, 2);
  for (const b of t1Buttons) assert.equal(b.getAttribute('data-match-id'), t1.id, '桌子 1 按钮必须绑定桌子 1 的 matchId');
  for (const b of t2Buttons) assert.equal(b.getAttribute('data-match-id'), t2.id, '桌子 2 按钮必须绑定桌子 2 的 matchId');

  // 每张桌子的下一场都在自己的卡片里，且旧的全局候场队列已删除
  const nextCards = byClass(root, 'table-next');
  assert.equal(nextCards.length, 2, '每个桌子卡片内部都应有一条下一场');
  assert.equal(byClass(root, 'next-up-bar').length, 0, '旧的全局候场队列必须删除');
  const nextOf = (cards, no) => cards.find((n) => n.getAttribute('data-table-no') === String(no));
  const t1Next = nextOf(nextCards, 1).getAttribute('data-match-id');
  const t2Next = nextOf(nextCards, 2).getAttribute('data-match-id');
  assert.ok(t1Next && t2Next, '两桌的下一场都必须有真实 matchId');
  assert.notEqual(t1Next, t2Next, '两桌下一场不能相同');
  assert.match(textOf(nextOf(nextCards, 1)), /下一场 · 桌子 #1/);
  assert.match(textOf(nextOf(nextCards, 2)), /下一场 · 桌子 #2/);
  assert.match(textOf(nextOf(nextCards, 1)), /本桌比赛结束后上场/);

  // 点击桌子 1 的获胜按钮
  const t2IdBefore = t2.id;
  const t2Players = [t2.p1, t2.p2];
  click(t1Buttons[0]);

  assert.equal(level.history.length, 1, '完成场次只能 +1');
  const t2After = level.tables.find((t) => t.tableNo === 2).match;
  assert.equal(t2After.id, t2IdBefore, '桌子 2 的比赛不得变化');
  assert.deepEqual([t2After.p1, t2After.p2], t2Players, '桌子 2 的选手不得变化');
  assert.equal(level.tables.find((t) => t.tableNo === 1).match.id, t1Next,
    '桌子 1 必须接上自己卡片里显示的下一场');

  // 桌子 2 的下一场不得因桌子 1 结算而变化
  const nextAfterT1 = byClass(document.getElementById('app'), 'table-next');
  assert.equal(nextOf(nextAfterT1, 2).getAttribute('data-match-id'), t2Next,
    '桌子 2 的下一场不得变化');

  // 同一桌快速连点：第二次必须被同桌锁拦住
  // 等过首次点击的 600ms 同桌锁，模拟“换场后操作员快速双击同一位置”
  await new Promise((resolve) => setTimeout(resolve, 700));
  const newT1Btn = byClass(document.getElementById('app'), 'win-btn')
    .find((b) => b.getAttribute('data-table-no') === '1');
  assert.ok(newT1Btn, '换场后桌子 1 应有新的获胜按钮');
  click(newT1Btn);
  const historyAfterFirst = level.history.length;
  assert.equal(historyAfterFirst, 2, '双击的第一下应正常结算新一场');
  const t2AfterFirst = level.tables.find((t) => t.tableNo === 2).match.id;
  click(newT1Btn); // 双击的第二下（同一个按钮、同一位置）
  assert.equal(level.history.length, historyAfterFirst, '双击不得生成第二条记录');
  assert.equal(level.tables.find((t) => t.tableNo === 2).match.id, t2AfterFirst, '连点不得波及桌子 2');

  // 每桌下一场仍然来自真实队列，且不与任何桌上比赛重复选手
  const onTable = new Set();
  for (const t of level.tables) if (t.match) { onTable.add(t.match.p1); onTable.add(t.match.p2); }
  const cardsAfter = byClass(document.getElementById('app'), 'table-next');
  const seenNextIds = new Set();
  for (const card of cardsAfter) {
    const mid = card.getAttribute('data-match-id');
    if (!mid) continue;
    assert.equal(seenNextIds.has(mid), false, '两桌下一场不得重复');
    seenNextIds.add(mid);
    const m = level.pendingMatches.find((x) => x.id === mid);
    assert.ok(m, '下一场必须是真实 pendingMatches 队列里的比赛');
    assert.equal(onTable.has(m.p1) || onTable.has(m.p2), false, '下一场不得包含已上桌的选手');
  }
});

test('UI 双桌：先后点击两张桌，各自只推进自己的比赛且队列顺序确定', () => {
  const app = createApp({ seed: 4646 });
  const { W } = app;
  const document = loadUi(app);
  const { level, tournament } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);
  W.state.ui.route = { name: 'level', tournamentId: tournament.id, levelId: level.id };
  W.render();

  const root = document.getElementById('app');
  const t1 = level.tables.find((t) => t.tableNo === 1).match;
  const t2 = level.tables.find((t) => t.tableNo === 2).match;
  const nextMap = W.getTableNextMap(level);
  const t1Next = nextMap.get(1).matchId;
  const t2Next = nextMap.get(2).matchId;

  const buttons = byClass(root, 'win-btn');
  const btn1 = buttons.find((b) => b.getAttribute('data-table-no') === '1');
  const btn2 = buttons.find((b) => b.getAttribute('data-table-no') === '2');

  // 第一次点击会重渲染；btn2 是旧 DOM 节点，但它绑定的是桌子 2 自己的 matchId
  click(btn1);
  click(btn2);

  assert.equal(level.history.length, 2, '两桌各结算一场');
  assert.equal(level.tables.find((t) => t.tableNo === 1).match.id, t1Next, '桌子 1 接自己显示的下一场');
  assert.equal(level.tables.find((t) => t.tableNo === 2).match.id, t2Next, '桌子 2 接自己显示的下一场');
  assert.notEqual(level.tables.find((t) => t.tableNo === 1).match.id, t1.id);
  assert.notEqual(level.tables.find((t) => t.tableNo === 2).match.id, t2.id);
});

test('UI 双桌：本桌撤回后立即重录，不会被防连点锁吞掉', () => {
  const app = createApp({ seed: 4747 });
  const { W } = app;
  const document = loadUi(app);
  const { level, tournament } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);
  W.state.ui.route = { name: 'level', tournamentId: tournament.id, levelId: level.id };
  W.render();

  const t1 = level.tables.find((t) => t.tableNo === 1).match;
  let winBtn = byClass(document.getElementById('app'), 'win-btn')
    .find((b) => b.getAttribute('data-table-no') === '1');
  click(winBtn);
  assert.equal(level.history.length, 1);

  const undoBtn = byClass(document.getElementById('app'), 'table-undo')
    .find((b) => b.getAttribute('data-table-no') === '1');
  assert.ok(undoBtn, '应有本桌撤回按钮');
  click(undoBtn);
  assert.equal(level.history.length, 0);

  // 立即（远小于 600ms）重新录入正确的胜者：撤回必须解除同桌锁
  winBtn = byClass(document.getElementById('app'), 'win-btn')
    .find((b) => b.getAttribute('data-table-no') === '1'
      && b.getAttribute('data-player-id') === t1.p1);
  assert.ok(winBtn, '撤回后应恢复原比赛的获胜按钮');
  click(winBtn);
  assert.equal(level.history.length, 1, '撤回后立即重录必须生效');
});

test('UI 多级别：每级别 1 桌、各一条候场；点 A 级别不推进 B 级别', () => {
  const app = createApp({ seed: 4545 });
  const { W } = app;
  const document = loadUi(app);
  const tournament = W.createTournament('多级别验证赛事');
  W.state.tournaments.push(tournament);
  const mk = (name, prefix) => {
    const lv = W.createLevel({ name, maxTables: 1 });
    tournament.levels.push(lv);
    W.batchAddPlayers(lv, Array.from({ length: 8 }, (_, i) => `${prefix}${i + 1}`).join('\n'));
    W.startLevel(lv, { maxTables: 1 });
    W.generateMatchesIfNeeded(lv);
    W.fillTables(lv);
    return lv;
  };
  const A = mk('A 级', '甲');
  const B = mk('B 级', '乙');
  W.state.ui.route = { name: 'multilevel', tournamentId: tournament.id, levelIds: [A.id, B.id] };
  W.render();

  const root = document.getElementById('app');
  assert.equal(byClass(root, 'mini-level-card').length, 2);
  const cards = byClass(root, 'mini-level-card');
  const cardOf = (lv) => cards.find((c) => c.getAttribute('data-level-id') === lv.id);
  for (const lv of [A, B]) {
    const card = cardOf(lv);
    assert.ok(card, '每个级别都应渲染卡片');
    assert.equal(byClass(card, 'win-btn').length, 2, '每级别 1 桌 × 2 名选手');
    assert.equal(byClass(card, 'mini-next-body').length, 1, '每级别应有一条候场');
    assert.equal(byClass(card, 'mini-next-order').length, 0, '单桌不必显示候场序号');
  }

  const bMatch = B.tables[0].match.id;
  click(byClass(cardOf(A), 'win-btn')[0]);
  assert.equal(A.history.length, 1);
  assert.equal(B.history.length, 0, '点 A 级别不得推进 B 级别');
  assert.equal(B.tables[0].match.id, bMatch, 'B 级别当前比赛不得变化');
});

test('UI 单桌：下一场只在自己的桌卡内，且没有旧候场队列', () => {
  const app = createApp({ seed: 4343 });
  const { W } = app;
  const document = loadUi(app);
  const { level, tournament } = makeLevel(W, 8, { maxTables: 1 });
  startLevel(W, level);
  W.state.ui.route = { name: 'level', tournamentId: tournament.id, levelId: level.id };
  W.render();

  const root = document.getElementById('app');
  assert.equal(byClass(root, 'win-btn').length, 2);
  assert.equal(byClass(root, 'next-up-bar').length, 0, '不得保留旧的全局候场队列');
  assert.equal(byClass(root, 'next-up-item').length, 0);
  assert.equal(byClass(root, 'table-card').length, 1);
  const nextCards = byClass(root, 'table-next');
  assert.equal(nextCards.length, 1, '单桌卡片内应有一条下一场');
  assert.match(textOf(nextCards[0]), /下一场 · 桌子 #1/);
  assert.ok(nextCards[0].getAttribute('data-match-id'));
});
