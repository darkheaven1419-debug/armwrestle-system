'use strict';

/*
 * 「下一组」看板与实际排桌一致性回归测试。
 *
 * 背景：自动缩桌（存活人数跨过 16/8 阈值）时，被撤下的比赛曾被 unshift 到
 * 候场队列队首，空出来的桌子于是先打这场“被撤回”的比赛，而看板显示的是
 * 原队列里的下一场。修复后缩桌只 push 到队尾，且看板与 fillTables 共用
 * 同一个 pickNextPending 选择结果。
 *
 * 这些测试以合成选手从真实首轮发牌开始逐步推进，在每一步比较：
 * - 看板显示的「下一组」是否就是结算后实际上桌的那一场；
 * - 同一选手不会同时出现在两张桌上/两场未完成比赛里；
 * - 未满足波次闸门的败者组比赛不会被提前安排。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp, makeLevel } = require('./harness');

function nameOf(level, id) {
  return level.players[id]?.name || id;
}

function liveMatches(level) {
  return [
    ...level.pendingMatches,
    ...level.tables.filter((t) => t.match).map((t) => t.match),
  ];
}

function assertNoDoubleBooking(level, label) {
  const seen = new Set();
  for (const m of liveMatches(level)) {
    if (!m || !m.p1 || !m.p2 || m.p1 === m.p2) continue;
    for (const id of [m.p1, m.p2]) {
      assert.equal(seen.has(id), false,
        `${label}：选手 ${nameOf(level, id)} 同时出现在两场未完成比赛里`);
      seen.add(id);
    }
  }
}

function assertNoEarlyLoserMatch(W, level, label) {
  for (const t of level.tables) {
    if (!t.match || t.match.bracket !== 'L') continue;
    assert.equal(W.isLoserStageReady(level, t.match), true,
      `${label}：败者组 ${nameOf(level, t.match.p1)} vs ${nameOf(level, t.match.p2)} 未满足波次闸门就被安排上桌`);
  }
}

function start(W, level) {
  W.startLevel(level);
  W.generateMatchesIfNeeded(level);
  W.fillTables(level);
  W.finalizeIfDone(level);
}

/*
 * 推进一场并返回「结算前看板显示的下一组」与「结算后实际的桌上比赛」。
 * 返回 null 表示赛事已结束或没有可结算的比赛。
 */
function advanceOne(W, level) {
  const view = W.getMatchupView(level);
  const tables = level.tables.filter((t) => t.match);
  if (!tables.length) {
    if (level.grandFinal && !level.grandFinal.completed) {
      W.recordGrandFinalWin(level, 1);
      W.finalizeIfDone(level);
      return { type: 'grandFinal' };
    }
    return null;
  }

  const table = tables[0];
  const beforeTableIds = new Set(level.tables.filter((t) => t.match).map((t) => t.match.id));
  const beforeTableCount = level.tables.length;
  const beforePending = level.pendingMatches.length;
  const beforeNext = W.getTableNextMap(level);
  const expectedNext = beforeNext.get(table.tableNo) || null;
  W.resolveMatch(level, table.tableNo, table.match.p1);
  W.finalizeIfDone(level);
  W.generateMatchesIfNeeded(level);
  W.fillTables(level);
  W.finalizeIfDone(level);

  const landed = level.tables
    .filter((t) => t.match && !beforeTableIds.has(t.match.id))
    .map((t) => t.match);
  return {
    type: 'match',
    view,
    resolvedNo: table.tableNo,
    landed,
    expectedNext,
    beforeTableCount,
    beforePending,
    afterTableCount: level.tables.length,
  };
}

/* ---------- 问题一：显示 == 实际 ---------- */

for (const count of [6, 17]) {
  for (const maxTables of [1, 2, 3]) {
    for (const seed of [1, 2, 3, 7, 11, 2026]) {
      test(`${count} 人 / 最多 ${maxTables} 桌 / 种子 ${seed}：每一步看板下一组都等于实际上桌`, () => {
        const { W } = createApp({ seed });
        const { level } = makeLevel(W, count, { maxTables });
        start(W, level);

        let guard = 0;
        while (!level.finished && guard < 500) {
          guard += 1;
          const label = `${count}人 seed=${seed} 第${guard}步`;
          assertNoDoubleBooking(level, label);
          assertNoEarlyLoserMatch(W, level, label);

          const step = advanceOne(W, level);
          if (!step) break;
          if (step.type !== 'match') continue;

          const { view, landed, expectedNext } = step;
          if (expectedNext) {
            assert.ok(
              landed.some((m) => m.id === expectedNext.matchId),
              `${label}：桌子 ${step.resolvedNo} 的下一场显示 `
              + `${nameOf(level, expectedNext.p1)} vs ${nameOf(level, expectedNext.p2)}`
              + `（${expectedNext.matchId}），实际新上桌的是 `
              + `${landed.map((m) => `${nameOf(level, m.p1)} vs ${nameOf(level, m.p2)}（${m.id}）`).join('、') || '无'}`,
            );
          }

          // 有双方都空闲的可安排比赛时，不允许空桌晾着它
          const emptyTable = level.tables.some((t) => !t.match);
          const stillPending = view.next
            ? level.pendingMatches.some((m) => m.id === view.next.matchId) : false;
          assert.equal(emptyTable && stillPending, false,
            `${label}：仍有可上场对阵，但空桌存在且该场留在候场队列`);

          assertNoDoubleBooking(level, label + '（结算后）');
          assertNoEarlyLoserMatch(W, level, label + '（结算后）');
        }

        assert.equal(level.finished, true, `${count} 人 / ${maxTables} 桌 / seed ${seed} 应自然结束`);
      });
    }
  }
}

test('缩桌回归：手动缩桌时被撤下的比赛回到队尾，绝不抢看板已显示的下一组', () => {
  const { W } = createApp({ seed: 1 });
  const { level } = makeLevel(W, 11, { maxTables: 2 });
  start(W, level);

  // 两桌都在比赛时先结算桌子 1，但暂不补桌：
  // 此刻桌子 1 空闲、桌子 2 有比赛、候场队列非空。
  const table1 = level.tables.find((t) => t.tableNo === 1);
  const table2 = level.tables.find((t) => t.tableNo === 2);
  assert.ok(table1?.match && table2?.match, '11 人 / 2 桌应两桌都在比赛');
  const withdrawn = { id: table2.match.id, p1: table2.match.p1, p2: table2.match.p2 };
  W.resolveMatch(level, 1, table1.match.p1, table1.match.id);

  const view = W.getMatchupView(level);
  assert.equal(view.nextStatus, 'ready', '队列非空时看板应给出下一组');

  // 手动缩到 1 桌（界面已二次确认）：桌子 2 的比赛退回队尾，
  // 桌子 1 必须接看板展示的下一组，而不是被撤下的那一场。
  W.setTableLimit(level, 1);
  assert.equal(level.tables.length, 1);
  assert.ok(level.tables[0].match, '缩桌后空闲桌应立即补上比赛');
  assert.equal(level.tables[0].match.id, view.next.matchId,
    `看板显示 ${view.next.matchId}，实际先上的是 ${level.tables[0].match.id}`);
  const last = level.pendingMatches[level.pendingMatches.length - 1];
  assert.equal(last.id, withdrawn.id, '被撤下的比赛必须回到队尾，不能抢队首');
});
