/* bracket.js — 纯赛程逻辑，不直接操作 UI */
(() => {
  'use strict';
  const W = window.WACAA || {};
  const { uid, now, deepClone, shuffle, hasOwn } = W;

  /* ---- 参与者占用追踪 ---- */
  W.participantsInUse = function participantsInUse(level) {
    const used = new Set();
    for (const t of level.tables) {
      if (t?.match?.p1) used.add(t.match.p1);
      if (t?.match?.p2) used.add(t.match.p2);
    }
    for (const m of level.pendingMatches) { if (m.p1) used.add(m.p1); if (m.p2) used.add(m.p2); }
    return used;
  };

  function hasPendingForBracket(level, bracket) {
    return level.pendingMatches.some((m) => m.bracket === bracket);
  }

  /* 场上是否还有某个组别的比赛（用于整轮/整阶段推进） */
  function hasTableMatchForBracket(level, bracket) {
    return level.tables.some((t) => t.match && t.match.bracket === bracket);
  }

  function pendingOf(level) {
    return Array.isArray(level.pendingMatches) ? level.pendingMatches : [];
  }

  function matchesOnTables(level) {
    const out = [];
    for (const t of level.tables || []) if (t && t.match) out.push(t.match);
    return out;
  }

  function allLiveMatches(level) {
    return pendingOf(level).concat(matchesOnTables(level));
  }

  /*
   * 选手的败者组进度：
   * - 从 W 第 r 轮落入败者组时，dropRound=r，lStage=r-1；
   * - 赢下 L 第 s 阶段后，lStage=s；
   * - 因此“下一阶段”= 存活败者组选手中最小的 lStage + 1。
   */
  function playerLoserStage(level, id) {
    const p = hasOwn(level.players, id) ? level.players[id] : null;
    if (!p) return 0;
    if (typeof p.lStage === 'number' && Number.isFinite(p.lStage)) {
      return Math.max(0, Math.floor(p.lStage));
    }
    const drop = p.dropRound;
    return Math.max(0, (typeof drop === 'number' && Number.isFinite(drop) ? drop : 1) - 1);
  }

  function loserStageOf(level, m) {
    if (typeof m.stage === 'number' && Number.isFinite(m.stage)) {
      return Math.max(1, Math.floor(m.stage));
    }
    const a = playerLoserStage(level, m.p1);
    const b = playerLoserStage(level, m.p2);
    return Math.max(1, Math.min(a, b) + 1);
  }

  W.minLoserStage = function minLoserStage(level) {
    const stages = W.bracketPlayers(level, 'L').map((p) => playerLoserStage(level, p.id));
    return stages.length ? Math.min(...stages) : 0;
  };

  /*
   * 波次闸门：L 第 s 阶段必须同时满足
   * 1) 前一个 L 阶段（s-1）已经完成；
   * 2) 对应波次的 W 比赛全部完成——S1 等 W2，S2 等 W3，依此类推；
   * 3) 如果 W 组还有出线资格，W 第 s+1 轮必须已经生成并完成。
   * “完成”包括候场队列和所有桌子，不能只看某一方是否空闲。
   * W 被淘汰到只剩 1 人时不存在下一轮 W，条件 3 自动成立。
   */
  W.isLoserStageReady = function isLoserStageReady(level, m) {
    if (!m || m.bracket !== 'L') return true;
    const stage = loserStageOf(level, m);
    if (!Number.isFinite(stage) || stage < 1) return false;
    if (W.minLoserStage(level) !== stage - 1) return false;
    const wAlive = W.bracketPlayers(level, 'W').length;
    if (wAlive >= 2 && (level.wRound || 0) < stage + 1) return false;
    const barrier = stage + 1;
    const blocks = (x) => !!x && x.bracket === 'W'
      && (typeof x.round !== 'number' || !Number.isFinite(x.round) || x.round <= barrier);
    if (pendingOf(level).some(blocks)) return false;
    return !matchesOnTables(level).some(blocks);
  };

  /* 当前是否有败者组波次正在进行（桌上有 L，或队列里有已就绪的 L）。 */
  function hasActiveLoserWave(level) {
    if (matchesOnTables(level).some((m) => m.bracket === 'L')) return true;
    return pendingOf(level).some((m) => m && m.bracket === 'L' && W.isLoserStageReady(level, m));
  }

  function isPlayerAlive(level, id) {
    const p = hasOwn(level.players, id) ? level.players[id] : null;
    return !!p && p.losses < 2 && !p.eliminatedAt;
  }

  /* ---- 跨级别占用（只做调度：不改姓名、不合并 playerId、不写持久化字段） ---- */

  /*
   * 跨级别身份：只按规范化姓名判断（NFKC + 去空格 + 大小写归一）。
   * 选手真实姓名、拼音、playerId、成绩记录都不参与，也不会被改写。
   */
  function identityKeyOf(level, id) {
    if (!level || !level.players || !hasOwn(level.players, id)) return '';
    const p = level.players[id];
    if (!p || typeof p.name !== 'string') return '';
    return W.identityKey(p.name);
  }

  /*
   * 收集一个级别当前占用的选手：场上比赛双方 + 未完成的总决赛双方。
   * 未开赛或已结束的级别不占人；只读，不修改级别数据。
   */
  function collectLevelBusy(level, out, excludeLevelId) {
    if (!level || level.id === excludeLevelId) return out;
    if (!level.started || level.finished) return out;
    const levelName = level.name || '其他级别';
    const push = (id) => {
      const key = identityKeyOf(level, id);
      if (key && !out.has(key)) out.set(key, levelName);
    };
    for (const t of level.tables || []) { const m = t && t.match; if (m) { push(m.p1); push(m.p2); } }
    const gf = level.grandFinal;
    if (gf && !gf.completed) { push(gf.p1); push(gf.p2); }
    return out;
  }

  /*
   * 全局跨级别占用表：Map<身份键, 占用级别名>。
   * 调用方必须只传入同一赛事内的级别（不同赛事互不影响）。
   */
  W.crossLevelBusyMap = function crossLevelBusyMap(levels, excludeLevelId) {
    const out = new Map();
    for (const lv of levels || []) collectLevelBusy(lv, out, excludeLevelId);
    return out;
  };

  /* 这场比赛双方里，有哪些正被其他级别占用（用于「等待某人完成某级别比赛」） */
  function crossBlockedOf(level, m, blocked) {
    if (!blocked || typeof blocked.get !== 'function' || !blocked.size) return [];
    const out = [];
    for (const id of [m.p1, m.p2]) {
      const key = identityKeyOf(level, id);
      const levelName = key ? blocked.get(key) : '';
      if (!levelName) continue;
      const p = hasOwn(level.players, id) ? level.players[id] : null;
      out.push({ playerId: id, name: p ? p.name : '', levelName });
    }
    return out;
  }

  /*
   * 候场候选的唯一实现：fillTables（真实排桌）与 getMatchupView（界面候场）
   * 都从这里取结果，保证「界面显示的两组候场」就是空桌后真正会依次上场的两场。
   *
   * 规则与单场挑选完全一致：
   * - 败者组波次进行中：只看已就绪的 L，绝不插入下一波 W；
   * - 否则先看 W，再看已就绪的 L；同一优先级内保持 pendingMatches 现有顺序；
   * - 双方有一方还在桌上（或被跨级别占用）的比赛不能上场，只作为 waiting 提示；
   * - 多个候场之间互相排他：同一名选手不会同时出现在两组候场里；
   * - 已经在桌上的 matchId 一律跳过，旧数据残留的重复记录不会被二次排桌。
   *
   * limit 控制最多返回几组可上场候选（通常等于桌子数量）。
   * 返回 { items, blocked }：items 是真正可上场的候选，blocked 是暂时等桌的候选。
   */
  function collectNextPending(level, inUse, blocked, limit) {
    const pending = pendingOf(level);
    const baseUsed = inUse || new Set();
    const allowWinner = !hasActiveLoserWave(level);
    const max = Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 1);
    const used = new Set(baseUsed);
    const onTableIds = new Set();
    for (const t of level.tables || []) {
      if (t?.match?.id != null) onTableIds.add(String(t.match.id));
    }
    const items = [];
    const blockedItems = [];
    const pickedIds = new Set();
    const blockedIds = new Set();
    const keyOf = (m, i) => (m.id != null ? String(m.id) : `i:${i}`);
    const consider = (bracket) => {
      for (let i = 0; i < pending.length && items.length < max; i++) {
        const m = pending[i];
        if (!m || !m.p1 || !m.p2 || m.p1 === m.p2) continue;
        if (m.bracket !== bracket) continue;
        const key = keyOf(m, i);
        // 已在桌上 / 已进入候场的同一场，绝不重复出现
        if (onTableIds.has(key) || pickedIds.has(key)) continue;
        if (!isPlayerAlive(level, m.p1) || !isPlayerAlive(level, m.p2)) continue;
        if (bracket === 'W' && !allowWinner) continue;
        // 闸门未满足的 L 永远不进入候选，更不会提前开打
        if (bracket !== 'W' && !W.isLoserStageReady(level, m)) continue;
        const cross = crossBlockedOf(level, m, blocked);
        const busy = cross.length > 0 || used.has(m.p1) || used.has(m.p2);
        if (busy) {
          if (!blockedIds.has(key)) {
            blockedIds.add(key);
            blockedItems.push({ index: i, crossBlocked: cross.length ? cross : null });
          }
          continue;
        }
        pickedIds.add(key);
        items.push({ index: i, crossBlocked: null });
        used.add(m.p1);
        used.add(m.p2);
      }
    };
    consider('W');
    if (items.length < max) consider('L');
    return { items, blocked: blockedItems };
  }

  function pickNextPending(level, inUse, blocked) {
    const res = collectNextPending(level, inUse, blocked, 1);
    if (res.items.length) return { index: res.items[0].index, waiting: false, crossBlocked: null };
    if (res.blocked.length) return { index: res.blocked[0].index, waiting: true, crossBlocked: res.blocked[0].crossBlocked };
    return null;
  }

  /*
   * 只读对阵视图（不修改 level）：
   * - 当前对阵：所有正在桌上的比赛；若总决赛未完成，也计入当前对阵。
   * - 候场列表 nextList：按 pendingMatches 现有队列顺序，取接下来的多组
   *   双方都存活、且没有被其他桌子占用的比赛（最多等于桌子数量）。
   *   若队列里的比赛都在等当前桌结束，只返回队首那场并标记 waiting。
   * - next 保留为 nextList 的第一项，兼容旧调用方与旧测试。
   * 轮空不会进入 pendingMatches，因此不会被误当作下一组。
   *
   * blocked 可选：跨级别占用表。传入后，被其他级别占用的比赛只作为
   * waiting 候选返回，并在 crossBlocked 里给出“谁在哪个级别”；
   * 不传时与原来的单级别视图完全一致。
   */
  W.getMatchupView = function getMatchupView(level, blocked) {
    const view = { current: [], next: null, nextList: [], nextStatus: 'none' };
    if (!level || !level.started) { view.nextStatus = 'notStarted'; return view; }
    if (level.finished) { view.nextStatus = 'finished'; return view; }

    const players = level.players || {};
    const isAlive = (id) => {
      const p = hasOwn(players, id) ? players[id] : null;
      return !!p && p.losses < 2 && !p.eliminatedAt;
    };
    const inUse = new Set();
    const tables = Array.isArray(level.tables) ? level.tables : [];
    for (const t of tables) {
      const m = t?.match;
      if (!m) continue;
      if (m.p1) inUse.add(m.p1);
      if (m.p2) inUse.add(m.p2);
      if (isAlive(m.p1) && isAlive(m.p2)) {
        view.current.push({
          source: 'table', tableNo: t.tableNo, bracket: m.bracket,
          p1: m.p1, p2: m.p2, matchId: m.id || null, waiting: false,
        });
      }
    }

    const gf = level.grandFinal;
    const gfPending = !!gf && !gf.completed && isAlive(gf.p1) && isAlive(gf.p2);
    if (gfPending) {
      view.current.push({
        source: 'grandFinal', tableNo: null, bracket: 'GF',
        p1: gf.p1, p2: gf.p2, matchId: null, waiting: false,
        wins1: gf.wins1 || 0, wins2: gf.wins2 || 0,
      });
      inUse.add(gf.p1);
      inUse.add(gf.p2);
    }

    // 总决赛期间不再从旧队列取“下一组”，避免显示已经不存在的赛程。
    if (gfPending) { view.nextStatus = 'grandFinal'; return view; }

    /*
     * 候场列表与引擎共用 collectNextPending：界面上看到的两组，就是空桌后
     * fillTables 会依次挑中的两场，不再保留第二套排序逻辑。
     * 两张桌都在比赛时正常给出两组；只有一组符合晋级条件时只给一组，
     * 绝不为了凑数量伪造对阵；未就绪的 L 永远不会成为候场。
     */
    const limit = Math.max(1, tables.length);
    const res = collectNextPending(level, inUse, blocked, limit);
    const toItem = (m, waiting, crossBlocked) => ({
      source: 'pending', tableNo: null, bracket: m.bracket,
      round: m.round ?? null, stage: m.stage ?? null,
      p1: m.p1, p2: m.p2, matchId: m.id || null, waiting: !!waiting,
      crossBlocked: Array.isArray(crossBlocked) ? crossBlocked : [],
    });

    if (res.items.length) {
      view.nextList = res.items.map((p) => toItem(pendingOf(level)[p.index], false, null));
      view.next = view.nextList[0];
      view.nextStatus = 'ready';
      return view;
    }
    if (res.blocked.length) {
      const b = res.blocked[0];
      const item = toItem(pendingOf(level)[b.index], true, b.crossBlocked);
      view.nextList = [item];
      view.next = item;
      view.nextStatus = 'waiting';
      return view;
    }
    view.nextList = [];
    if (view.current.length) {
      view.nextStatus = 'pendingAfterCurrent';
    } else {
      view.nextStatus = 'none';
    }
    return view;
  };

  /* 当前桌上（含未完成总决赛）占用的选手集合。 */
  function playersOnTables(level) {
    const used = new Set();
    for (const t of level.tables || []) {
      const m = t && t.match;
      if (m?.p1) used.add(m.p1);
      if (m?.p2) used.add(m.p2);
    }
    const gf = level.grandFinal;
    if (gf && !gf.completed) {
      if (gf.p1) used.add(gf.p1);
      if (gf.p2) used.add(gf.p2);
    }
    return used;
  }

  /*
   * 每桌「下一场」的唯一分配实现（只读，不修改任何比赛/偏好）。
   *
   * 输入是当前已经可上场的真实队列（collectNextPending），输出是
   * Map<tableNo, match>：哪张桌子空闲后应该接哪一场。
   *
   * 分配规则：
   * 1) 空闲桌优先：有空桌时先给它安排比赛，可赛对阵不能留在队列里闲置；
   * 2) 已经展示给裁判的 nextTableNo 预约优先保留——只要那张桌子还在、
   *    这场仍然满足晋级条件且选手空闲，就不换人、不换桌；
   * 3) 其余桌子按桌号顺序接队列里最前面的剩余比赛；
   * 4) 同一场不会分配给两张桌子，两名选手不会同时出现在两组候场。
   *
   * 这就是“本桌显示的下一场 == 本桌空出来后实际接上的比赛”的数据来源。
   */
  function computeTableUpcoming(level, blocked) {
    const tables = (Array.isArray(level.tables) ? level.tables.slice() : [])
      .filter(Boolean)
      .sort((a, b) => a.tableNo - b.tableNo);
    const pending = pendingOf(level);
    const inUse = playersOnTables(level);
    const limit = Math.max(1, pending.length);
    const collected = collectNextPending(level, inUse, blocked, limit);
    const candidates = collected.items
      .map((p) => pending[p.index])
      .filter(Boolean);

    const assigned = new Map();
    const usedIds = new Set();
    const empty = tables.filter((t) => !t.match);
    const busy = tables.filter((t) => t.match);

    /*
     * 1) 空闲桌优先：有空桌却让可赛对阵留在队列里，会浪费比赛时间。
     *    优先接该桌自己的预约，其次接队列最前面的剩余比赛。
     */
    for (const t of empty) {
      const m = candidates.find((x) => !usedIds.has(x.id) && x.nextTableNo === t.tableNo)
        || candidates.find((x) => !usedIds.has(x.id));
      if (!m) break;
      assigned.set(t.tableNo, m);
      usedIds.add(m.id);
    }

    // 2) 正在比赛的桌子：保留已经展示过的预约（稳定 identity）
    for (const t of busy) {
      const m = candidates.find((x) => !usedIds.has(x.id) && x.nextTableNo === t.tableNo);
      if (!m) continue;
      assigned.set(t.tableNo, m);
      usedIds.add(m.id);
    }

    // 3) 其余正在比赛的桌子按桌号顺序接队列里最前面的剩余比赛
    for (const t of busy) {
      if (assigned.has(t.tableNo)) continue;
      const m = candidates.find((x) => !usedIds.has(x.id));
      if (!m) break;
      assigned.set(t.tableNo, m);
      usedIds.add(m.id);
    }
    return { tables, assigned, candidates, blocked: collected.blocked };
  }

  /*
   * 把 computeTableUpcoming 的结果写回 pendingMatches.nextTableNo。
   * 只改预约标记，不移动比赛、不改选手、不改任何晋级数据。
   * fillTables 每次排桌后调用，保证界面与下一次真实排桌同源。
   */
  function assignUpcoming(level, blocked) {
    const plan = computeTableUpcoming(level, blocked);
    const keep = new Set();
    for (const m of plan.assigned.values()) keep.add(m.id);
    for (const m of pendingOf(level)) {
      if (!keep.has(m.id) && m.nextTableNo != null) m.nextTableNo = null;
    }
    for (const [tableNo, m] of plan.assigned) m.nextTableNo = tableNo;
    return plan;
  }

  /*
   * 只读查询：Map<tableNo, item|null>。界面用它把“下一场”显示在各自桌子卡片里。
   * item 结构与 getMatchupView 的 next 一致（matchId / p1 / p2 / bracket …）。
   */
  W.getTableNextMap = function getTableNextMap(level, blocked) {
    const out = new Map();
    if (!level || !level.started || level.finished) return out;
    const plan = computeTableUpcoming(level, blocked);
    for (const t of plan.tables) {
      const m = plan.assigned.get(t.tableNo);
      out.set(t.tableNo, m ? {
        source: 'pending', tableNo: null, bracket: m.bracket,
        round: m.round ?? null, stage: m.stage ?? null,
        p1: m.p1, p2: m.p2, matchId: m.id || null,
        rematch: m.rematch === true,
        rematchCount: m.rematchCount || 0,
        waiting: false, crossBlocked: [],
      } : null);
    }
    return out;
  };

  /*
   * 多级别全局计划：真实排桌与「下一组」预览共用同一套结果。
   *
   * 第一趟按 levels 的给定顺序排桌：每排上一个级别，它的桌子立刻进入
   * 后面级别看到的跨级别占用表，因此同一个人不会被两个级别同时排上。
   * 第二趟按同样顺序计算下一组，并把已经预告出去的双方加入预留，
   * 保证同一选手最多被一个级别预告，且预告的比赛就是实际会先排上的那场。
   *
   * 结果只依赖传入顺序和当前状态，不依赖 UI 面板的渲染时机，不持久化。
   * 返回 Map<levelId, view>。
   */
  W.planMultiLevel = function planMultiLevel(levels) {
    const list = (levels || []).filter(Boolean);
    // 第一趟：真实排桌
    for (const lv of list) {
      if (!lv.started || lv.finished) continue;
      W.fillTables(lv, W.crossLevelBusyMap(list, lv.id));
    }
    // 第二趟：下一组预览 + 全局预留（固定顺序，先到先得）
    const views = new Map();
    const reserved = new Map();
    for (const lv of list) {
      const blocked = W.crossLevelBusyMap(list, lv.id);
      for (const [key, name] of reserved) if (!blocked.has(key)) blocked.set(key, name);
      const view = W.getMatchupView(lv, blocked);
      // 每桌下一场：多级别控制台也按“哪张桌接哪一场”展示，并参与跨级别预留。
      view.tableNext = W.getTableNextMap(lv, blocked);
      views.set(lv.id, view);
      // 每桌预约的下一场都代表“即将上桌”的选手，全部进入预留，
      // 避免同一名选手被两个级别同时预告。
      for (const item of view.tableNext.values()) {
        if (!item) continue;
        const key1 = identityKeyOf(lv, item.p1);
        const key2 = identityKeyOf(lv, item.p2);
        if (key1) reserved.set(key1, lv.name);
        if (key2) reserved.set(key2, lv.name);
      }
    }
    return views;
  };

  /*
   * 旧数据兼容：只读检测“同一个选手同时出现在两个级别桌上/总决赛”。
   * 不取消比赛、不判胜负、不删记录；调用方只负责提示，新排桌时该选手
   * 仍会被占用表挡住，不会产生新的冲突比赛。
   * 返回 [{ key, name, levelIds, levelNames }]
   */
  W.crossLevelConflicts = function crossLevelConflicts(levels) {
    const seen = new Map();
    const add = (lv, id) => {
      const key = identityKeyOf(lv, id);
      if (!key) return;
      const p = hasOwn(lv.players, id) ? lv.players[id] : null;
      let rec = seen.get(key);
      if (!rec) {
        rec = { key, name: p ? p.name : '', levelIds: [], levelNames: [] };
        seen.set(key, rec);
      }
      if (rec.levelIds.indexOf(lv.id) === -1) {
        rec.levelIds.push(lv.id);
        rec.levelNames.push(lv.name || '');
      }
    };
    for (const lv of levels || []) {
      if (!lv || !lv.started || lv.finished) continue;
      for (const t of lv.tables || []) {
        const m = t && t.match;
        if (!m) continue;
        add(lv, m.p1); add(lv, m.p2);
      }
      const gf = lv.grandFinal;
      if (gf && !gf.completed) { add(lv, gf.p1); add(lv, gf.p2); }
    }
    const out = [];
    for (const rec of seen.values()) if (rec.levelIds.length >= 2) out.push(rec);
    return out;
  };

  /* ---- 对阵生成 ---- */
  W.generateMatchesIfNeeded = function generateMatchesIfNeeded(level) {
    const events = [];
    if (!level.started || level.finished) return events;

    // C5: 先清理僵尸对阵（选手已淘汰但对阵还在）
    cleanupPendingMatches(level);

    W.adjustTablesToAutoCount(level, events);
    if (level.grandFinal && !level.grandFinal.completed) {
      // 总决赛未完成时不再生成普通对阵；但若决赛选手已经退赛/失效，
      // 必须在这里收尾，不能留下可继续操作的未完成总决赛。
      W.finalizeIfDone(level);
      return events;
    }
    if (W.alivePlayers(level).length <= 1) { W.finalizeIfDone(level); return events; }
    if (trySetupGrandFinal(level, events)) return events;

    scheduleWaves(level, events);
    trySetupGrandFinal(level, events);
    return events;
  };

  function trySetupGrandFinal(level, events) {
    if (level.grandFinal) return true;
    const wAlive = W.bracketPlayers(level, 'W');
    const lAlive = W.bracketPlayers(level, 'L');
    if (wAlive.length !== 1 || lAlive.length !== 1) return false;
    W.setupGrandFinal(level, wAlive[0].id, lAlive[0].id);
    events.push({ type: 'grandFinal', wId: wAlive[0].id, lId: lAlive[0].id });
    return true;
  }

  /*
   * 波次调度（唯一实现）：
   *   W1 -> W2 -> L1 -> W3 -> L2 -> W4 -> L3 -> ...
   * 每个时刻只允许一个组别的比赛处于“候场/桌上”。
   * - 当前波次的 W 未全部完成：不生成、也不允许 L 上桌；
   * - 当前波次的 L 未全部完成：不生成下一轮 W；
   * - W 只剩 1 人后，L 继续按阶段推进到只剩 1 人，再进总决赛。
   * 这样 S1 必须在 W2 全部结束后才开始；S2 必须在 W3 全部结束后才开始。
   */
  function scheduleWaves(level, events) {
    for (let guard = 0; guard < 200; guard += 1) {
      cleanupPendingMatches(level);
      if (level.finished) return;
      if (trySetupGrandFinal(level, events)) return;

      const live = allLiveMatches(level);
      // 任一 W 比赛未完成，当前 W 波次就不能结束
      if (live.some((m) => m.bracket === 'W')) return;
      // L 波次进行中（桌上有 L，或队列里有已就绪的 L）
      if (matchesOnTables(level).some((m) => m.bracket === 'L')) return;
      if (pendingOf(level).some((m) => m.bracket === 'L' && W.isLoserStageReady(level, m))) return;

      const wAlive = W.bracketPlayers(level, 'W').length;
      const lAlive = W.bracketPlayers(level, 'L').length;
      if (wAlive + lAlive <= 1) return;

      const wr = Math.max(0, level.wRound || 0);
      const minL = W.minLoserStage(level);
      let action;
      if (wr <= 1) {
        // 开局先完成 W1、W2，然后才进入 L1
        action = wAlive >= 2 ? createWinnerPairings(level) : createLoserStagePairings(level, minL + 1);
      } else if (minL < wr - 1) {
        // 当前 W 波次已完成，但对应的 L 阶段尚未完成：先打 L
        action = createLoserStagePairings(level, minL + 1);
      } else if (wAlive >= 2) {
        // L 阶段已完成，进入下一轮 W
        action = createWinnerPairings(level);
      } else {
        // W 已无下一轮，L 继续收尾
        action = createLoserStagePairings(level, minL + 1);
      }

      if (!action) return;
      if (action.created > 0) {
        events.push({ type: 'matchesGenerated', bracket: action.bracket, count: action.created });
      }
      if (action.byeName) events.push({ type: 'bye', name: action.byeName });
      if (action.rematchPairs && action.rematchPairs.length) {
        events.push({ type: 'loserRematch', pairs: action.rematchPairs });
      }
      // 只有轮空推进、没有生成比赛时，继续循环；否则下一轮循环会因
      // “有比赛未完成”而自然停下。
      if (action.created === 0 && action.advanced === 0) return;
    }
  }

  function createWinnerPairings(level) {
    const used = W.participantsInUse(level);
    const candidates = W.bracketPlayers(level, 'W').map((p) => p.id).filter((id) => !used.has(id));
    if (candidates.length < 2) return { created: 0, byeName: null, advanced: 0, bracket: 'W' };
    const pool = shuffle(candidates);
    let byeName = null;
    if (pool.length % 2 === 1) {
      const byeIdx = Math.floor(Math.random() * pool.length);
      const byeId = pool.splice(byeIdx, 1)[0];
      byeName = hasOwn(level.players, byeId) ? (level.players[byeId].name || null) : null;
      // 只记录轮空事实；不生成比赛、不增加负场，也不改变配对结果。
      if (!Array.isArray(level.byes)) level.byes = [];
      level.byes.push({
        playerId: byeId, bracket: 'W', round: Math.max(1, level.wRound || 0) + 1,
        stage: null, at: now(),
      });
    }
    const round = Math.max(1, level.wRound || 0) + 1;
    level.wRound = round;
    let created = 0;
    for (let i = 0; i < pool.length; i += 2) {
      const p1 = pool[i], p2 = pool[i + 1];
      if (!p1 || !p2) continue;
      level.pendingMatches.push({
        id: uid(), createdAt: now(), bracket: 'W', round, p1, p2, tableNo: null,
      });
      created += 1;
    }
    return { created, byeName, advanced: 0, bracket: 'W' };
  }

  /* ---- 败者组历史对手规避配对 ---- */

  const BYE_VERTEX = '\u0000bye';
  const REMATCH_PAIR_WEIGHT = 1e9;    // 一对重复对手，远大于交手次数
  const REMATCH_MEETING_WEIGHT = 1e6; // 历史交手次数
  const REMATCH_RANDOM_WEIGHT = 1000; // 同代价随机，保留抽签多样性
  const REMATCH_SMALL_LIMIT = 21;     // 顶点数 ≤ 21 时用子集 DP（精确）
  const REMATCH_COMPONENT_LIMIT = 10; // 单个历史连边分量上限（穷举所有匹配）

  function pairKey(a, b) {
    return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
  }

  /*
   * 历史交手关系：只统计 level.history 中已完成的正式比赛。
   * - 不区分胜者组/败者组、不区分胜负；
   * - 撤回会恢复 history 快照，被撤销的比赛不会残留为交手记录；
   * - 正在桌上或尚未开始的 pending 比赛不算“曾经交手”。
   */
  function historyMeetingCounts(level) {
    const counts = new Map();
    const list = Array.isArray(level.history) ? level.history : [];
    for (const h of list) {
      if (!h || !h.p1 || !h.p2 || h.p1 === h.p2) continue;
      const key = pairKey(h.p1, h.p2);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }

  /*
   * 败者组配对求解（纯函数，不修改 level）。
   *
   * 目标（按优先级）：
   * 1. 尽可能让所有对阵双方都没有历史交手；
   * 2. 无法做到时，最少化“重复对手的对数”；
   * 3. 再最少化这些对阵的历史交手总次数；
   * 4. 所有并列最优方案中随机选择，保留抽签随机性。
   *
   * 算法：
   * - 候选人数（含轮空占位）≤ 21：对子集做精确 DP，得到全局最优配对；
   * - 更大：按“历史交手边”把选手拆成连通分量。分量之间任意配对都没有历史，
   *   因此只需在分量内穷举匹配，再用 DP 组合各分量的“留给外部配对数”，
   *   最后把剩余顶点跨分量免费配对。该分解对稀疏历史图是精确且高效的。
   * - 极端稠密历史图（单分量 > 10）才退回随机贪心 + 2-opt，并标记 degraded；
   *   正常双败赛程不会出现这种历史结构。
   *
   * 轮空：人数为奇数时加入一个虚拟顶点，与任意选手配对代价为 0；
   * 虚拟顶点的对手就是轮空者，因此轮空选择也纳入整体最优与随机。
   */
  W.planLoserStagePairs = function planLoserStagePairs(level, candidateIds) {
    const ids = (Array.isArray(candidateIds) ? candidateIds : [])
      .filter((id) => hasOwn(level.players, id));
    if (ids.length < 2) {
      return { pairs: [], byeId: ids.length === 1 ? ids[0] : null, rematchPairs: [], degraded: false };
    }

    const meetings = historyMeetingCounts(level);

    // 快速路径：候选之间完全没有历史交手时，与旧行为一致——洗牌后直接两两配对。
    const hasAnyRematch = ids.some((a, i) => ids.slice(i + 1).some((b) => (meetings.get(pairKey(a, b)) || 0) > 0));
    if (!hasAnyRematch) {
      const pool = W.shuffle(ids);
      const byeId = pool.length % 2 === 1 ? pool.pop() : null;
      const pairs = [];
      for (let i = 0; i + 1 < pool.length; i += 2) {
        pairs.push({ p1: pool[i], p2: pool[i + 1], count: 0 });
      }
      return { pairs, byeId, rematchPairs: [], degraded: false };
    }

    const scoreCache = new Map();
    const meetingOf = (a, b) => {
      if (a === BYE_VERTEX || b === BYE_VERTEX) return 0;
      return meetings.get(pairKey(a, b)) || 0;
    };
    const scoreOf = (a, b) => {
      const key = pairKey(a, b);
      if (scoreCache.has(key)) return scoreCache.get(key);
      const count = meetingOf(a, b);
      const value = (count > 0 ? REMATCH_PAIR_WEIGHT : 0)
        + count * REMATCH_MEETING_WEIGHT
        + Math.floor(Math.random() * REMATCH_RANDOM_WEIGHT);
      scoreCache.set(key, value);
      return value;
    };

    const needBye = ids.length % 2 === 1;
    const vertices = W.shuffle(needBye ? ids.concat([BYE_VERTEX]) : ids.slice());

    /* 子集 DP：返回 [{p1,p2}]；无解返回 null。 */
    const solveSmall = (list) => {
      const n = list.length;
      if (n > REMATCH_SMALL_LIMIT) return null;
      const total = 1 << n;
      const score = new Float64Array(total).fill(NaN);
      const partner = new Int8Array(total).fill(-1);
      score[0] = 0;
      const go = (mask) => {
        if (!Number.isNaN(score[mask])) return score[mask];
        let i = 0;
        while (i < n && !(mask & (1 << i))) i += 1;
        let best = Infinity;
        let bestJ = -1;
        for (let j = i + 1; j < n; j += 1) {
          if (!(mask & (1 << j))) continue;
          const sub = go(mask & ~(1 << i) & ~(1 << j));
          if (!Number.isFinite(sub)) continue;
          const s = scoreOf(list[i], list[j]) + sub;
          if (s < best) { best = s; bestJ = j; }
        }
        score[mask] = best;
        partner[mask] = bestJ;
        return best;
      };
      const full = total - 1;
      if (!Number.isFinite(go(full))) return null;
      const out = [];
      let mask = full;
      while (mask) {
        let i = 0;
        while (i < n && !(mask & (1 << i))) i += 1;
        const j = partner[mask];
        if (j < 0) return null;
        out.push([list[i], list[j]]);
        mask &= ~(1 << i);
        mask &= ~(1 << j);
      }
      return out;
    };

    /* 按历史交手边分连通分量，分量内穷举匹配，再跨分量组合。 */
    const solveComponents = (list) => {
      const n = list.length;
      const adj = list.map(() => []);
      for (let a = 0; a < n; a += 1) {
        for (let b = a + 1; b < n; b += 1) {
          if (meetingOf(list[a], list[b]) > 0) { adj[a].push(b); adj[b].push(a); }
        }
      }
      const comps = [];
      const seen = new Array(n).fill(false);
      for (let s = 0; s < n; s += 1) {
        if (seen[s]) continue;
        const comp = [];
        const stack = [s];
        seen[s] = true;
        while (stack.length) {
          const v = stack.pop();
          comp.push(v);
          for (const u of adj[v]) if (!seen[u]) { seen[u] = true; stack.push(u); }
        }
        comps.push(W.shuffle(comp));
      }
      if (comps.some((c) => c.length > REMATCH_COMPONENT_LIMIT)) return null;

      const options = comps.map((comp) => {
        const out = [];
        const rec = (remaining, pairs, leftover, cost) => {
          if (!remaining.length) { out.push({ pairs, leftover, cost }); return; }
          const [v, ...rest] = remaining;
          rec(rest, pairs, leftover.concat([v]), cost);
          for (let k = 0; k < rest.length; k += 1) {
            const u = rest[k];
            const nr = rest.slice(0, k).concat(rest.slice(k + 1));
            rec(nr, pairs.concat([[v, u]]), leftover, cost + scoreOf(list[v], list[u]));
          }
        };
        rec(comp, [], [], 0);
        return W.shuffle(out);
      });

      // 状态：总剩余 L、单分量最大剩余 M；值：最小代价 + 选择路径。
      let dp = new Map([['0|0', { cost: 0, picks: [] }]]);
      for (let ci = 0; ci < comps.length; ci += 1) {
        const next = new Map();
        for (const [key, state] of dp) {
          const [L, M] = key.split('|').map(Number);
          for (let oi = 0; oi < options[ci].length; oi += 1) {
            const opt = options[ci][oi];
            const nl = L + opt.leftover.length;
            const nm = Math.max(M, opt.leftover.length);
            const nk = `${nl}|${nm}`;
            const nc = state.cost + opt.cost;
            const prev = next.get(nk);
            if (!prev || nc < prev.cost) {
              next.set(nk, { cost: nc, picks: state.picks.concat([{ ci, oi }]) });
            }
          }
        }
        dp = next;
      }
      let best = null;
      for (const [key, state] of dp) {
        const [L, M] = key.split('|').map(Number);
        if (L % 2 !== 0) continue;
        if (L > 0 && M * 2 > L) continue; // 剩余顶点必须能全部跨分量配对
        if (!best || state.cost < best.cost) best = state;
      }
      if (!best) return null;

      const pairs = [];
      const groups = [];
      for (const { ci, oi } of best.picks) {
        const opt = options[ci][oi];
        for (const [a, b] of opt.pairs) pairs.push([list[a], list[b]]);
        if (opt.leftover.length) {
          groups.push(W.shuffle(opt.leftover.map((i) => list[i])));
        }
      }
      let byeId = null;
      while (groups.some((g) => g.length)) {
        const active = W.shuffle(groups.filter((g) => g.length))
          .sort((x, y) => y.length - x.length);
        if (active.length < 2) return null;
        const g1 = active[0];
        const g2 = active[1];
        const a = g1.pop();
        const b = g2.pop();
        if (a === BYE_VERTEX) byeId = b;
        else if (b === BYE_VERTEX) byeId = a;
        else pairs.push([a, b]);
      }
      return { pairs, byeId };
    };

    /* 极端兜底：随机贪心 + 2-opt，仍保证完整合法配对，只是不保证全局最优。 */
    const solveGreedy = (list) => {
      const arr = W.shuffle(list.slice());
      const pairs = [];
      let byeId = null;
      while (arr.length > 1) {
        const a = arr.pop();
        if (a === BYE_VERTEX) {
          const k = Math.floor(Math.random() * arr.length);
          byeId = arr.splice(k, 1)[0];
          continue;
        }
        let bi = -1;
        let bs = Infinity;
        for (let i = 0; i < arr.length; i += 1) {
          const s = scoreOf(a, arr[i]);
          if (s < bs) { bs = s; bi = i; }
        }
        if (bi === -1) break;
        const b = arr.splice(bi, 1)[0];
        if (b === BYE_VERTEX) byeId = a;
        else pairs.push([a, b]);
      }
      if (arr.length === 1 && !byeId) byeId = arr[0];
      for (let pass = 0; pass < 20; pass += 1) {
        let improved = false;
        for (let i = 0; i < pairs.length; i += 1) {
          for (let j = i + 1; j < pairs.length; j += 1) {
            const [a, b] = pairs[i];
            const [c, d] = pairs[j];
            const cur = meetingOf(a, b) + meetingOf(c, d);
            const alt1 = meetingOf(a, c) + meetingOf(b, d);
            const alt2 = meetingOf(a, d) + meetingOf(b, c);
            if (alt1 < cur || alt2 < cur) {
              if (alt1 <= alt2) { pairs[i] = [a, c]; pairs[j] = [b, d]; }
              else { pairs[i] = [a, d]; pairs[j] = [b, c]; }
              improved = true;
            }
          }
        }
        if (!improved) break;
      }
      return { pairs, byeId, degraded: true };
    };

    let result = null;
    let degraded = false;
    const small = solveSmall(vertices);
    if (small) {
      let byeId = null;
      const pairs = [];
      for (const [a, b] of small) {
        if (a === BYE_VERTEX) byeId = b;
        else if (b === BYE_VERTEX) byeId = a;
        else pairs.push([a, b]);
      }
      result = { pairs, byeId };
    } else {
      result = solveComponents(vertices);
    }
    if (!result) { result = solveGreedy(vertices); degraded = true; }

    // 兜底保护：奇数人数必须有且只有一个轮空；奇数个顶点却拿不到 bye 时，随机指定。
    if (needBye && !result.byeId) {
      const usedIds = new Set(result.pairs.flat());
      const spare = vertices.find((v) => v !== BYE_VERTEX && !usedIds.has(v));
      if (spare) result.byeId = spare;
    }

    const pairItems = W.shuffle(result.pairs).map(([p1, p2]) => ({
      p1, p2, count: meetingOf(p1, p2),
    }));
    const rematchPairs = pairItems
      .filter((p) => p.count > 0)
      .map((p) => ({
        p1: p.p1,
        p2: p.p2,
        count: p.count,
        n1: hasOwn(level.players, p.p1) ? level.players[p.p1].name : '',
        n2: hasOwn(level.players, p.p2) ? level.players[p.p2].name : '',
      }));
    return {
      pairs: pairItems,
      byeId: result.byeId || null,
      rematchPairs,
      degraded,
    };
  };

  /*
   * 只生成当前 L 阶段：lStage === stage-1 的选手（上一阶段胜者 + 本轮
   * 刚从 W 落下来的选手）。人数为奇数时，一人轮空并直接推进到下一阶段。
   * 配对使用 planLoserStagePairs：优先避开历史对手，但不改变任何晋级规则。
   */
  function createLoserStagePairings(level, stage) {
    const used = W.participantsInUse(level);
    const candidates = W.bracketPlayers(level, 'L')
      .filter((p) => {
        const drop = p.dropRound;
        return playerLoserStage(level, p.id) === stage - 1
          && (drop == null || drop <= stage)
          && !used.has(p.id);
      })
      .map((p) => p.id);
    if (candidates.length === 0) {
      return { created: 0, byeName: null, advanced: 0, bracket: 'L', stage, rematchPairs: [] };
    }

    const plan = W.planLoserStagePairs(level, candidates);
    let byeName = null;
    let advanced = 0;
    if (plan.byeId) {
      const p = hasOwn(level.players, plan.byeId) ? level.players[plan.byeId] : null;
      if (p) {
        p.lStage = stage;
        byeName = p.name;
        advanced = 1;
        if (!Array.isArray(level.byes)) level.byes = [];
        level.byes.push({ playerId: plan.byeId, bracket: 'L', round: null, stage, at: now() });
      }
    }

    let created = 0;
    for (const item of plan.pairs) {
      const p1 = item.p1, p2 = item.p2;
      if (!p1 || !p2) continue;
      level.pendingMatches.push({
        id: uid(), createdAt: now(), bracket: 'L', stage, p1, p2, tableNo: null,
        rematch: item.count > 0,
        rematchCount: item.count || 0,
      });
      created += 1;
    }
    return {
      created, byeName, advanced, bracket: 'L', stage,
      rematchPairs: plan.rematchPairs,
    };
  }

  /*
   * options.force：手动修改桌数上限时使用——调用方已二次确认，
   * 可以把多余桌子上的对阵退回候场队列。
   *
   * 自动缩桌（默认）只移除队尾空闲桌：正在比赛的桌子绝不因为存活人数
   * 变化被撤下或换桌号，保证结算一桌时另一桌的 matchId/选手/桌号不变。
   */
  W.adjustTablesToAutoCount = function adjustTablesToAutoCount(level, eventsOut, options) {
    const want = W.computeTableCount(level);
    const cur = level.tables.length;
    if (cur === want) return;
    if (cur > want) {
      /*
       * 缩桌时被撤掉的比赛回到候场队列末尾，绝不插到队首：
       * 队首正是界面已经展示给裁判的「下一组上场」。若插到队首，
       * 空出来的桌子会先打这场被撤回的比赛，和看板显示的对不上。
       * 这里只调整本地出场顺序，不改变双败赛制的任何对阵关系。
       */
      if (options && options.force) {
        for (let i = want; i < cur; i++) {
          const t = level.tables[i];
          if (t?.match) { t.match.tableNo = null; level.pendingMatches.push(t.match); }
        }
        level.tables = level.tables.slice(0, want);
      } else {
        while (level.tables.length > want) {
          const last = level.tables[level.tables.length - 1];
          if (last?.match) break; // 正在比赛的桌子不能因自动缩桌被撤下
          level.tables.pop();
        }
        if (level.tables.length === cur) return;
      }
      if (eventsOut) eventsOut.push({ type: 'tableAdjusted', count: level.tables.length });
      return;
    }
    for (let i = cur; i < want; i++) {
      level.tables.push({ tableNo: i + 1, match: null, undo: [] });
    }
    if (eventsOut) eventsOut.push({ type: 'tableAdjusted', count: want });
  };

  /*
   * 下一场可上场对阵的选择规则（与 generateMatchesIfNeeded 共用波次顺序）：
   * - 只考虑双方未被任何桌子占用的比赛；
   * - 败者组波次进行中时，只安排已就绪的 L，绝不插入下一波 W；
   * - 否则先安排 W，再安排已就绪的 L；
   * - 同一优先级内保持 pendingMatches 原顺序，不重排数组、不重写历史。
   * 返回索引，-1 表示当前没有可上场的比赛。
   *
   * 闸门未满足的 L 永远不进入兜底；W 也不会在 L 波次中途抢占空桌。
   * 两种组别因此不会同时出现在桌上，S1 也就不可能与 W2 并行。
   */
  W.selectNextPendingIndex = function selectNextPendingIndex(level, inUse, blocked) {
    const picked = pickNextPending(level, inUse, blocked);
    // waiting 表示双方被占用（本级别桌上或跨级别），不能上桌；
    // fillTables 只接收真正可安排的场次。
    return picked && !picked.waiting ? picked.index : -1;
  };

  /*
   * blocked 可选：跨级别占用表。不传时与原来的单级别排桌完全一致。
   * 这里只“挑哪一场上桌”，不重排 pendingMatches、不改波次与桌数逻辑。
   */
  W.fillTables = function fillTables(level, blocked) {
    /*
     * 先按“每桌下一场”的计划排桌：某桌空出来后，优先接上它已经展示的
     * 那一场（nextTableNo），而不是机械地抢队列第一场。这样裁判看到
     * “桌子 #2 的下一场是 A vs B”，桌子 #2 结束后就一定是 A vs B 上场。
     * 预约失效（选手被占用/晋级条件变化）时再退回全局队列顺序。
     */
    const plan = computeTableUpcoming(level, blocked);
    const emptyTables = plan.tables.filter((t) => !t.match);
    for (const t of emptyTables) {
      let m = null;
      const preferred = plan.assigned.get(t.tableNo);
      if (preferred) {
        const idx = level.pendingMatches.findIndex((x) => x.id === preferred.id);
        if (idx !== -1) m = level.pendingMatches.splice(idx, 1)[0];
      }
      if (!m) {
        const inUse = playersOnTables(level);
        const idx = W.selectNextPendingIndex(level, inUse, blocked);
        if (idx === -1) continue;
        m = level.pendingMatches.splice(idx, 1)[0];
      }
      m.tableNo = t.tableNo;
      m.nextTableNo = null;
      t.match = m;
    }
    // 排桌后刷新每桌的下一场预约，供界面渲染与下一次排桌共用。
    assignUpcoming(level, blocked);
  };

  /* ---- 快照 / 撤销 ---- */
  W.pushUndoSnapshot = function pushUndoSnapshot(level, scope) {
    level.undoStack.push({
      id: uid(), at: now(), scope,
      snapshot: deepClone({
        players: level.players, pendingMatches: level.pendingMatches,
        tables: level.tables, history: level.history,
        finished: level.finished, grandFinal: level.grandFinal, banners: level.banners,
        wRound: level.wRound,
        // 轮空记录随比赛进度一起回滚；抽签编号只在开赛时生成，也一并保存。
        drawOrder: level.drawOrder, byes: level.byes,
      }),
    });
    if (level.undoStack.length > 60) level.undoStack.shift();
  };

  function restoreSnapshot(level, snap) {
    level.players = snap.players; level.pendingMatches = snap.pendingMatches;
    level.tables = snap.tables; level.history = snap.history;
    level.finished = snap.finished; level.grandFinal = snap.grandFinal; level.banners = snap.banners;
    if (typeof snap.wRound === 'number') level.wRound = snap.wRound;
    // 旧快照可能没有这两个字段：保留当前值，避免撤销把编号/轮空清空。
    if (Array.isArray(snap.drawOrder)) level.drawOrder = snap.drawOrder;
    if (Array.isArray(snap.byes)) level.byes = snap.byes;
    // 旧快照没有 lStage 时从 dropRound 恢复，避免撤销后阶段闸门失去依据
    for (const p of Object.values(level.players || {})) {
      if (!Number.isFinite(p.lStage)) {
        p.lStage = Math.max(0, (p.dropRound || 1) - 1);
      }
    }
  }

  /*
   * 预检：撤回某桌最近一场时，会连带回退多少场“之后在其他桌录入”的结果。
   * 快照是整级别快照，若该桌结算后其他桌又录过结果，撤回会把它们一起恢复。
   * 只读，不修改任何状态；供界面在撤回前给出明确提示。
   */
  W.tableUndoWouldRevert = function tableUndoWouldRevert(level, tableNo) {
    if (!level || !Array.isArray(level.undoStack) || !Array.isArray(level.history)) return 0;
    const scope = `table:${tableNo}`;
    for (let i = level.undoStack.length - 1; i >= 0; i--) {
      const u = level.undoStack[i];
      if (!u || u.scope !== scope) continue;
      const snapLen = u.snapshot && Array.isArray(u.snapshot.history)
        ? u.snapshot.history.length : 0;
      return Math.max(0, level.history.length - snapLen - 1);
    }
    return 0;
  };

  W.undoLast = function undoLast(level, scope) {
    for (let i = level.undoStack.length - 1; i >= 0; i--) {
      const u = level.undoStack[i];
      if (u.scope !== scope) continue;
      level.undoStack.splice(i, 1);
      restoreSnapshot(level, u.snapshot);
      return scope === 'global' ? '已撤销最近一场比赛' : '已撤销本桌最近一场比赛';
    }
    return null;
  };

  /* ---- 比赛结算 ---- */
  /*
   * 结算一场比赛。推荐调用：resolveMatch(level, tableNo, winnerId, matchId)。
   *
   * matchId 是按钮渲染时绑定的稳定比赛身份：
   * - 传了 matchId：按 matchId 在桌上定位那一场，找不到（已结算/已撤下）
   *   就直接拒绝，绝不让“重复点击/陈旧按钮”去结算已经换上桌的下一场；
   * - 不传 matchId：保持旧调用兼容，只按桌号定位；
   * - winnerId 必须来自该场双方，否则拒绝。任何拒绝都不写历史、不改选手。
   */
  W.resolveMatch = function resolveMatch(level, tableNo, winnerId, matchId) {
    const events = [];
    if (!level || !Array.isArray(level.tables)) return events;
    let table = level.tables.find((t) => t.tableNo === tableNo) || null;
    if (matchId != null) {
      const byId = level.tables.find((t) => t.match && String(t.match.id) === String(matchId));
      if (!byId) return events;
      table = byId;
    }
    if (!table?.match) return events;
    const match = table.match;
    if (matchId != null && String(match.id) !== String(matchId)) return events;
    if (winnerId !== match.p1 && winnerId !== match.p2) return events;
    const loserId = match.p1 === winnerId ? match.p2 : match.p1;
    const w = hasOwn(level.players, winnerId) ? level.players[winnerId] : null;
    const l = hasOwn(level.players, loserId) ? level.players[loserId] : null;
    if (!w || !l) return events;
    // 按 matchId 定位时以实际所在桌子为准：历史桌号与“本桌撤回”作用域必须一致。
    const resolvedTableNo = table.tableNo;
    W.pushUndoSnapshot(level, `table:${resolvedTableNo}`);
    W.pushUndoSnapshot(level, 'global');
    level.history.push({
      id: uid(), at: now(), tableNo: resolvedTableNo, bracket: match.bracket,
      p1: match.p1, p2: match.p2, winnerId, loserId,
      round: match.bracket === 'W' && Number.isFinite(match.round) ? match.round : null,
      stage: match.bracket === 'L' ? loserStageOf(level, match) : null,
    });
    if (match.bracket === 'W') {
      // 落入败者组：dropRound=r 表示下一场 L 属于第 r 阶段（W1 负者进 L1，
      // W2 负者进 L2），lStage 记录已经完成的阶段数。
      const round = Number.isFinite(match.round) ? match.round : (level.wRound || 1);
      l.dropRound = round;
      l.lStage = Math.max(0, round - 1);
      l.losses += 1;
      if (l.losses >= 2) W.eliminate(level, l.id); else l.bracket = 'L';
    }
    else if (match.bracket === 'L') {
      const stage = loserStageOf(level, match);
      w.lStage = Math.max(w.lStage || 0, stage);
      l.lStage = Math.max(l.lStage || 0, stage);
      l.losses += 1;
      if (l.losses >= 2) W.eliminate(level, l.id);
    }
    cleanupPendingMatches(level);
    table.match = null;
    const stageEvt = maybeStageEvent(level);
    if (stageEvt) events.push(stageEvt);
    events.push({ type: 'matchResolved' });
    return events;
  };

  function cleanupPendingMatches(level) {
    const alive = new Set(W.alivePlayers(level).map((p) => p.id));
    level.pendingMatches = level.pendingMatches.filter((m) => alive.has(m.p1) && alive.has(m.p2));
    for (const t of level.tables) { if (!t.match) continue; if (!alive.has(t.match.p1) || !alive.has(t.match.p2)) t.match = null; }
  }

  W.eliminate = function eliminate(level, playerId) {
    const p = hasOwn(level.players, playerId) ? level.players[playerId] : null;
    if (!p || p.eliminatedAt) return;
    // 由 state 统一打上淘汰序号：同一毫秒内连续淘汰时名次仍然确定
    W.markEliminated(level, p);
  };

  // M2: 也处理 0 存活的情况
  W.finalizeIfDone = function finalizeIfDone(level) {
    if (!level.started) return;
    const gf = level.grandFinal;
    if (gf && !gf.completed) {
      const p1Alive = isPlayerAlive(level, gf.p1);
      const p2Alive = isPlayerAlive(level, gf.p2);
      if (!p1Alive && !p2Alive) {
        // 双方都无法继续：不猜测冠军，保留为需要人工处理的未决状态。
        gf.needsManual = true;
        level.finished = false;
        return;
      }
      if (p1Alive !== p2Alive) {
        W.resolveGrandFinalWithdrawal(level, p1Alive ? gf.p2 : gf.p1);
        return;
      }
    }
    if (gf?.completed || W.alivePlayers(level).length <= 1) level.finished = true;
  };

  function maybeStageEvent(level) {
    const alive = W.alivePlayers(level).length;
    if (!level.banners.top8Shown && alive <= 8) { level.banners.top8Shown = true; return { type: 'stage', stage: 'top8' }; }
    // M3: 变量名修正
    if (!level.banners.top3Shown && alive <= 3) { level.banners.top3Shown = true; return { type: 'stage', stage: 'top3' }; }
    return null;
  }

  /* ---- 总决赛 ---- */
  W.setupGrandFinal = function setupGrandFinal(level, wId, lId) {
    level.banners.gfShown = true;
    level.grandFinal = {
      p1: wId, p2: lId, wins1: 0, wins2: 0,
      completed: false, winnerId: null, runnerUpId: null,
      endReason: null, needsManual: false,
    };
  };

  /*
   * 总决赛期间退赛：另一名决赛选手直接夺冠，退赛者记为亚军。
   * 用 endReason 明确记录“因退赛结束”，不伪造 BO3 局分。
   * 若双方都已无法继续，保留 needsManual，交由人工处理。
   */
  W.resolveGrandFinalWithdrawal = function resolveGrandFinalWithdrawal(level, playerId) {
    const gf = level.grandFinal;
    if (!gf || gf.completed) return null;
    if (playerId !== gf.p1 && playerId !== gf.p2) return null;
    const p1Alive = isPlayerAlive(level, gf.p1);
    const p2Alive = isPlayerAlive(level, gf.p2);
    if (p1Alive && p2Alive) return null;
    if (!p1Alive && !p2Alive) {
      gf.needsManual = true;
      level.finished = false;
      return { type: 'gfUnresolved' };
    }
    const winnerId = p1Alive ? gf.p1 : gf.p2;
    const runnerUpId = p1Alive ? gf.p2 : gf.p1;
    finishGrandFinal(level, winnerId, runnerUpId, 'withdrawal');
    return { type: 'gfComplete', winnerId, runnerUpId, reason: 'withdrawal' };
  };

  W.recordGrandFinalWin = function recordGrandFinalWin(level, which) {
    const gf = level.grandFinal;
    if (!gf || gf.completed || level.finished) return null;
    if (which !== 1 && which !== 2) return null;
    // 已经退赛/淘汰的决赛选手不能再录入结果。
    if (!isPlayerAlive(level, gf.p1) || !isPlayerAlive(level, gf.p2)) return null;
    W.pushUndoSnapshot(level, 'global');
    if (which === 1) gf.wins1 += 1; else gf.wins2 += 1;
    if (gf.wins1 >= 2) { finishGrandFinal(level, gf.p1, gf.p2); return { type: 'gfComplete', winnerId: gf.p1, runnerUpId: gf.p2 }; }
    if (gf.wins2 >= 2) { finishGrandFinal(level, gf.p2, gf.p1); return { type: 'gfComplete', winnerId: gf.p2, runnerUpId: gf.p1 }; }
    return { type: 'gfPoint' };
  };

  // N3: 总决赛撤回上一局
  W.undoGrandFinalPoint = function undoGrandFinalPoint(level) {
    const gf = level.grandFinal;
    if (!gf || gf.completed || level.finished) return null;
    if (!isPlayerAlive(level, gf.p1) || !isPlayerAlive(level, gf.p2)) return null;
    // 找到最近一次 grandFinal 相关的快照
    for (let i = level.undoStack.length - 1; i >= 0; i--) {
      const u = level.undoStack[i];
      if (u.scope === 'global') {
        // 查快照中 grandFinal 的分数：如果比当前少，就恢复
        const snap = u.snapshot;
        if (snap.grandFinal && !snap.grandFinal.completed) {
          const oldWins1 = snap.grandFinal.wins1 || 0;
          const oldWins2 = snap.grandFinal.wins2 || 0;
          if (oldWins1 < gf.wins1 || oldWins2 < gf.wins2) {
            level.undoStack.splice(i, 1);
            restoreSnapshot(level, snap);
            return '已撤销总决赛上一局';
          }
        }
      }
    }
    return null;
  };

  function finishGrandFinal(level, winnerId, runnerUpId, reason) {
    level.grandFinal.completed = true;
    level.grandFinal.winnerId = winnerId;
    level.grandFinal.runnerUpId = runnerUpId;
    level.grandFinal.endReason = reason === 'withdrawal' ? 'withdrawal' : 'normal';
    level.grandFinal.needsManual = false;
    const r = hasOwn(level.players, runnerUpId) ? level.players[runnerUpId] : null;
    if (r) { r.losses = 2; W.eliminate(level, r.id); }
    level.finished = true;
  }

  /* ---- 开始比赛 ---- */
  W.startLevel = function startLevel(level, options) {
    const events = [];
    if (Object.keys(level.players).length < 2) return events;
    level.started = true; level.finished = false;
    // 首轮固定为 W 第 1 轮；后续每批胜者组比赛轮次递增
    level.wRound = 1;
    // M3: banner 变量名统一
    level.banners = { top8Shown: false, top3Shown: false, gfShown: false };
    level.pendingMatches = []; level.history = []; level.undoStack = []; level.grandFinal = null;
    level.byes = [];
    for (const p of Object.values(level.players)) {
      p.losses = 0; p.eliminatedAt = null; p.eliminatedSeq = null; p.dropRound = null;
      p.lStage = 0; p.placement = null; p.bracket = 'W';
      if (!p.pinyin) p.pinyin = W.getPinyin(p.name);
    }
    // options.maxTables 只限制本次开赛的实际桌数（多级别固定 1 桌），
    // 不改 level.maxTables，回到单级别后仍按原设置恢复。
    const want = W.computeTableCount(level, options && options.maxTables);
    level.tables = [];
    for (let i = 0; i < want; i++) level.tables.push({ tableNo: i + 1, match: null, undo: [] });
    /*
     * 抽签编号：开赛时按现有随机规则对本级别选手做一次独立抽签。
     * - 抽签结果同时决定首轮对阵顺序与 1..N 固定编号；
     * - playerOrder 保持原顺序，不因本次抽签被改写；
     * - 编号在刷新、打开赛情、撤销比赛后都不重新随机。
     */
    const seeds = [];
    const seedSeen = new Set();
    for (const id of Array.isArray(level.playerOrder) ? level.playerOrder : []) {
      if (hasOwn(level.players, id) && !seedSeen.has(id)) { seedSeen.add(id); seeds.push(id); }
    }
    for (const id of Object.keys(level.players)) {
      if (!seedSeen.has(id)) { seedSeen.add(id); seeds.push(id); }
    }
    const firstRound = shuffle(seeds);
    level.drawOrder = firstRound.slice();
    if (firstRound.length % 2 === 1) {
      // 轮空位固定在抽签后的最后一个编号，保证 1/2、3/4… 两两相邻；
      // 谁轮空仍由本次随机抽签决定，不按报名顺序内定。
      const byeId = firstRound.pop();
      const p = hasOwn(level.players, byeId) ? level.players[byeId] : null;
      if (p) {
        events.push({ type: 'bye', name: p.name });
        level.byes.push({ playerId: byeId, bracket: 'W', round: 1, stage: null, at: now() });
      }
    }
    for (let i = 0; i < firstRound.length; i += 2) {
      level.pendingMatches.push({ id: uid(), createdAt: now(), bracket: 'W', round: 1, p1: firstRound[i], p2: firstRound[i + 1], tableNo: null });
    }
    // options.blocked：多级别开赛时传入同赛事其他级别的占用表，
    // 避免开赛瞬间就把同一名选手同时排到两张桌子。不传时行为不变。
    W.fillTables(level, options && options.blocked);
    events.push({ type: 'started' });
    return events;
  };

  // C1 helper: 安全的桌子缩减——把比赛收回到 pendingMatches（保持队列顺序）
  W.safelyReduceTables = function safelyReduceTables(level, targetCount) {
    const cur = level.tables.length;
    if (cur <= targetCount) return;
    for (let i = targetCount; i < cur; i++) {
      const t = level.tables[i];
      // 追加到队尾，避免被撤回的比赛插队到界面已展示的「下一组」之前
      if (t?.match) { t.match.tableNo = null; level.pendingMatches.push(t.match); }
    }
    level.tables = level.tables.slice(0, targetCount);
  };

  window.WACAA = W;
})();
