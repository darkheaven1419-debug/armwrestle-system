'use strict';

/*
 * V2.4 每桌“下一场”引擎回归。
 *
 * 界面不再有全局候场队列，而是每张桌子显示自己的下一场。
 * 本文件锁定引擎契约：
 * - W.getTableNextMap(level) 返回 Map<tableNo, item|null>；
 * - 每桌下一场来自真实 pendingMatches，已满足晋级条件、选手空闲；
 * - 两桌下一场 matchId 不同、选手不重复，也不与当前桌上比赛冲突；
 * - 某桌空出来后，实际接上的就是它此前显示的下一场；
 * - 刷新/撤回后预约保持；自动缩桌不中断比赛；多级别不互相抢人。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp, makeLevel, startLevel } = require('./harness');

function nameOf(level, id) { return level.players[id]?.name || null; }

function tableSnapshot(level, tableNo) {
  const t = level.tables.find((x) => x.tableNo === tableNo);
  const m = t && t.match;
  return m ? { id: m.id, p1: m.p1, p2: m.p2, bracket: m.bracket } : null;
}

function advance(W, level) {
  W.generateMatchesIfNeeded(level);
  W.fillTables(level);
  W.finalizeIfDone(level);
}

function assertMapInvariants(level, map) {
  const currentPlayers = new Set();
  for (const t of level.tables) {
    if (!t.match) continue;
    currentPlayers.add(t.match.p1);
    currentPlayers.add(t.match.p2);
  }
  const ids = new Set();
  const players = new Set();
  for (const [tableNo, item] of map) {
    assert.ok(level.tables.some((t) => t.tableNo === tableNo), `map 桌号 ${tableNo} 必须存在`);
    if (!item) continue;
    assert.ok(item.matchId, '下一场必须带稳定 matchId');
    assert.equal(ids.has(item.matchId), false, `两桌下一场不能重复：${item.matchId}`);
    ids.add(item.matchId);
    assert.ok(level.pendingMatches.some((m) => m.id === item.matchId),
      '下一场必须来自真实 pendingMatches');
    for (const id of [item.p1, item.p2]) {
      assert.equal(currentPlayers.has(id), false, `下一场不能包含正在其他桌比赛的选手 ${nameOf(level, id)}`);
      assert.equal(players.has(id), false, `两桌下一场不能共用选手 ${nameOf(level, id)}`);
      players.add(id);
    }
  }
}

test('A 19 人两桌：每桌各有一条真实下一场，matchId 与选手均不重复', () => {
  const { W } = createApp({ seed: 1201 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  assert.equal(level.tables.length, 2);
  const map = W.getTableNextMap(level);
  assert.equal(map.size, 2);
  assert.ok(map.get(1) && map.get(2), '两桌都应有下一场');
  assertMapInvariants(level, map);
  assert.notEqual(map.get(1).matchId, map.get(2).matchId);

  // 下一场已经保存为预约，纯查询重跑不会换人
  const saved1 = map.get(1);
  const saved2 = map.get(2);
  const again = W.getTableNextMap(level);
  assert.equal(again.get(1).matchId, saved1.matchId);
  assert.equal(again.get(2).matchId, saved2.matchId);
  assert.equal(level.pendingMatches.find((m) => m.id === saved1.matchId).nextTableNo, 1);
  assert.equal(level.pendingMatches.find((m) => m.id === saved2.matchId).nextTableNo, 2);
});

test('B 只结算桌子 1：桌子 2 当前比赛与下一场完全不变', () => {
  const { W } = createApp({ seed: 1202 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  const map = W.getTableNextMap(level);
  const t1Next = map.get(1);
  const t2Next = map.get(2);

  assert.ok(W.resolveMatch(level, 1, t1.p1, t1.id).length > 0);
  advance(W, level);

  assert.equal(tableSnapshot(level, 1).id, t1Next.matchId, '桌子 1 必须接上自己显示的下一场');
  assert.deepEqual(tableSnapshot(level, 2), t2, '桌子 2 当前比赛不得变化');
  const after = W.getTableNextMap(level);
  assert.equal(after.get(2).matchId, t2Next.matchId, '桌子 2 的下一场不得变化');
  assert.notEqual(after.get(1).matchId, t1Next.matchId, '桌子 1 的下一场应刷新');
  assertMapInvariants(level, after);
});

test('C 只结算桌子 2：桌子 1 当前比赛与下一场完全不变', () => {
  const { W } = createApp({ seed: 1203 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  const map = W.getTableNextMap(level);
  const t1Next = map.get(1);
  const t2Next = map.get(2);

  assert.ok(W.resolveMatch(level, 2, t2.p1, t2.id).length > 0);
  advance(W, level);

  assert.deepEqual(tableSnapshot(level, 1), t1, '桌子 1 当前比赛不得变化');
  assert.equal(tableSnapshot(level, 2).id, t2Next.matchId, '桌子 2 必须接上自己显示的下一场');
  const after = W.getTableNextMap(level);
  assert.equal(after.get(1).matchId, t1Next.matchId, '桌子 1 的下一场不得变化');
  assert.notEqual(after.get(2).matchId, t2Next.matchId, '桌子 2 的下一场应刷新');
  assertMapInvariants(level, after);
});

test('D 只有一场满足条件：只给一张桌子下一场，另一张为等待', () => {
  const { W } = createApp({ seed: 1204 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const onTable = level.tables.filter((t) => t.match).flatMap((t) => [t.match.p1, t.match.p2]);
  const [keep, ...rest] = level.pendingMatches;
  // 其余待赛记录改成“双方都被占用”，只剩 keep 真正可上场
  level.pendingMatches = [keep, ...rest.map((m) => ({ ...m, p1: onTable[0], p2: onTable[1], nextTableNo: null }))];
  for (const m of level.pendingMatches) { if (m.id !== keep.id) m.nextTableNo = null; }

  const map = W.getTableNextMap(level);
  const items = [...map.values()].filter(Boolean);
  assert.equal(items.length, 1);
  assert.equal(items[0].matchId, keep.id);
  assert.ok([...map.values()].some((x) => x == null), '另一张桌子必须显示等待');
});

test('E 自动缩桌：另一桌在赛时保留，空出后缩为 1 桌且桌子 1 下一场正确', () => {
  const { W } = createApp({ seed: 1205 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  const onTable = new Set([t1.p1, t1.p2, t2.p1, t2.p2]);
  let eliminated = 0;
  for (const p of Object.values(level.players)) {
    if (eliminated >= 11) break;
    if (onTable.has(p.id)) continue;
    p.losses = 2;
    p.eliminatedAt = 1;
    eliminated += 1;
  }
  assert.equal(W.alivePlayers(level).length, 8);
  assert.equal(W.computeTableCount(level), 1);

  advance(W, level);
  assert.equal(level.tables.length, 2, '另一桌还在比赛时不得自动缩桌');
  assert.deepEqual(tableSnapshot(level, 2), t2, '桌子 2 不得被撤下或换桌号');
  const map2 = W.getTableNextMap(level);
  assert.equal(map2.size, 2);
  assertMapInvariants(level, map2);

  // 桌子 2 空出后才允许缩桌，桌子 1 及其下一场不受影响
  const t1Now = tableSnapshot(level, 1);
  level.tables[1].match = null;
  advance(W, level);
  assert.equal(level.tables.length, 1);
  assert.deepEqual(tableSnapshot(level, 1), t1Now, '缩桌不得改动仍在进行的桌子 1');
  const map1 = W.getTableNextMap(level);
  assert.equal(map1.size, 1);
  assert.ok(map1.has(1));
  assertMapInvariants(level, map1);
});

test('F 刷新与撤回：每桌下一场保持一致，不产生重复对阵', () => {
  const { W } = createApp({ seed: 1206 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const before = W.getTableNextMap(level);
  W.saveState();
  const reloaded = W.loadState();
  const lv = reloaded.tournaments[0].levels[0];
  const loadedMap = W.getTableNextMap(lv);
  assert.equal(loadedMap.get(1).matchId, before.get(1).matchId, '刷新后桌子 1 下一场保持一致');
  assert.equal(loadedMap.get(2).matchId, before.get(2).matchId, '刷新后桌子 2 下一场保持一致');

  const t1 = tableSnapshot(level, 1);
  W.resolveMatch(level, 1, t1.p1, t1.id);
  advance(W, level);
  assert.ok(W.undoLast(level, 'table:1'));
  advance(W, level);
  const afterUndo = W.getTableNextMap(level);
  assert.equal(tableSnapshot(level, 1).id, t1.id, '本桌撤回应恢复原比赛');
  assert.equal(afterUndo.get(1).matchId, before.get(1).matchId, '撤回后桌子 1 下一场恢复');
  assert.equal(afterUndo.get(2).matchId, before.get(2).matchId, '撤回后桌子 2 下一场不受影响');
  assertMapInvariants(level, afterUndo);
});

test('G 双败完整流程：每桌接自己显示的下一场，胜败组与淘汰次数正确', () => {
  for (const seed of [1211, 1212, 1213]) {
    const { W } = createApp({ seed });
    const { level } = makeLevel(W, 19, { maxTables: 2 });
    startLevel(W, level);

    let guard = 0;
    while (!level.finished && guard < 5000) {
      guard += 1;
      advance(W, level);
      if (level.finished) break;
      const table = level.tables.find((t) => t.match);
      if (!table) {
        if (level.grandFinal && !level.grandFinal.completed) { W.recordGrandFinalWin(level, 1); continue; }
        break;
      }
      const map = W.getTableNextMap(level);
      assertMapInvariants(level, map);
      const expected = map.get(table.tableNo);
      const match = table.match;
      const winnerId = match.p1;
      const loserId = match.p2;
      assert.ok(W.resolveMatch(level, table.tableNo, winnerId, match.id).length > 0);
      const after = W.getTableNextMap(level);
      // 只有此前确实展示了下一场，才要求它原样接上；null 表示等待新结果生成。
      if (expected) {
        const still = level.tables.find((t) => t.tableNo === table.tableNo);
        if (still && still.match) {
          assert.equal(still.match.id, expected.matchId,
            `seed ${seed}: 桌子 ${table.tableNo} 空出后必须接上自己显示的下一场`);
        } else {
          // 该桌可能因存活人数缩桌被移除：比赛本身不能丢失，必须仍在队列或别的桌上。
          const liveIds = new Set([
            ...level.pendingMatches.map((m) => m.id),
            ...level.tables.filter((t) => t.match).map((t) => t.match.id),
          ]);
          assert.ok(liveIds.has(expected.matchId),
            `seed ${seed}: 桌子 ${table.tableNo} 的下一场不得丢失`);
        }
      }

      const loser = level.players[loserId];
      if (match.bracket === 'W') {
        if (loser.losses >= 2) assert.ok(loser.eliminatedAt);
        else assert.equal(loser.bracket, 'L');
      } else if (loser.losses >= 2) {
        assert.ok(loser.eliminatedAt);
      }
      assert.ok(level.players[winnerId].losses < 2, '胜者必须仍存活');
      assertMapInvariants(level, after);
    }
    assert.equal(level.finished, true, `seed ${seed}: 双败赛制应能打完`);
    W.computePlacements(level);
    assert.equal(Object.values(level.players).filter((p) => p.placement === 1).length, 1);
  }
});

test('H 三桌与多级别：每桌下一场互不重复，跨级别不预告同一人', () => {
  const { W } = createApp({ seed: 1214 });
  const { level } = makeLevel(W, 40, { maxTables: 3 });
  startLevel(W, level);
  const map = W.getTableNextMap(level);
  assert.equal(map.size, 3);
  assert.ok(map.get(1) && map.get(2) && map.get(3));
  assertMapInvariants(level, map);

  const tournament = W.createTournament('多级别');
  W.state.tournaments.push(tournament);
  const mk = (name, shared) => {
    const lv = W.createLevel({ name, maxTables: 1 });
    tournament.levels.push(lv);
    const names = Array.from({ length: 8 }, (_, i) => `选手${shared}${i + 1}`);
    W.batchAddPlayers(lv, names.join('\n'));
    W.startLevel(lv, { maxTables: 1 });
    return lv;
  };
  const A = mk('A 级', 'A');
  const B = mk('B 级', 'B');
  // 让两个级别存在同名选手，检查跨级别预留不会把同一人同时预告两次
  const pB = W.createPlayer('选手A1');
  B.players[pB.id] = pB; B.playerOrder.push(pB.id);
  const views = W.planMultiLevel([A, B]);
  const seen = new Set();
  for (const lv of [A, B]) {
    const tn = views.get(lv.id).tableNext;
    assert.ok(tn && tn.size >= 1, '多级别每级应有每桌下一场');
    for (const item of tn.values()) {
      if (!item) continue;
      for (const id of [item.p1, item.p2]) {
        const key = W.identityKey(nameOf(lv, id));
        if (!key) continue;
        assert.equal(seen.has(key), false, `跨级别不得同时预告 ${nameOf(lv, id)}`);
        seen.add(key);
      }
    }
  }
});
