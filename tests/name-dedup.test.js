'use strict';

/*
 * V2.6 同级别姓名查重回归。
 *
 * 契约：
 * - 同一级别内，规范化后同名的选手禁止再次添加/改名；
 * - 不自动追加 (2)/（2）/ -2 等后缀；
 * - 批量录入逐条处理：合法项添加，重复项跳过并给出原因；
 * - 不同级别允许同名；
 * - 导入时发现同级别重复姓名直接拒绝整次导入，不改名、不丢弃、不部分覆盖；
 * - 不修改已有选手、ID、历史、赛程。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp, makeLevel, startLevel, runToEnd } = require('./harness');

function namesOf(level) {
  return Object.values(level.players).map((p) => p.name).sort();
}

function emptyLevel(W, name = '查重级别') {
  const t = W.createTournament('查重赛事');
  W.state.tournaments.push(t);
  const l = W.createLevel({ name, maxTables: 1 });
  t.levels.push(l);
  return { tournament: t, level: l };
}

function hasSuffix(name) {
  return /[（(]\s*\d+\s*[）)]/.test(name) || /-\d+$/.test(name);
}

test('A 已有张三：再次添加必须拒绝，原选手与 ID 不变', () => {
  const { W } = createApp({ seed: 6001 });
  const { level } = emptyLevel(W);
  const first = W.addPlayer(level, '张三');
  assert.equal(first.ok, true);
  const id = first.player.id;
  const count = Object.keys(level.players).length;

  const again = W.addPlayer(level, '张三');
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'duplicate');
  assert.equal(Object.keys(level.players).length, count, '不得新增选手');
  assert.equal(level.players[id].name, '张三', '不得修改原选手');

  const batch = W.batchAddPlayers(level, '张三');
  assert.equal(batch.added, 0);
  assert.deepEqual([...batch.dupes], ['张三']);
  assert.equal(batch.duplicates[0].reason, 'existing');
});

test('B 空白/全角空格/NFC/大小写归一；标点不误判', () => {
  const { W } = createApp({ seed: 6002 });
  const { level } = emptyLevel(W);
  W.addPlayer(level, '张三');

  for (const variant of [' 张三 ', '张三　', '　张三  ', '张三\n']) {
    assert.equal(W.addPlayer(level, variant).ok, false, `应识别为重复：${JSON.stringify(variant)}`);
  }
  // 内部空格是姓名的一部分，不删除；但连续空白/全角空格折叠后相同
  assert.equal(W.addPlayer(level, '张 三').ok, true);
  assert.equal(W.addPlayer(level, '张　三').ok, false);
  W.addPlayer(level, '李 四');
  assert.equal(W.addPlayer(level, '李　四').ok, false);

  W.addPlayer(level, 'Alice');
  assert.equal(W.addPlayer(level, 'alice').ok, false);

  W.addPlayer(level, 'é');
  assert.equal(W.addPlayer(level, 'é').ok, false);

  assert.equal(W.addPlayer(level, '张-三').ok, true);
  assert.equal(W.addPlayer(level, '张三丰').ok, true);
  assert.equal(W.cleanPlayerName(' 张　三  '), '张 三');
});

test('C 同一批次两个赵六：只添加第一个，第二个标记为批次重复', () => {
  const { W } = createApp({ seed: 6003 });
  const { level } = emptyLevel(W);
  const r = W.batchAddPlayers(level, '赵六\n赵六');
  assert.equal(r.added, 1);
  assert.deepEqual([...r.dupes], ['赵六']);
  assert.equal(r.duplicates[0].reason, 'batch');
  assert.equal(namesOf(level).filter((n) => n === '赵六').length, 1);
});

test('D 批量混合：合法添加、重复跳过、无后缀、原因准确', () => {
  const { W } = createApp({ seed: 6004 });
  const { level } = emptyLevel(W);
  W.batchAddPlayers(level, '张三\n李四\n王五');
  const before = Object.keys(level.players).length;

  const r = W.batchAddPlayers(level, '张三\n赵六\n李四\n钱七\n孙八\n赵六');
  assert.equal(r.added, 3);
  assert.equal(Object.keys(level.players).length, before + 3);
  assert.deepEqual([...r.dupes], ['张三', '李四', '赵六']);
  assert.equal(
    Array.from(r.duplicates, (d) => `${d.name}:${d.reason}`).join(','),
    '张三:existing,李四:existing,赵六:batch',
  );
  assert.equal(namesOf(level).some(hasSuffix), false, '不得生成任何重名后缀');
  for (const n of ['赵六', '钱七', '孙八']) assert.ok(namesOf(level).includes(n));
});

test('E 不同级别允许同名：左手/右手/不同重量级互不影响', () => {
  const { W } = createApp({ seed: 6005 });
  const t = W.createTournament('多级别赛事');
  W.state.tournaments.push(t);
  const a = W.createLevel({ name: '左手70kg' });
  const b = W.createLevel({ name: '右手70kg' });
  const c = W.createLevel({ name: '左手80kg' });
  t.levels.push(a, b, c);

  assert.equal(W.addPlayer(a, '张三').ok, true);
  assert.equal(W.addPlayer(b, '张三').ok, true);
  assert.equal(W.addPlayer(c, '张三').ok, true);
  assert.equal(Object.keys(a.players).length, 1);
  assert.equal(Object.keys(b.players).length, 1);
  assert.equal(Object.keys(c.players).length, 1);
});

test('F 连续快速添加：第二次全部拒绝，不产生重复记录', () => {
  const { W } = createApp({ seed: 6006 });
  const { level } = emptyLevel(W);
  const first = W.addPlayers(level, '张三');
  const second = W.addPlayers(level, '张三');
  assert.equal(first.added, 1);
  assert.equal(second.added, 0);
  assert.deepEqual([...second.dupes], ['张三']);
  assert.equal(namesOf(level).filter((n) => n === '张三').length, 1);

  const a = W.addPlayer(level, '李四');
  const b = W.addPlayer(level, '李四');
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  assert.equal(namesOf(level).filter((n) => n === '李四').length, 1);
});

test('改名：不能改成同级别已有姓名，可以保持/改成自己', () => {
  const { W } = createApp({ seed: 6007 });
  const { level } = emptyLevel(W);
  W.addPlayer(level, '张三');
  const lisi = W.addPlayer(level, '李四').player;

  const dup = W.renamePlayer(level, lisi.id, '张三');
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'duplicate');
  assert.equal(level.players[lisi.id].name, '李四', '失败时不得修改姓名');

  assert.equal(W.renamePlayer(level, lisi.id, ' 李四 ').ok, true);
  assert.equal(W.renamePlayer(level, lisi.id, '李四四').ok, true);
  assert.equal(level.players[lisi.id].name, '李四四');
});

test('G 导入校验：同级别重复姓名整次拒绝，报告级别与姓名，不部分覆盖', () => {
  const { W } = createApp({ seed: 6008 });
  const { tournament, level } = emptyLevel(W, '左手70kg');
  W.batchAddPlayers(level, '张三\n李四');
  W.saveState();
  const raw = JSON.parse(JSON.stringify(W.loadState()));
  const lv = raw.tournaments[0].levels[0];
  const dupId = 'dupname_1';
  const src = Object.values(lv.players)[0];
  lv.players[dupId] = { ...src, id: dupId };
  lv.playerOrder.push(dupId);
  const beforeCount = Object.keys(W.state.tournaments[0].levels[0].players).length;

  const result = W.normalizeState(raw);
  assert.ok(result.error, '应拒绝导入');
  assert.match(result.error, /重复姓名/);
  assert.match(result.error, /左手70kg/);
  assert.match(result.error, /张三|李四/);
  assert.equal(result.state, undefined, '校验失败不得返回可覆盖的状态');
  assert.equal(Object.keys(W.state.tournaments[0].levels[0].players).length, beforeCount,
    '失败时不得修改现有数据');
  assert.equal(Object.keys(tournament.levels[0].players).length, 2);
});

test('H 旧版导出往返：选手 ID、历史、桌号与待赛对阵完整保留', () => {
  const { W } = createApp({ seed: 6009 });
  const { level } = makeLevel(W, 8, { maxTables: 1 });
  startLevel(W, level);
  const table = level.tables.find((t) => t.match);
  W.resolveMatch(level, table.tableNo, table.match.p1);
  W.generateMatchesIfNeeded(level);
  W.fillTables(level);

  const before = {
    ids: Object.keys(level.players).sort().join('|'),
    history: level.history.map((h) => h.id).sort().join('|'),
    tables: level.tables.map((t) => (t.match ? t.match.id : '-')).join('|'),
    pending: level.pendingMatches.map((m) => m.id).join('|'),
  };
  W.saveState();
  const round = W.normalizeState(JSON.parse(JSON.stringify(W.loadState())));
  assert.equal(round.error, undefined, round.error);
  const lv = round.state.tournaments[0].levels[0];
  assert.equal(Object.keys(lv.players).sort().join('|'), before.ids);
  assert.equal(lv.history.map((h) => h.id).sort().join('|'), before.history);
  assert.equal(lv.tables.map((t) => (t.match ? t.match.id : '-')).join('|'), before.tables);
  assert.equal(lv.pendingMatches.map((m) => m.id).join('|'), before.pending);
});

test('I 查重不改变抽签与双败流程：19 人完整比赛仍正常', () => {
  const { W } = createApp({ seed: 6010 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);
  runToEnd(W, level);
  assert.equal(level.finished, true);
  W.computePlacements(level);
  assert.equal(Object.values(level.players).filter((p) => p.placement === 1).length, 1);
  assert.equal(namesOf(level).some(hasSuffix), false);
});
