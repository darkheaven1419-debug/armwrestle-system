'use strict';

/*
 * V2.5 败者组历史对手规避回归。
 *
 * 核心契约：
 * - 只用 level.history 中已完成的真实比赛识别历史对手（胜/败者组不区分）；
 * - 优先选择“所有对阵都没有历史交手”的完整方案；
 * - 无法避免时，最少化重复对手的对数，再最少化历史交手总次数；
 * - 轮空选择纳入整体最优；
 * - 不改变任何 lStage / dropRound / 晋级 / 淘汰 / 总决赛规则。
 *
 * 小池用穷举对拍验证最优性；大池验证分解算法与完整赛事不变量。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp, makeLevel, startLevel } = require('./harness');

function pairIds(p) {
  return [p.p1, p.p2].sort();
}

function addHistory(level, a, b, times = 1) {
  for (let i = 0; i < times; i += 1) {
    level.history.push({
      id: `h${level.history.length}_${i}`,
      at: level.history.length + 1,
      tableNo: 1,
      bracket: 'W',
      p1: a, p2: b, winnerId: a, loserId: b,
      round: 1, stage: null,
    });
  }
}

function planStats(plan) {
  return [
    plan.rematchPairs.length,
    plan.rematchPairs.reduce((s, p) => s + p.count, 0),
  ];
}

function canonicalPairs(pairs) {
  return pairs.map((p) => pairIds(p).join('|')).sort().join(';');
}

function syntheticLevel(W, n, prefix = 'P') {
  const tournament = W.createTournament('历史对手测试');
  W.state.tournaments.push(tournament);
  const level = W.createLevel({ name: '测试级别', maxTables: 1 });
  tournament.levels.push(level);
  const ids = [];
  for (let i = 0; i < n; i += 1) {
    const p = W.createPlayer(`${prefix}${i + 1}`);
    level.players[p.id] = p;
    level.playerOrder.push(p.id);
    ids.push(p.id);
  }
  return { tournament, level, ids };
}

/* 穷举：所有完整配对（奇数人数允许且仅允许一个轮空）的最优 (重复对数, 交手次数)。 */
function bruteOptimal(ids, meeting) {
  const odd = ids.length % 2 === 1;
  let best = null;
  const better = (a, b) => !b || a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const rec = (remaining, meetings, rematchPairs, byeUsed) => {
    if (!remaining.length) {
      const st = [rematchPairs, meetings];
      if (better(st, best)) best = st;
      return;
    }
    if (remaining.length === 1) {
      if (odd && !byeUsed) {
        const st = [rematchPairs, meetings];
        if (better(st, best)) best = st;
      }
      return;
    }
    const [a, ...rest] = remaining;
    if (odd && !byeUsed) rec(rest, meetings, rematchPairs, true);
    for (let i = 0; i < rest.length; i += 1) {
      const b = rest[i];
      const c = meeting(a, b) || 0;
      rec(rest.filter((_, k) => k !== i), meetings + c, rematchPairs + (c > 0 ? 1 : 0), byeUsed);
    }
  };
  rec(ids, 0, 0, false);
  return best;
}

test('对拍：随机历史图下，配对结果与穷举最优一致（n=4~10，含轮空）', () => {
  for (const n of [4, 5, 6, 7, 8, 9, 10]) {
    for (let c = 0; c < 25; c += 1) {
      const { W } = createApp({ seed: 7000 + n * 100 + c });
      const { level, ids } = syntheticLevel(W, n);
      const counts = new Map();
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          const count = Math.random() < 0.45 ? 1 + Math.floor(Math.random() * 2) : 0;
          if (!count) continue;
          counts.set([ids[i], ids[j]].sort().join('|'), count);
          addHistory(level, ids[i], ids[j], count);
        }
      }
      const meeting = (a, b) => counts.get([a, b].sort().join('|')) || 0;
      const expected = bruteOptimal(ids, meeting);
      for (let run = 0; run < 3; run += 1) {
        const plan = W.planLoserStagePairs(level, ids);
        assert.deepEqual(planStats(plan), expected, `n=${n} case=${c} run=${run}`);
        const covered = plan.pairs.flatMap((p) => [p.p1, p.p2]);
        if (plan.byeId) covered.push(plan.byeId);
        assert.equal(covered.length, ids.length, '必须覆盖全部选手');
        assert.equal(new Set(covered).size, ids.length, '选手不得重复或遗漏');
        if (n % 2 === 0) assert.equal(plan.byeId, null);
        if (n % 2 === 1) assert.ok(plan.byeId, '奇数人数必须有一个轮空');
      }
    }
  }
});

test('A 实际案例：胜者组交手过的两人在同一败者组阶段不再相遇', () => {
  const { W } = createApp({ seed: 3101 });
  const { level } = makeLevel(W, 8, { maxTables: 1 });
  const ids = Object.keys(level.players);
  level.players[ids[0]].name = '张梓桐';
  level.players[ids[1]].name = '冯尧';
  for (const p of Object.values(level.players)) {
    p.bracket = 'L';
    p.losses = 1;
    p.lStage = 0;
    p.dropRound = 1;
    p.eliminatedAt = null;
    p.eliminatedSeq = null;
  }
  level.started = true;
  level.finished = false;
  level.wRound = 1;
  level.tables = [];
  level.pendingMatches = [];
  level.history = [];
  level.grandFinal = null;
  level.banners = { top8Shown: true, top3Shown: true, gfShown: false };
  addHistory(level, ids[0], ids[1], 1);

  W.generateMatchesIfNeeded(level);
  const rematch = level.pendingMatches.find((m) => (
    (m.p1 === ids[0] && m.p2 === ids[1]) || (m.p1 === ids[1] && m.p2 === ids[0])
  ));
  assert.equal(rematch, undefined, '张梓桐与冯尧不得再次被配到一起');
  assert.equal(level.pendingMatches.length, 4, '其余 8 人仍应生成 4 场完整比赛');
  for (const m of level.pendingMatches) {
    assert.equal(m.bracket, 'L');
    assert.equal(m.rematch, false);
  }
});

test('B 随机性：多种无重复方案都会被选中，且绝不出现历史对手', () => {
  const { W } = createApp({ seed: 3202 });
  const { level, ids } = syntheticLevel(W, 8);
  addHistory(level, ids[0], ids[1], 1);
  const seen = new Set();
  for (let i = 0; i < 60; i += 1) {
    const plan = W.planLoserStagePairs(level, ids);
    assert.equal(plan.rematchPairs.length, 0, '存在无重复方案时不得重赛');
    const flat = plan.pairs.flatMap((p) => [p.p1, p.p2]).sort().join('|');
    assert.equal(flat, ids.slice().sort().join('|'), '必须覆盖全部 8 人');
    const forbidden = plan.pairs.some((p) => {
      const [a, b] = pairIds(p);
      const [x, y] = [ids[0], ids[1]].sort();
      return a === x && b === y;
    });
    assert.equal(forbidden, false);
    seen.add(canonicalPairs(plan.pairs));
  }
  assert.ok(seen.size > 1, `应随机产生多种合法配对，实际 ${seen.size} 种`);
});

test('C 无法避免重赛：仍生成完整合法比赛，并标记重复对阵', () => {
  const { W } = createApp({ seed: 3303 });
  const { level, ids } = syntheticLevel(W, 4);
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) addHistory(level, ids[i], ids[j], 1);
  }
  const plan = W.planLoserStagePairs(level, ids);
  assert.equal(plan.pairs.length, 2);
  assert.equal(plan.rematchPairs.length, 2, '4 人全历史时两场都不可避免重赛');
  assert.equal(plan.byeId, null);
  const covered = plan.pairs.flatMap((p) => [p.p1, p.p2]);
  assert.equal(new Set(covered).size, 4);

  const { level: l5, ids: ids5 } = syntheticLevel(W, 5);
  for (let i = 0; i < ids5.length; i += 1) {
    for (let j = i + 1; j < ids5.length; j += 1) addHistory(l5, ids5[i], ids5[j], 1);
  }
  const plan5 = W.planLoserStagePairs(l5, ids5);
  assert.equal(plan5.pairs.length, 2);
  assert.ok(plan5.byeId, '5 人必须有轮空');
  assert.equal(plan5.pairs.some((p) => p.p1 === plan5.byeId || p.p2 === plan5.byeId), false);
  const covered5 = plan5.pairs.flatMap((p) => [p.p1, p.p2]).concat([plan5.byeId]);
  assert.equal(new Set(covered5).size, 5);
});

test('大候选池（分量分解）：无历史随机、单条历史可完全避开、奇数含轮空', () => {
  const { W } = createApp({ seed: 3404 });
  const { level, ids } = syntheticLevel(W, 24);

  let plan = W.planLoserStagePairs(level, ids);
  assert.equal(plan.pairs.length, 12);
  assert.equal(plan.rematchPairs.length, 0);

  addHistory(level, ids[0], ids[1], 1);
  plan = W.planLoserStagePairs(level, ids);
  assert.equal(plan.rematchPairs.length, 0, '单条历史在 24 人中必然可以完全避开');
  const forbidden = plan.pairs.some((p) => {
    const [a, b] = pairIds(p);
    return (a === ids[0] && b === ids[1]) || (a === ids[1] && b === ids[0]);
  });
  assert.equal(forbidden, false);

  const { level: l25, ids: ids25 } = syntheticLevel(W, 25);
  addHistory(l25, ids25[0], ids25[1], 1);
  const plan25 = W.planLoserStagePairs(l25, ids25);
  assert.equal(plan25.pairs.length, 12);
  assert.ok(plan25.byeId);
  assert.equal(plan25.rematchPairs.length, 0);
  const covered = plan25.pairs.flatMap((p) => [p.p1, p.p2]).concat([plan25.byeId]);
  assert.equal(new Set(covered).size, 25);
});

test('E 撤回/刷新：历史识别以当前 history 为准', () => {
  const { W } = createApp({ seed: 3505 });
  const { level, ids } = syntheticLevel(W, 2);
  addHistory(level, ids[0], ids[1], 1);
  let plan = W.planLoserStagePairs(level, ids);
  assert.equal(plan.rematchPairs.length, 1, '历史存在时必须识别为重赛');

  level.history.pop();
  plan = W.planLoserStagePairs(level, ids);
  assert.equal(plan.rematchPairs.length, 0, '被撤回的比赛不得继续算作交手记录');

  addHistory(level, ids[0], ids[1], 1);
  W.saveState();
  const loaded = W.loadState();
  const lv = loaded.tournaments[0].levels[0];
  plan = W.planLoserStagePairs(lv, Object.keys(lv.players));
  assert.equal(plan.rematchPairs.length, 1);
});

test('D 完整双败：19/20/32/40 人多随机种子，规则与不变量不变', () => {
  const configs = [
    [19, [1, 2, 3]],
    [20, [4, 5, 6]],
    [32, [7, 8]],
    [40, [9, 10]],
  ];
  for (const [count, seeds] of configs) {
    for (const seed of seeds) {
      const { W } = createApp({ seed });
      const { level } = makeLevel(W, count, { maxTables: 2 });
      startLevel(W, level);
      let guard = 0;
      while (!level.finished && guard < 10000) {
        guard += 1;
        W.generateMatchesIfNeeded(level);
        W.fillTables(level);
        W.finalizeIfDone(level);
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
        const winnerId = match.p1;
        const loserId = match.p2;
        assert.ok(W.resolveMatch(level, table.tableNo, winnerId, match.id).length > 0);
        const loser = level.players[loserId];
        if (match.bracket === 'W') {
          if (loser.losses >= 2) assert.ok(loser.eliminatedAt);
          else assert.equal(loser.bracket, 'L');
        } else if (loser.losses >= 2) {
          assert.ok(loser.eliminatedAt);
        }
        assert.ok(level.players[winnerId].losses < 2, '胜者必须仍存活');

        const ids = new Set();
        const players = new Set();
        const live = level.tables.filter((t) => t.match).map((t) => t.match)
          .concat(level.pendingMatches);
        for (const m of live) {
          assert.equal(ids.has(m.id), false, '比赛不得重复');
          ids.add(m.id);
          for (const id of [m.p1, m.p2]) {
            assert.equal(players.has(id), false, '同一选手不得同时出现在两场未完成比赛');
            players.add(id);
          }
        }
      }
      assert.equal(level.finished, true, `${count} 人 seed=${seed} 应能打完`);
      W.computePlacements(level);
      assert.equal(Object.values(level.players).filter((p) => p.placement === 1).length, 1,
        `${count} 人 seed=${seed} 应产生唯一冠军`);
      assert.ok(guard < 10000);
    }
  }
});
