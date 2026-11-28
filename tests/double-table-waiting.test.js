'use strict';

/*
 * 双桌候场 + 获胜推进回归测试（19 名虚构选手，纯内存数据）。
 *
 * 覆盖：
 * A 双桌初始化：两桌各一场，候场列出两场真实可比赛对阵
 * B 只结算桌子 1：桌子 2 完全不变，完成场次 +1
 * C 只结算桌子 2：桌子 1 完全不变
 * D 重复/陈旧提交：一场比赛只能提交一次，不得污染下一场
 * E 双败淘汰：胜者组/败者组归属正确，不重复、不丢失
 * F 刷新与撤回：保存/加载、本桌撤回、全局撤回
 * G 单桌兼容
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp, makeLevel, startLevel } = require('./harness');

function nameOf(level, id) {
  return level.players[id]?.name || null;
}

function liveMatches(level) {
  return [
    ...level.tables.filter((t) => t.match).map((t) => t.match),
    ...level.pendingMatches,
  ];
}

function assertNoDuplicateIds(level) {
  const seen = new Set();
  for (const m of liveMatches(level)) {
    assert.equal(seen.has(m.id), false, `比赛 id 重复：${m.id}`);
    seen.add(m.id);
  }
}

function assertNoDuplicatePlayers(level) {
  const seen = new Set();
  for (const m of liveMatches(level)) {
    for (const id of [m.p1, m.p2]) {
      assert.equal(seen.has(id), false, `选手 ${nameOf(level, id)} 同时出现在两场未完成比赛中`);
      seen.add(id);
    }
  }
}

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

/* ---------------- A：双桌初始化 ---------------- */
test('A 双桌初始化：两桌各一场，候场列出两场真实对阵且不重复', () => {
  const { W } = createApp({ seed: 101 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  assert.equal(level.tables.length, 2);
  assert.ok(level.tables[0].match, '桌子 1 应有比赛');
  assert.ok(level.tables[1].match, '桌子 2 应有比赛');

  const view = W.getMatchupView(level);
  assert.equal(view.current.length, 2);
  assert.ok(Array.isArray(view.nextList), 'getMatchupView 必须给出候场列表 nextList');
  assert.equal(view.nextList.length, 2, '两张桌都在比赛时应列出两组候场');
  assert.equal(view.next.matchId, view.nextList[0].matchId, 'next 必须是候场列表第一组');

  const ids = new Set();
  for (const item of view.nextList) {
    assert.ok(item.matchId, '候场必须带真实 matchId');
    assert.equal(ids.has(item.matchId), false, '候场不能重复同一场');
    ids.add(item.matchId);
    assert.ok(level.pendingMatches.some((m) => m.id === item.matchId),
      '候场必须来自真实的 pendingMatches 队列');
  }

  const onTable = new Set();
  for (const m of level.tables.filter((t) => t.match).map((t) => t.match)) {
    onTable.add(m.p1); onTable.add(m.p2);
  }
  const shown = new Set();
  for (const item of view.nextList) {
    for (const id of [item.p1, item.p2]) {
      assert.equal(onTable.has(id), false, `候场选手 ${nameOf(level, id)} 已在桌上比赛`);
      assert.equal(shown.has(id), false, `候场选手 ${nameOf(level, id)} 重复出现`);
      shown.add(id);
    }
  }
  assert.equal(view.nextList[0].matchId, level.pendingMatches[0].id, '候场顺序应与队列顺序一致');
  assertNoDuplicateIds(level);
  assertNoDuplicatePlayers(level);
});

/* ---------------- B：只结算桌子 1 ---------------- */
test('B 只结算桌子 1：桌子 2 的比赛、选手、状态完全不变', () => {
  const { W } = createApp({ seed: 202 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  const beforeNext = W.getTableNextMap(level);
  const t1Next = beforeNext.get(1);
  const t2Next = beforeNext.get(2);
  assert.ok(t1Next && t2Next, '两桌都应有下一场');
  const historyBefore = level.history.length;

  const events = W.resolveMatch(level, 1, t1.p1, t1.id);
  assert.ok(events.length > 0, '合法提交应返回事件');

  // 结算后、自动排桌前：桌子 2 必须原封不动
  assert.deepEqual(tableSnapshot(level, 2), t2, '桌子 2 在结算瞬间不得变化');

  advance(W, level);

  assert.deepEqual(tableSnapshot(level, 2), t2, '自动排桌后桌子 2 仍不得变化');
  assert.equal(tableSnapshot(level, 1).id, t1Next.matchId, '桌子 1 应接上自己显示的下一场');
  assert.equal(level.history.length, historyBefore + 1, '完成场次只能 +1');

  const afterNext = W.getTableNextMap(level);
  assert.equal(afterNext.get(2).matchId, t2Next.matchId, '桌子 2 的下一场不得变化');
  assert.notEqual(afterNext.get(1).matchId, t1Next.matchId, '桌子 1 的下一场应刷新');
  assert.notEqual(afterNext.get(1).matchId, afterNext.get(2).matchId, '两桌下一场不得重复');
  assertNoDuplicateIds(level);
  assertNoDuplicatePlayers(level);
});

/* ---------------- C：只结算桌子 2 ---------------- */
test('C 只结算桌子 2：桌子 1 完全不变', () => {
  const { W } = createApp({ seed: 303 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  const beforeNext = W.getTableNextMap(level);
  const t1Next = beforeNext.get(1);
  const t2Next = beforeNext.get(2);
  assert.ok(t1Next && t2Next);

  const events = W.resolveMatch(level, 2, t2.p1, t2.id);
  assert.ok(events.length > 0);
  assert.deepEqual(tableSnapshot(level, 1), t1, '桌子 1 在结算瞬间不得变化');

  advance(W, level);

  assert.deepEqual(tableSnapshot(level, 1), t1, '自动排桌后桌子 1 仍不得变化');
  assert.equal(tableSnapshot(level, 2).id, t2Next.matchId, '桌子 2 应接上自己显示的下一场');
  const afterNext = W.getTableNextMap(level);
  assert.equal(afterNext.get(1).matchId, t1Next.matchId, '桌子 1 的下一场不得变化');
  assert.notEqual(afterNext.get(2).matchId, t2Next.matchId, '桌子 2 的下一场应刷新');
  assertNoDuplicateIds(level);
  assertNoDuplicatePlayers(level);
});

/* ---------------- D：重复与陈旧提交 ---------------- */
test('D 快速连续提交：同一场只记一次，陈旧按钮不得推进下一场', () => {
  const { W } = createApp({ seed: 404 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const first = W.resolveMatch(level, 1, t1.p1, t1.id);
  assert.ok(first.length > 0);
  advance(W, level);
  assert.equal(level.history.length, 1);

  // 同一按钮再点一次（matchId 相同）：必须是 no-op
  const again = W.resolveMatch(level, 1, t1.p1, t1.id);
  assert.equal(again.length, 0, '重复提交同一 matchId 必须被拒绝');
  assert.equal(level.history.length, 1, '不能生成第二条晋级记录');

  // 桌子已经换上下一场；旧按钮的 matchId 与桌上比赛不符：必须拒绝且不得改人
  const nowOnTable = level.tables.find((t) => t.tableNo === 1).match;
  const before = tableSnapshot(level, 1);
  const stale = W.resolveMatch(level, 1, t1.p1, t1.id);
  assert.equal(stale.length, 0, '陈旧 matchId 必须被拒绝');
  assert.deepEqual(tableSnapshot(level, 1), before, '拒绝时不得改动桌上比赛');
  assert.equal(level.history.length, 1);

  // 胜者不属于该场：必须拒绝
  const outsider = Object.keys(level.players).find((id) => id !== nowOnTable.p1 && id !== nowOnTable.p2);
  const badWinner = W.resolveMatch(level, 1, outsider, nowOnTable.id);
  assert.equal(badWinner.length, 0, '不属于该场的 winnerId 必须被拒绝');
  assert.equal(level.history.length, 1);

  for (const h of level.history) {
    assert.ok(h.winnerId === h.p1 || h.winnerId === h.p2, '历史记录的胜者必须来自该场双方');
  }
  assertNoDuplicateIds(level);
});

test('D2 按 matchId 定位时，历史桌号与撤销作用域使用实际桌子', () => {
  const { W } = createApp({ seed: 414 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  // 故意传入与 matchId 不匹配的桌号：必须以 matchId 所在桌子为准
  const events = W.resolveMatch(level, 1, t2.p1, t2.id);
  assert.ok(events.length > 0);
  assert.deepEqual(tableSnapshot(level, 1), t1, '桌子 1 不得被结算');
  assert.equal(level.history.length, 1);
  assert.equal(level.history[0].tableNo, 2, '历史必须记录实际桌子');

  // 本桌撤回 2 应能撤销这次结果（快照作用域与实际桌子一致）
  assert.ok(W.undoLast(level, 'table:2'));
  assert.equal(level.history.length, 0);
  assert.deepEqual(tableSnapshot(level, 2), t2);
});

/* ---------------- E：双败淘汰完整跑通 ---------------- */
test('E 双败淘汰：胜败组归属正确，无重复/丢失，结算一桌不影响另一桌', () => {
  for (const seed of [505, 606, 707, 717, 727, 737]) {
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
        if (level.grandFinal && !level.grandFinal.completed) {
          W.recordGrandFinalWin(level, 1);
          continue;
        }
        break;
      }

      const match = table.match;
      // 交替让 p1 / p2 获胜，覆盖胜者组与败者组的不同流向
      const pickP2 = guard % 3 === 0;
      const winnerId = pickP2 ? match.p2 : match.p1;
      const loserId = pickP2 ? match.p1 : match.p2;
      const others = level.tables
        .filter((t) => t !== table && t.match)
        .map((t) => ({ tableNo: t.tableNo, id: t.match.id, p1: t.match.p1, p2: t.match.p2 }));

      const events = W.resolveMatch(level, table.tableNo, winnerId, match.id);
      assert.ok(events.length > 0, `seed ${seed}: 合法结算不应被拒绝`);
      // 结算瞬间其他桌必须原样
      for (const o of others) {
        const now = level.tables.find((t) => t.tableNo === o.tableNo);
        assert.deepEqual(
          now.match ? { tableNo: now.tableNo, id: now.match.id, p1: now.match.p1, p2: now.match.p2 } : null,
          o,
          `seed ${seed}: 结算桌子 ${table.tableNo} 时桌子 ${o.tableNo} 被改动`,
        );
      }

      const loser = level.players[loserId];
      if (match.bracket === 'W') {
        if (loser.losses >= 2) assert.ok(loser.eliminatedAt, '两负必须淘汰');
        else assert.equal(loser.bracket, 'L', '胜者组负者必须进入败者组');
      } else {
        assert.ok(loser.losses >= 1);
        if (loser.losses >= 2) assert.ok(loser.eliminatedAt, '败者组两负必须淘汰');
      }
      assert.equal(level.players[winnerId].losses < 2, true, '胜者必须仍存活');

      assertNoDuplicateIds(level);
      assertNoDuplicatePlayers(level);
    }

    assert.equal(level.finished, true, `seed ${seed}: 双败赛制应能打完`);
    W.computePlacements(level);
    const champs = Object.values(level.players).filter((p) => p.placement === 1);
    assert.equal(champs.length, 1, `seed ${seed}: 应产生唯一冠军`);
    assert.ok(guard < 5000, '调度必须收敛');
  }
});

test('只有一场满足晋级条件时只显示一场，绝不凑数伪造', () => {
  const { W } = createApp({ seed: 333 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const onTable = level.tables.filter((t) => t.match)
    .flatMap((t) => [t.match.p1, t.match.p2]);
  const [keep, ...rest] = level.pendingMatches;
  // 把其余待赛记录改成“双方都还在桌上”，它们只能等待，不能进入候场
  level.pendingMatches = [keep, ...rest.map((m) => ({ ...m, p1: onTable[0], p2: onTable[1] }))];

  const view = W.getMatchupView(level);
  assert.equal(view.nextList.length, 1, '只有一场可上场时只显示一场');
  assert.equal(view.nextList[0].matchId, keep.id);
});

/* ---------------- E2：三桌压力回归 ---------------- */
test('E2 三桌：候场最多三组，结算任意一桌不影响其他桌，赛制仍能收敛', () => {
  for (const seed of [801, 802, 803]) {
    const { W } = createApp({ seed });
    const { level } = makeLevel(W, 40, { maxTables: 3 });
    startLevel(W, level);

    assert.equal(level.tables.length, 3);
    assert.equal(W.getMatchupView(level).nextList.length, 3, '三桌都在比赛时应列出三组候场');

    let guard = 0;
    while (!level.finished && guard < 8000) {
      guard += 1;
      advance(W, level);
      if (level.finished) break;
      const table = level.tables.find((t) => t.match);
      if (!table) {
        if (level.grandFinal && !level.grandFinal.completed) { W.recordGrandFinalWin(level, 1); continue; }
        break;
      }
      const match = table.match;
      const winnerId = guard % 2 === 0 ? match.p1 : match.p2;
      const others = level.tables
        .filter((t) => t !== table && t.match)
        .map((t) => ({ tableNo: t.tableNo, id: t.match.id, p1: t.match.p1, p2: t.match.p2 }));

      assert.ok(W.resolveMatch(level, table.tableNo, winnerId, match.id).length > 0);
      for (const o of others) {
        const now = level.tables.find((t) => t.tableNo === o.tableNo);
        assert.deepEqual(
          now.match ? { tableNo: now.tableNo, id: now.match.id, p1: now.match.p1, p2: now.match.p2 } : null,
          o,
          `seed ${seed}: 结算桌子 ${table.tableNo} 时桌子 ${o.tableNo} 被改动`,
        );
      }
      assertNoDuplicateIds(level);
      assertNoDuplicatePlayers(level);
    }
    assert.equal(level.finished, true, `seed ${seed}: 三桌赛制应能打完`);
    assert.ok(guard < 8000);
  }
});

/* ---------------- E3：自动缩桌不得撤下正在比赛的桌子 ---------------- */
test('E3 自动缩桌：另一桌正在比赛时保留该桌与 matchId；空闲后才缩桌', () => {
  const { W } = createApp({ seed: 911 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  assert.ok(t1 && t2);

  // 把不在桌上的选手淘汰到只剩 8 人，使自动桌数变为 1
  const onTable = new Set([t1.p1, t1.p2, t2.p1, t2.p2]);
  let elim = 0;
  for (const p of Object.values(level.players)) {
    if (elim >= 11) break;
    if (onTable.has(p.id)) continue;
    p.losses = 2;
    p.eliminatedAt = 1;
    elim += 1;
  }
  assert.equal(W.alivePlayers(level).length, 8);
  assert.equal(W.computeTableCount(level), 1);

  W.adjustTablesToAutoCount(level, []);
  assert.equal(level.tables.length, 2, '另一桌还在比赛时不得自动缩桌');
  assert.deepEqual(tableSnapshot(level, 1), t1, '桌子 1 的 matchId/选手不得变化');
  assert.deepEqual(tableSnapshot(level, 2), t2, '桌子 2 的 matchId/选手不得变化');

  // 桌子 2 空出来后，才允许自动缩到 1 桌，且桌子 1 不受影响
  level.tables[1].match = null;
  W.adjustTablesToAutoCount(level, []);
  assert.equal(level.tables.length, 1);
  assert.deepEqual(tableSnapshot(level, 1), t1, '缩桌不得改动仍在进行的桌子 1');

  // 手动改桌数（已二次确认）仍然允许把比赛退回候场队列
  const { level: level2 } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level2);
  const before = tableSnapshot(level2, 2);
  W.setTableLimit(level2, 1);
  assert.equal(level2.tables.length, 1);
  assert.ok(level2.pendingMatches.some((m) => m.id === before.id), '手动缩桌应把桌子 2 的比赛退回候场');
});

/* ---------------- F：刷新与撤回 ---------------- */
test('F1 刷新：保存后重新加载，桌号、matchId、候场顺序保持不变', () => {
  const { W } = createApp({ seed: 808 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  W.resolveMatch(level, 1, t1.p1, t1.id);
  advance(W, level);

  const before = {
    t1: tableSnapshot(level, 1),
    t2: tableSnapshot(level, 2),
    next: W.getMatchupView(level).nextList.map((i) => i.matchId),
    history: level.history.length,
  };

  W.saveState();
  const reloaded = W.loadState();
  const level2 = reloaded.tournaments[0].levels[0];

  assert.deepEqual(tableSnapshot(level2, 1), before.t1);
  assert.deepEqual(tableSnapshot(level2, 2), before.t2);
  assert.deepEqual(W.getMatchupView(level2).nextList.map((i) => i.matchId), before.next);
  assert.equal(level2.history.length, before.history);
  assertNoDuplicateIds(level2);
});

test('F2 本桌撤回：只回到该桌结算前，另一桌不受影响，不产生重复对阵', () => {
  const { W } = createApp({ seed: 909 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);
  W.resolveMatch(level, 1, t1.p1, t1.id);
  advance(W, level);

  const msg = W.undoLast(level, 'table:1');
  assert.ok(msg, '本桌撤回应成功');
  advance(W, level);

  assert.deepEqual(tableSnapshot(level, 1), t1, '桌子 1 应恢复到结算前');
  assert.deepEqual(tableSnapshot(level, 2), t2, '桌子 2 不得被本桌撤回影响');
  assert.equal(level.history.length, 0, '撤回后完成场次应回退');
  assertNoDuplicateIds(level);
  assertNoDuplicatePlayers(level);
});

test('F3 全局撤回：逐场回退，不丢比赛、不产生重复', () => {
  const { W } = createApp({ seed: 910 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  const t2 = tableSnapshot(level, 2);

  W.resolveMatch(level, 1, t1.p1, t1.id);
  advance(W, level);
  const afterT1 = tableSnapshot(level, 1);

  const t2now = tableSnapshot(level, 2);
  W.resolveMatch(level, 2, t2now.p1, t2now.id);
  advance(W, level);
  assert.equal(level.history.length, 2);

  assert.ok(W.undoLast(level, 'global'), '第一次全局撤回应成功');
  advance(W, level);
  assert.deepEqual(tableSnapshot(level, 2), t2, '桌子 2 应恢复到结算前');
  assert.deepEqual(tableSnapshot(level, 1), afterT1, '桌子 1 保持已结算后的状态');
  assert.equal(level.history.length, 1);

  assert.ok(W.undoLast(level, 'global'), '第二次全局撤回应成功');
  advance(W, level);
  assert.deepEqual(tableSnapshot(level, 1), t1, '桌子 1 应恢复到结算前');
  assert.deepEqual(tableSnapshot(level, 2), t2);
  assert.equal(level.history.length, 0);
  assertNoDuplicateIds(level);
});

test('F4 交错录入时，本桌撤回的连带回退数量可预检', () => {
  const { W } = createApp({ seed: 920 });
  const { level } = makeLevel(W, 19, { maxTables: 2 });
  startLevel(W, level);

  const t1 = tableSnapshot(level, 1);
  W.resolveMatch(level, 1, t1.p1, t1.id);
  advance(W, level);
  const t2 = tableSnapshot(level, 2);
  W.resolveMatch(level, 2, t2.p1, t2.id);
  advance(W, level);
  assert.equal(level.history.length, 2);

  // 桌子 1 的最近一次结算在桌子 2 之前：撤回桌子 1 会连带回退桌子 2 的 1 场
  assert.equal(W.tableUndoWouldRevert(level, 1), 1);
  // 桌子 2 是最后一场：回退它不会牵连别的桌
  assert.equal(W.tableUndoWouldRevert(level, 2), 0);

  // 实际撤回桌子 1：恢复内部一致（无重复、无丢失），并如实回退 2 场
  assert.ok(W.undoLast(level, 'table:1'));
  assert.equal(level.history.length, 0);
  assertNoDuplicateIds(level);
  assertNoDuplicatePlayers(level);
});

/* ---------------- G：单桌兼容 ---------------- */
test('G 单桌：原有流程不受影响', () => {
  const { W } = createApp({ seed: 111 });
  const { level } = makeLevel(W, 8, { maxTables: 1 });
  startLevel(W, level);

  assert.equal(level.tables.length, 1);
  const view = W.getMatchupView(level);
  assert.equal(view.nextList.length, 1);
  assert.equal(view.next.matchId, view.nextList[0].matchId);

  const t1 = tableSnapshot(level, 1);
  W.resolveMatch(level, 1, t1.p1, t1.id);
  advance(W, level);
  assert.equal(level.history.length, 1);

  let guard = 0;
  while (!level.finished && guard < 500) {
    guard += 1;
    advance(W, level);
    if (level.finished) break;
    const table = level.tables.find((t) => t.match);
    if (table) {
      W.resolveMatch(level, table.tableNo, table.match.p1, table.match.id);
      continue;
    }
    if (level.grandFinal && !level.grandFinal.completed) {
      W.recordGrandFinalWin(level, 1);
      continue;
    }
    break;
  }
  assert.equal(level.finished, true);
  W.computePlacements(level);
  assert.equal(Object.values(level.players).filter((p) => p.placement === 1).length, 1);
});

/* ---------------- 候场真实性 ---------------- */
test('候场不包含桌子上的比赛：即使待赛队列里残留同一 matchId 也不会显示/上桌', () => {
  const { W } = createApp({ seed: 222 });
  const { level } = makeLevel(W, 20, { maxTables: 3 });
  startLevel(W, level);

  const onTable = level.tables[0].match;
  const freeIds = Object.keys(level.players).filter((id) => {
    return !level.tables.some((t) => t.match && (t.match.p1 === id || t.match.p2 === id));
  });
  // 残留脏数据：同一个 matchId 出现在 pendingMatches，但双方换成另外两名选手
  level.pendingMatches.unshift({
    id: onTable.id, createdAt: 1, bracket: 'W', round: 1,
    p1: freeIds[0], p2: freeIds[1], tableNo: null,
  });

  const view = W.getMatchupView(level);
  assert.equal(view.nextList.some((i) => i.matchId === onTable.id), false,
    '桌上已进行的 matchId 不得出现在候场');
  const listIds = view.nextList.map((i) => i.matchId);
  assert.equal(new Set(listIds).size, listIds.length, '候场不得重复');

  // 空桌自动排桌也不能把这条脏记录排上桌
  const emptyTable = level.tables.find((t) => !t.match);
  if (emptyTable) {
    W.fillTables(level);
    assert.notEqual(emptyTable.match?.id, onTable.id, '不得把与桌上同 id 的记录重复排桌');
  }
  // 注入的脏记录本身保留在队列里（测试故意制造），只验证系统没有再次展示/排桌；
  // 除这条已知脏数据外，桌上与队列里不允许出现其他重复 id。
  const ids = liveMatches(level).map((m) => m.id).filter((id) => id !== onTable.id);
  assert.equal(new Set(ids).size, ids.length);
});
