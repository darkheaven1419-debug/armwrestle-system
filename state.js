/* state.js — 状态管理与自动备份 */
(() => {
  'use strict';
  const W = window.WACAA || {};
  const { uid, now, clampInt, getPinyin, safeJsonParse, deepClone, normalizeNameKey, truncateName, shuffle, hasOwn } = W;

  const STORAGE_KEY = 'wacaa_armwrestle_v1';
  const BACKUP_KEY = 'wacaa_armwrestle_backup';
  const MAX_BACKUPS = 3;
  // M4: 导出供 UI 层使用
  W.STORAGE_KEY = STORAGE_KEY;
  W.BACKUP_KEY = BACKUP_KEY;

  W.state = { version: 1, tournaments: [], ui: { route: { name: 'home' } } };

  /* 真正清空：主数据与自动备份一起删，否则下次启动会从备份“复活” */
  W.clearAllData = function clearAllData() {
    let ok = true;
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { ok = false; }
    try { localStorage.removeItem(BACKUP_KEY); } catch (e) { ok = false; }
    return ok;
  };

  /* ---- 初始化 ---- */
  W.loadState = function loadState() {
    const reset = new URLSearchParams(location.search).get('reset');
    if (reset === '1') {
      W.clearAllData();
      history.replaceState(null, '', location.pathname);
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? safeJsonParse(raw) : null;
    if (parsed && parsed.version === 1 && parsed.tournaments && parsed.ui) return parsed;
    const backups = loadBackups();
    if (backups.length > 0) return backups[0];
    return { version: 1, tournaments: [], ui: { route: { name: 'home' } } };
  };

  // M9: 安全保存，quota 满了给提示
  W.saveState = function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(W.state));
    } catch (e) {
      if (W.toast) W.toast('保存失败：存储空间已满，请导出数据后清理旧数据');
    }
  };

  function loadBackups() {
    const raw = localStorage.getItem(BACKUP_KEY);
    return raw ? safeJsonParse(raw) || [] : [];
  }

  /* 备份里不存撤销栈（方案 A）：撤销栈在快照中占绝大部分体积，而备份只用于恢复赛事数据 */
  function stateForBackup() {
    const copy = deepClone(W.state);
    for (const t of copy.tournaments || []) {
      for (const l of t.levels || []) l.undoStack = [];
    }
    return copy;
  }

  W.backupState = function backupState() {
    const snapshot = stateForBackup();
    try {
      const backups = loadBackups();
      backups.unshift(snapshot);
      if (backups.length > MAX_BACKUPS) backups.length = MAX_BACKUPS;
      localStorage.setItem(BACKUP_KEY, JSON.stringify(backups));
    } catch (e) {
      // 空间不足时退化为只保留最近 1 份，绝不让异常冒到调用方
      try {
        localStorage.setItem(BACKUP_KEY, JSON.stringify([snapshot]));
        if (W.toast) W.toast('存储空间紧张：自动备份已只保留最近 1 份');
      } catch (e2) {
        if (W.toast) W.toast('自动备份失败：存储空间不足，请立即导出数据');
      }
    }
  };

  /* ---- 工厂函数 ---- */
  W.createTournament = function createTournament(name) {
    return { id: uid(), name: truncateName(name || '新建比赛', 50) || '新建比赛', createdAt: now(), levels: [] };
  };

  W.createLevel = function createLevel(opts) {
    opts = opts || {};
    return {
      id: uid(), name: truncateName(opts.name || '未命名级别', 40) || '未命名级别',
      createdAt: now(), maxTables: clampInt(opts.maxTables ?? 1, 1, 3),
      // 添加选手后自动打乱种子顺序（默认开启，可随时关闭）
      autoShuffle: opts.autoShuffle === undefined ? true : !!opts.autoShuffle,
      started: false, finished: false, players: {}, playerOrder: [],
      // 开赛时确定的 1..N 抽签编号顺序（只用于赛情展示，不参与调度）；
      // playerOrder 保存当前报名顺序（若开启自动打乱，则为打乱后的顺序），
      // 开赛抽签只写入 drawOrder，不改写 playerOrder。
      drawOrder: [],
      // 轮空记录：轮空不生成比赛、不增加负场，只记录“从哪一轮/阶段晋级”。
      byes: [],
      // 当前胜者组轮次（首轮为 1）；与败者组 stage 一起构成阶段闸门
      wRound: 0,
      pendingMatches: [], tables: [], history: [], undoStack: [],
      banners: { top8Shown: false, top3Shown: false, gfShown: false }, grandFinal: null,
    };
  };

  W.createPlayer = function createPlayer(name) {
    const clean = truncateName(W.cleanPlayerName(name), 30);
    return {
      id: uid(), name: clean, pinyin: getPinyin(clean), losses: 0,
      eliminatedAt: null, eliminatedSeq: null, dropRound: null, lStage: 0, placement: null, bracket: 'W',
    };
  };

  /*
   * 同级别姓名是否已被占用。excludeId 用于改名：允许保持自己原来的姓名。
   * 比较键做 NFC / 空白折叠 / 大小写归一；不删姓名内部的正常字符或标点。
   */
  W.playerNameTaken = function playerNameTaken(level, rawName, excludeId) {
    const key = W.normalizeNameKey(rawName);
    if (!key || !level || !level.players) return false;
    for (const p of Object.values(level.players)) {
      if (!p || p.id === excludeId) continue;
      if (W.normalizeNameKey(p.name) === key) return true;
    }
    return false;
  };

  /*
   * 单条添加选手：同级别重复姓名直接拒绝，不创建对象、不改原选手、不生成新 ID。
   * 返回 { ok, player?, name?, reason? }。
   */
  W.addPlayer = function addPlayer(level, rawName) {
    if (!level || !level.players) return { ok: false, reason: 'invalid' };
    const cleaned = W.cleanPlayerName(rawName);
    const display = truncateName(cleaned, 30);
    if (!display) return { ok: false, reason: 'empty', name: '' };
    if (W.playerNameTaken(level, display)) {
      return { ok: false, reason: 'duplicate', name: display };
    }
    const p = W.createPlayer(display);
    level.players[p.id] = p;
    if (!Array.isArray(level.playerOrder)) level.playerOrder = [];
    level.playerOrder.push(p.id);
    return { ok: true, player: p, name: p.name };
  };

  /*
   * 改名也遵守同级别查重：不能把选手改成另一个已存在的姓名；允许改成自己。
   * 返回 { ok, player?, name?, reason? }。
   */
  W.renamePlayer = function renamePlayer(level, playerId, rawName) {
    const p = level && level.players && hasOwn(level.players, playerId) ? level.players[playerId] : null;
    if (!p) return { ok: false, reason: 'missing' };
    const cleaned = W.cleanPlayerName(rawName);
    const display = truncateName(cleaned, 30);
    if (!display) return { ok: false, reason: 'empty', name: '' };
    if (W.playerNameTaken(level, display, playerId)) {
      return { ok: false, reason: 'duplicate', name: display };
    }
    if (p.name !== display) {
      p.name = display;
      p.pinyin = getPinyin(display);
    }
    return { ok: true, player: p, name: p.name };
  };

  /* ---- 查询辅助 ---- */
  // M8: 同时检查 eliminatedAt
  W.alivePlayers = (level) => Object.values(level.players).filter((p) => p.losses < 2 && !p.eliminatedAt);
  W.bracketPlayers = (level, bracket) => W.alivePlayers(level).filter((p) => p.bracket === bracket);

  W.computeTableCount = function computeTableCount(level, cap) {
    const alive = W.alivePlayers(level).length;
    let want = 1;
    if (alive <= 8) want = 1; else if (alive <= 16) want = 2; else want = 3;
    // cap 只约束本次计算（多级别固定 1 桌），不修改 level.maxTables。
    const limit = cap == null ? level.maxTables : clampInt(cap, 1, 3);
    return Math.min(limit, want);
  };

  W.getLevel = function getLevel(tournamentId, levelId) {
    const tournament = W.state.tournaments.find((x) => x.id === tournamentId);
    const level = tournament?.levels.find((l) => l.id === levelId);
    return { tournament, level };
  };

  /* 已记录在历史里的负场数；退赛会直接补到 2 负但不产生历史记录 */
  W.recordedLosses = function recordedLosses(level, playerId) {
    return level.history.filter((h) => h.loserId === playerId).length;
  };

  /* 是否是“退赛”而不是正常输满两场（总决赛负者也会被补到 2 负，不算退赛） */
  W.isWithdrawn = function isWithdrawn(level, p) {
    if (!p || !p.eliminatedAt) return false;
    const gf = level.grandFinal;
    if (gf && (p.id === gf.p1 || p.id === gf.p2)) {
      // 正常总决赛负者被补到 2 负，不算退赛；只有明确以退赛结束的总决赛，
      // 其亚军才是退赛者。
      return gf.endReason === 'withdrawal' && p.id === gf.runnerUpId;
    }
    return W.recordedLosses(level, p.id) < p.losses;
  };

  // N5: 允许在比赛开始后移除选手（因伤退赛等）；退赛可被“全局撤回”撤销
  W.withdrawPlayer = function withdrawPlayer(level, playerId) {
    const p = hasOwn(level.players, playerId) ? level.players[playerId] : null;
    if (!p || p.losses >= 2) return false;
    if (W.pushUndoSnapshot) W.pushUndoSnapshot(level, 'global');
    p.losses = 2;
    W.markEliminated(level, p);
    // 清理该选手在队列和桌子上的所有比赛
    const alive = new Set(W.alivePlayers(level).map((x) => x.id));
    level.pendingMatches = level.pendingMatches.filter((m) => alive.has(m.p1) && alive.has(m.p2));
    for (const t of level.tables) {
      if (!t.match) continue;
      if (!alive.has(t.match.p1) || !alive.has(t.match.p2)) t.match = null;
    }
    // 若退赛发生在总决赛期间，立即按“另一名决赛选手夺冠”收尾，
    // 不能留下一个还能继续录局分的未完成总决赛。
    if (W.resolveGrandFinalWithdrawal) W.resolveGrandFinalWithdrawal(level, playerId);
    return true;
  };

  /*
   * 记录淘汰顺序。名次以淘汰序号为准，而不是毫秒时间戳：
   * 快速连续结算（或自动化测试）时，多人可能拿到同一个 Date.now()，
   * 只按时间排序会让同毫秒淘汰者的名次变成未定义顺序。序号在级别内单调递增。
   */
  W.markEliminated = function markEliminated(level, p) {
    if (!p) return;
    if (!p.eliminatedAt) p.eliminatedAt = now();
    if (typeof p.eliminatedSeq === 'number' && Number.isFinite(p.eliminatedSeq)) return;
    let maxSeq = 0;
    for (const x of Object.values(level.players || {})) {
      const s = x && x.eliminatedSeq;
      if (typeof s === 'number' && Number.isFinite(s) && s > maxSeq) maxSeq = s;
    }
    p.eliminatedSeq = maxSeq + 1;
  };

  /* ---- 排名计算 ---- */
  W.computePlacements = function computePlacements(level) {
    const ps = Object.values(level.players);
    const total = ps.length;
    for (const p of ps) p.placement = null;
    const seqOf = (p) => (typeof p.eliminatedSeq === 'number' && Number.isFinite(p.eliminatedSeq) ? p.eliminatedSeq : null);
    const eliminated = ps.filter((p) => p.eliminatedAt).sort((a, b) => {
      const sa = seqOf(a), sb = seqOf(b);
      if (sa != null && sb != null) return sa - sb;
      // 只有旧数据才会缺序号（加载时会补齐），时间戳兜底保持原行为
      if (sa != null) return -1;
      if (sb != null) return 1;
      return a.eliminatedAt - b.eliminatedAt;
    });
    eliminated.forEach((p, idx) => { p.placement = total - idx; });
    if (level.finished) {
      const gf = level.grandFinal;
      if (gf?.completed && gf.winnerId && hasOwn(level.players, gf.winnerId)) {
        // 只认 players 的自有键：即使导入数据里 winnerId 是 __proto__，
        // 也不会把 placement 写到 Object.prototype 上。
        level.players[gf.winnerId].placement = 1;
      } else {
        const alive = ps.filter((p) => !p.eliminatedAt);
        if (alive.length === 1) alive[0].placement = 1;
      }
    }
    /*
     * 双方决赛选手都已无法继续时，淘汰序号会把“最后被淘汰者”顶到第 1 名，
     * 相当于猜了一个冠军。人工处理状态下必须把这两个名次留空。
     */
    const gf = level.grandFinal;
    if (gf && gf.needsManual) {
      for (const id of [gf.p1, gf.p2]) {
        if (hasOwn(level.players, id)) level.players[id].placement = null;
      }
    }
  };

  /*
   * 名次展示用的中文序数。名次本身只来自上面的 computePlacements，
   * 这里只负责把 1/2/3 与 4 之后的数字翻译成界面文案。
   */
  const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const CN_UNITS = ['', '十', '百', '千'];
  function chineseNumeral(n) {
    const digits = String(n).split('').map(Number);
    let out = '';
    let pendingZero = false;
    for (let i = 0; i < digits.length; i++) {
      const d = digits[i];
      if (d === 0) {
        if (out) pendingZero = true;
        continue;
      }
      if (pendingZero) { out += '零'; pendingZero = false; }
      out += CN_DIGITS[d] + CN_UNITS[digits.length - i - 1];
    }
    return out.replace(/^一十/, '十');
  }

  W.rankingLabel = function rankingLabel(place) {
    const n = Number(place);
    if (!Number.isInteger(n) || n < 1) return '未决出';
    if (n === 1) return '🥇 冠军';
    if (n === 2) return '🥈 亚军';
    if (n === 3) return '🥉 季军';
    // 当前参赛人数上限远低于一万；超出时仍给出可读文案，绝不返回 undefined。
    if (n >= 10000) return `第${n}名`;
    return `第${chineseNumeral(n)}名`;
  };

  /*
   * 完整名次表：每个名次位置都先占位。
   * - 只有 computePlacements 已写入 placement 的选手才算“已确定”；
   * - 存活选手没有 placement，因此不会被当成临时名次显示；
   * - 行数始终等于当前参赛人数，未决出的位置保留为空位。
   */
  W.getRankingView = function getRankingView(level) {
    if (!level || !level.players) return [];
    W.computePlacements(level);
    const players = Object.values(level.players);
    const total = players.length;
    const byPlace = new Map();
    for (const p of players) {
      if (Number.isInteger(p.placement) && p.placement >= 1 && p.placement <= total) {
        byPlace.set(p.placement, p);
      }
    }
    const rows = [];
    for (let place = 1; place <= total; place++) {
      const p = byPlace.get(place);
      rows.push({
        place,
        label: W.rankingLabel(place),
        status: p ? 'decided' : 'pending',
        playerId: p ? p.id : null,
        name: p ? p.name : null,
        pinyin: p ? (p.pinyin || '') : '',
        losses: p ? p.losses : null,
        withdrawn: p ? W.isWithdrawn(level, p) : false,
      });
    }
    return rows;
  };

  /* ---- 导入校验与归一化 ---- */
  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
  const MAX_TOURNAMENTS = 100;
  const MAX_LEVELS_PER_TOURNAMENT = 100;
  const MAX_PLAYERS_PER_LEVEL = 512;
  const MAX_UNDO_SNAPSHOTS = 60;

  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const numOr = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
  const boolOr = (x, d) => (typeof x === 'boolean' ? x : d);
  const isSafeId = (x) => typeof x === 'string' && ID_RE.test(x) && !RESERVED_IDS.has(x);

  function normalizeTournament(raw, warnings) {
    if (!isObj(raw)) { warnings.push('丢弃了一场损坏的比赛'); return null; }
    const rawLevels = Array.isArray(raw.levels) ? raw.levels : [];
    if (!Array.isArray(raw.levels)) warnings.push('有一场比赛的级别列表缺失，已按空处理');
    const levels = [];
    for (const rl of rawLevels.slice(0, MAX_LEVELS_PER_TOURNAMENT)) {
      const l = normalizeLevel(rl, warnings);
      if (l) levels.push(l);
    }
    if (rawLevels.length > MAX_LEVELS_PER_TOURNAMENT) warnings.push(`级别数超过上限（${MAX_LEVELS_PER_TOURNAMENT}），多余的已舍弃`);
    return {
      id: isSafeId(raw.id) ? raw.id : uid(),
      name: truncateName(String(raw.name || '未命名比赛'), 50) || '未命名比赛',
      createdAt: numOr(raw.createdAt, now()),
      levels,
    };
  }

  function normalizePlayer(id, raw, warnings) {
    const name = truncateName(String(raw.name || '').trim(), 30);
    if (!name) warnings.push('有一名选手缺少姓名，已命名为“未命名”');
    const bracket = raw.bracket === 'L' ? 'L' : 'W';
    return {
      id,
      name: name || '未命名',
      pinyin: typeof raw.pinyin === 'string' ? raw.pinyin : getPinyin(name || '未命名'),
      losses: clampInt(numOr(raw.losses, 0), 0, 2),
      eliminatedAt: numOr(raw.eliminatedAt, null),
      eliminatedSeq: typeof raw.eliminatedSeq === 'number' && Number.isFinite(raw.eliminatedSeq) ? raw.eliminatedSeq : null,
      dropRound: typeof raw.dropRound === 'number' && Number.isFinite(raw.dropRound) ? raw.dropRound : null,
      lStage: typeof raw.lStage === 'number' && Number.isFinite(raw.lStage) ? clampInt(raw.lStage, 0, 999) : null,
      placement: typeof raw.placement === 'number' && Number.isFinite(raw.placement) ? raw.placement : null,
      bracket,
    };
  }

  function normalizeMatch(raw, players) {
    if (!isObj(raw)) return null;
    // 危险保留键（__proto__/constructor/prototype）即使能通过原型链取到值，
    // 也不是真实选手；必须用自身属性检查，避免生成幽灵对局。
    if (!isSafeId(raw.p1) || !isSafeId(raw.p2) || raw.p1 === raw.p2) return null;
    if (!hasOwn(players, raw.p1) || !hasOwn(players, raw.p2)) return null;
    const bracket = raw.bracket === 'L' ? 'L' : 'W';
    return {
      id: isSafeId(raw.id) ? raw.id : uid(),
      createdAt: numOr(raw.createdAt, now()),
      bracket,
      p1: raw.p1,
      p2: raw.p2,
      tableNo: typeof raw.tableNo === 'number' ? raw.tableNo : null,
      // 每桌“下一场”预约：只影响排桌先后，不改变双败对阵关系；旧数据没有时视为未预约。
      nextTableNo: Number.isInteger(raw.nextTableNo) && raw.nextTableNo >= 1 && raw.nextTableNo <= 3
        ? raw.nextTableNo : null,
      // 败者组“无法完全避开历史对手”的标记；只做提示，不参与任何晋级计算。
      rematch: raw.rematch === true,
      rematchCount: Number.isInteger(raw.rematchCount) && raw.rematchCount > 0 ? raw.rematchCount : 0,
      round: bracket === 'W' && typeof raw.round === 'number' && Number.isFinite(raw.round) ? raw.round : null,
      stage: bracket === 'L' && typeof raw.stage === 'number' && Number.isFinite(raw.stage) ? raw.stage : null,
    };
  }

  function normalizeLevel(raw, warnings) {
    if (!isObj(raw)) { warnings.push('丢弃了一个损坏的级别'); return null; }
    const level = W.createLevel({ name: raw.name, maxTables: raw.maxTables });
    level.id = isSafeId(raw.id) ? raw.id : uid();
    level.createdAt = numOr(raw.createdAt, now());
    level.started = boolOr(raw.started, false);
    level.finished = boolOr(raw.finished, false);
    // 旧版导出没有 autoShuffle 字段：保持“默认开启”的既有行为
    level.autoShuffle = boolOr(raw.autoShuffle, true);
    level.banners = {
      top8Shown: !!raw.banners?.top8Shown,
      top3Shown: !!raw.banners?.top3Shown,
      gfShown: !!raw.banners?.gfShown,
    };

    const players = {};
    let skippedPlayers = 0;
    const rawPlayers = isObj(raw.players) ? raw.players : {};
    for (const [id, p] of Object.entries(rawPlayers)) {
      if (!isSafeId(id) || !isObj(p)) { skippedPlayers++; continue; }
      if (Object.keys(players).length >= MAX_PLAYERS_PER_LEVEL) { skippedPlayers++; continue; }
      players[id] = normalizePlayer(id, p, warnings);
    }
    if (skippedPlayers) warnings.push(`「${level.name}」有 ${skippedPlayers} 名选手数据无效，已跳过`);
    level.players = players;

    /*
     * 旧版导出没有淘汰序号：按原有的淘汰时间顺序补齐。
     * 这样同一毫秒内淘汰的选手也保持升级前的排列，之后的名次不再随机。
     */
    let maxSeq = 0;
    for (const p of Object.values(players)) {
      if (typeof p.eliminatedSeq === 'number' && p.eliminatedSeq > maxSeq) maxSeq = p.eliminatedSeq;
    }
    const missingSeq = Object.values(players)
      .filter((p) => p.eliminatedAt && typeof p.eliminatedSeq !== 'number')
      .sort((a, b) => a.eliminatedAt - b.eliminatedAt);
    for (const p of missingSeq) p.eliminatedSeq = ++maxSeq;

    const order = [];
    const seen = new Set();
    for (const id of Array.isArray(raw.playerOrder) ? raw.playerOrder : []) {
      if (hasOwn(players, id) && !seen.has(id)) { seen.add(id); order.push(id); }
    }
    for (const id of Object.keys(players)) if (!seen.has(id)) order.push(id);
    level.playerOrder = order;

    /*
     * 抽签编号（1..N）与报名顺序分离：
     * - 新数据保存了 drawOrder 时只保留有效且不重复的选手；
     * - 旧数据没有 drawOrder 时按报名顺序补齐，绝不重新随机，
     *   保证刷新/导入后编号与之前看到的一致。
     */
    const draw = [];
    const drawSeen = new Set();
    for (const id of Array.isArray(raw.drawOrder) ? raw.drawOrder : []) {
      if (hasOwn(players, id) && !drawSeen.has(id)) { drawSeen.add(id); draw.push(id); }
    }
    for (const id of order) {
      if (!drawSeen.has(id)) { drawSeen.add(id); draw.push(id); }
    }
    level.drawOrder = draw;

    /*
     * 轮空记录只做展示与撤销恢复，不参与调度。
     * 旧数据没有该字段时保持空数组；不把普通胜场伪造成轮空。
     */
    level.byes = (Array.isArray(raw.byes) ? raw.byes : [])
      .filter((b) => isObj(b) && isSafeId(b.playerId) && hasOwn(players, b.playerId))
      .slice(0, MAX_PLAYERS_PER_LEVEL * 2)
      .map((b) => ({
        playerId: b.playerId,
        bracket: b.bracket === 'L' ? 'L' : 'W',
        round: b.bracket !== 'L' && Number.isFinite(b.round) ? Math.max(1, Math.floor(b.round)) : null,
        stage: b.bracket === 'L' && Number.isFinite(b.stage) ? Math.max(1, Math.floor(b.stage)) : null,
        at: numOr(b.at, now()),
      }));

    const rawTables = Array.isArray(raw.tables) ? raw.tables.slice(0, 3) : [];
    let badTableMatches = 0;
    level.tables = rawTables.map((rt, i) => {
      const match = normalizeMatch(rt?.match, players);
      if (rt?.match && !match) badTableMatches++;
      return {
        tableNo: i + 1,
        match,
        undo: Array.isArray(rt?.undo) ? rt.undo.filter((u) => isObj(u)) : [],
      };
    });
    if (badTableMatches) warnings.push(`「${level.name}」有 ${badTableMatches} 桌对阵无效，已清空`);

    const rawPending = Array.isArray(raw.pendingMatches) ? raw.pendingMatches : [];
    level.pendingMatches = rawPending.map((m) => normalizeMatch(m, players)).filter(Boolean);
    if (level.pendingMatches.length !== rawPending.length) {
      warnings.push(`「${level.name}」有 ${rawPending.length - level.pendingMatches.length} 场待赛对阵无效，已移除`);
    }

    /*
     * 事件历史先归一化，下面的败者组进度迁移要用它恢复已完成阶段。
     * round/stage 是新增元数据；旧历史缺失时保留 null，不伪造轮次。
     */
    level.history = (Array.isArray(raw.history) ? raw.history : [])
      .filter((h) => isObj(h)
        && isSafeId(h.p1) && isSafeId(h.p2) && isSafeId(h.winnerId) && isSafeId(h.loserId)
        && hasOwn(players, h.p1) && hasOwn(players, h.p2)
        && hasOwn(players, h.winnerId) && hasOwn(players, h.loserId))
      .map((h) => ({
        id: isSafeId(h.id) ? h.id : uid(),
        at: numOr(h.at, now()),
        tableNo: numOr(h.tableNo, null),
        bracket: h.bracket === 'L' ? 'L' : 'W',
        p1: h.p1, p2: h.p2, winnerId: h.winnerId, loserId: h.loserId,
        round: h.bracket !== 'L' && Number.isFinite(h.round) ? Math.floor(h.round) : null,
        stage: h.bracket === 'L' && Number.isFinite(h.stage) ? Math.max(1, Math.floor(h.stage)) : null,
      }));

    /*
     * 阶段元数据迁移（波次模型）：
     * - 旧数据没有 wRound/round：所有已存在的 W 比赛视为第 1 轮；
     * - 旧数据没有 dropRound：已进入败者组（或已负场）的选手按当前轮次补齐；
     * - 新增 lStage：选手已经完成的败者组阶段数，从 dropRound 与历史 L 胜场推导；
     * - 旧 L 对阵没有 stage：按双方 lStage 计算“下一个阶段”；
     * - 旧版动态败者组可能把不同阶段的选手混在同一场，且全部卡在候场。
     *   这类旧数据统一迁到“最早未完成阶段”，避免新闸门把旧数据锁死。
     */
    const hadLoserProgress = Object.values(players).some((p) => Number.isFinite(p.lStage));
    const allMatches = level.pendingMatches.slice();
    for (const t of level.tables) if (t.match) allMatches.push(t.match);
    let maxWRound = 0;
    for (const m of allMatches) {
      if (m.bracket !== 'W') continue;
      if (!Number.isFinite(m.round)) m.round = 1;
      if (m.round > maxWRound) maxWRound = m.round;
    }
    level.wRound = Math.max(
      clampInt(numOr(raw.wRound, 0), 0, 999),
      maxWRound,
      level.started ? 1 : 0,
    );
    for (const p of Object.values(players)) {
      if (p.dropRound == null && (p.bracket === 'L' || p.losses > 0)) {
        p.dropRound = level.wRound || 1;
      }
      if (!Number.isFinite(p.lStage)) {
        p.lStage = p.bracket === 'L' || p.losses > 0
          ? Math.max(0, (p.dropRound || 1) - 1)
          : 0;
      }
    }
    // 历史中的 L 胜场表示该选手已经完成对应阶段
    for (const h of level.history) {
      if (h.bracket !== 'L' || !Number.isFinite(h.stage)) continue;
      const winner = hasOwn(players, h.winnerId) ? players[h.winnerId] : null;
      if (winner) winner.lStage = Math.max(winner.lStage, h.stage);
    }
    const liveLoserMatches = allMatches.filter((m) => m.bracket === 'L');
    for (const m of liveLoserMatches) {
      if (!Number.isFinite(m.stage)) {
        const pa = hasOwn(players, m.p1) ? players[m.p1] : null;
        const pb = hasOwn(players, m.p2) ? players[m.p2] : null;
        const a = pa ? pa.lStage : 0, b = pb ? pb.lStage : 0;
        m.stage = Math.max(1, Math.min(a, b) + 1);
      }
    }
    if (!hadLoserProgress && liveLoserMatches.length) {
      let minL = Infinity;
      for (const p of W.bracketPlayers(level, 'L')) {
        if (p.lStage < minL) minL = p.lStage;
      }
      const repairStage = Number.isFinite(minL) ? Math.max(1, minL + 1) : 1;
      for (const m of liveLoserMatches) {
        m.stage = repairStage;
        for (const id of [m.p1, m.p2]) {
          const p = hasOwn(players, id) ? players[id] : null;
          if (p) p.lStage = Math.min(p.lStage, repairStage - 1);
        }
      }
    }
    for (const m of liveLoserMatches) {
      // 已在某阶段中的选手必然已经完成前一阶段
      for (const id of [m.p1, m.p2]) {
        const p = hasOwn(players, id) ? players[id] : null;
        if (p) p.lStage = Math.max(p.lStage, m.stage - 1);
      }
    }

    level.undoStack = (Array.isArray(raw.undoStack) ? raw.undoStack : [])
      .filter(isObj)
      .filter((u) => isObj(u.snapshot) && isObj(u.snapshot.players)
        && Array.isArray(u.snapshot.tables) && Array.isArray(u.snapshot.history))
      .slice(-MAX_UNDO_SNAPSHOTS)
      .map((u) => ({
        id: isSafeId(u.id) ? u.id : uid(),
        at: numOr(u.at, now()),
        scope: typeof u.scope === 'string' ? u.scope : 'global',
        snapshot: u.snapshot,
      }));

    level.grandFinal = normalizeGrandFinal(raw.grandFinal, players, warnings);
    return level;
  }

  function normalizeGrandFinal(raw, players, warnings) {
    if (raw == null) return null;
    const validP1 = isObj(raw) && isSafeId(raw.p1) && hasOwn(players, raw.p1);
    const validP2 = isObj(raw) && isSafeId(raw.p2) && hasOwn(players, raw.p2);
    if (!validP1 || !validP2 || raw.p1 === raw.p2) {
      warnings.push('有一场总决赛数据无效，已清除');
      return null;
    }
    const winnerId = (raw.winnerId === raw.p1 || raw.winnerId === raw.p2)
      && isSafeId(raw.winnerId) && hasOwn(players, raw.winnerId) ? raw.winnerId : null;
    const runnerUpId = (raw.runnerUpId === raw.p1 || raw.runnerUpId === raw.p2)
      && isSafeId(raw.runnerUpId) && hasOwn(players, raw.runnerUpId) ? raw.runnerUpId : null;
    const completed = !!raw.completed && !!winnerId;
    return {
      p1: raw.p1,
      p2: raw.p2,
      wins1: clampInt(numOr(raw.wins1, 0), 0, 2),
      wins2: clampInt(numOr(raw.wins2, 0), 0, 2),
      completed,
      winnerId,
      runnerUpId,
      // 总决赛结束原因：正常 BO3 或决赛期间退赛；旧数据没有该字段时按正常结束处理。
      endReason: completed ? (raw.endReason === 'withdrawal' ? 'withdrawal' : 'normal') : null,
      // 双方都无法继续时保留为人工处理的未决状态，不猜测冠军。
      needsManual: !completed && !!raw.needsManual,
    };
  }

  function normalizeUi(rawUi) {
    const name = rawUi?.route?.name;
    const allowed = new Set(['home', 'tournament', 'level', 'multilevel', 'situation']);
    if (!allowed.has(name)) return { route: { name: 'home' } };
    return {
      route: {
        name,
        tournamentId: typeof rawUi.route.tournamentId === 'string' ? rawUi.route.tournamentId : undefined,
        levelId: typeof rawUi.route.levelId === 'string' ? rawUi.route.levelId : undefined,
        levelIds: Array.isArray(rawUi.route.levelIds) ? rawUi.route.levelIds.filter((x) => typeof x === 'string') : undefined,
      },
    };
  }

  /* 校验并归一化外部 JSON；返回 { state, warnings } 或 { error } */
  W.normalizeState = function normalizeState(data) {
    if (!isObj(data)) return { error: 'JSON 内容不是对象' };
    if (data.version !== 1) return { error: 'JSON 版本不正确（应为 1）' };
    if (!Array.isArray(data.tournaments)) return { error: '数据格式错误：缺少 tournaments 数组' };
    if (data.tournaments.length > MAX_TOURNAMENTS) return { error: `比赛数量超过上限（${MAX_TOURNAMENTS}）` };

    const warnings = [];
    const tournaments = [];
    for (const t of data.tournaments) {
      const normalized = normalizeTournament(t, warnings);
      if (normalized) tournaments.push(normalized);
    }
    if (data.tournaments.length > 0 && tournaments.length === 0) return { error: '没有可导入的比赛数据' };

    /*
     * 导入安全校验：同一级别内不允许出现重复姓名。
     * 这里只拒绝整次导入，不自动改名、不静默丢弃、不部分覆盖。
     * 校验使用与录入完全相同的 NFC/空白折叠/大小写归一规则。
     */
    const nameConflicts = [];
    for (const t of tournaments) {
      for (const lv of t.levels || []) {
        const seen = new Set();
        for (const p of Object.values(lv.players || {})) {
          const key = W.normalizeNameKey(p.name);
          if (!key) continue;
          if (seen.has(key)) {
            nameConflicts.push(`「${t.name || '未命名赛事'} / ${lv.name || '未命名级别'}」${p.name}`);
          } else {
            seen.add(key);
          }
        }
      }
    }
    if (nameConflicts.length) {
      const shown = nameConflicts.slice(0, 8).join('；');
      const more = nameConflicts.length > 8 ? ` 等 ${nameConflicts.length} 处` : '';
      return {
        error: `导入失败：存在同级别重复姓名（${shown}${more}）。系统不会自动改名或丢弃选手，请先修正名单后重新导入。`,
      };
    }

    return { state: { version: 1, tournaments, ui: normalizeUi(data.ui) }, warnings };
  };

  // N6: 兼容旧调用方：仅返回错误信息
  W.validateImportData = function validateImportData(data) {
    return W.normalizeState(data).error || null;
  };

  /* ---- 选手操作 ---- */
  /*
   * 批量添加选手：同级别姓名严格查重，绝不自动追加 (2)/（3）等后缀。
   * - 已存在的选手、本批次中先出现的姓名都视为占用；
   * - 重复项不创建选手、不修改原选手、不生成新 ID；
   * - 返回 { added, dupes: [name...], duplicates: [{name, reason}], accepted }；
   *   reason = 'existing'（本级别已存在）或 'batch'（本次批量名单中重复）。
   */
  W.batchAddPlayers = function batchAddPlayers(level, text) {
    if (!level || !level.players) return { added: 0, dupes: [], duplicates: [], accepted: [] };
    const raw = String(text || '');
    const parts = raw.split(/[\n,，]+/g)
      .map((s) => W.cleanPlayerName(s))
      .filter(Boolean);

    const occupied = new Map(); // key -> { name, source: 'existing' | 'batch' }
    for (const p of Object.values(level.players)) {
      const key = W.normalizeNameKey(p.name);
      if (key && !occupied.has(key)) occupied.set(key, { name: p.name, source: 'existing' });
    }

    const duplicates = [];
    const accepted = [];
    let added = 0;
    if (!Array.isArray(level.playerOrder)) level.playerOrder = [];
    for (const cleaned of parts) {
      const display = truncateName(cleaned, 30);
      if (!display) continue;
      const key = W.normalizeNameKey(display);
      const hit = occupied.get(key);
      if (hit) {
        duplicates.push({ name: display, reason: hit.source });
        continue;
      }
      occupied.set(key, { name: display, source: 'batch' });
      const p = W.createPlayer(display);
      level.players[p.id] = p;
      level.playerOrder.push(p.id);
      accepted.push(display);
      added += 1;
    }
    return {
      added,
      dupes: duplicates.map((d) => d.name),
      duplicates,
      accepted,
    };
  };

  /* 只打乱尚未开赛的参赛顺序；比赛开始后一律拒绝，避免影响已排定对阵 */
  W.shufflePlayerOrder = function shufflePlayerOrder(level) {
    if (!level || level.started) return false;
    level.playerOrder = shuffle(level.playerOrder.slice());
    return true;
  };

  /*
   * 批量添加选手；整批添加成功后，若未关闭 autoShuffle，只打乱一次。
   * 返回 { added, dupes, shuffled }，方便 UI 给出准确反馈。
   */
  W.addPlayers = function addPlayers(level, text) {
    if (!level || level.started) return { added: 0, dupes: [], duplicates: [], shuffled: false };
    const result = W.batchAddPlayers(level, text);
    let shuffled = false;
    if (result.added > 0 && level.autoShuffle !== false) {
      shuffled = W.shufflePlayerOrder(level);
    }
    return {
      added: result.added,
      dupes: result.dupes,
      duplicates: result.duplicates,
      shuffled,
    };
  };

  /*
   * 独立设置某级别的桌数上限（1~3）。
   * - 未开始：只改上限，下次开始比赛按新上限建桌。
   * - 已开始：安全调整桌子数量，多余桌上的比赛退回候场队列，不会清空、
   *   判负或改写任何已完成记录；已结束的级别只记录设置。
   */
  W.setTableLimit = function setTableLimit(level, value) {
    if (!level) return null;
    const prev = clampInt(level.maxTables ?? 1, 1, 3);
    const limit = clampInt(value, 1, 3);
    level.maxTables = limit;
    if (level.started && !level.finished && W.adjustTablesToAutoCount) {
      // 手动改桌数已在界面二次确认，允许把多余桌上的对阵退回候场队列
      W.adjustTablesToAutoCount(level, [], { force: true });
      W.fillTables(level);
    }
    return { prev, limit };
  };

  /*
   * 退回赛前设置：只重置当前级别，保留选手名单、报名顺序与级别设置。
   * - 保留：players（id/姓名/拼音）、playerOrder 的报名顺序、名称、桌数、自动打乱开关；
   * - 清除：待赛对阵、桌上比赛、比赛历史、撤销栈、总决赛、阶段横幅、进度与名次；
   * - 选手回到未开赛状态（0 负、未淘汰、胜者组）。
   * playerOrder 从不参与比赛过程，也绝不从对阵/历史反推，因此不会被“比赛顺序”污染。
   * 不 touch 其他级别；调用方负责保存与重绘。
   */
  W.resetLevelToSetup = function resetLevelToSetup(level) {
    if (!level || !level.started) return false;
    // 名单顺序按现有 playerOrder 保留；若个别 id 已失效则顺带剔除，绝不凭空重排。
    const players = level.players || {};
    const order = [];
    const seen = new Set();
    for (const id of (Array.isArray(level.playerOrder) ? level.playerOrder : [])) {
      if (hasOwn(players, id) && !seen.has(id)) { seen.add(id); order.push(id); }
    }
    for (const id of Object.keys(players)) {
      if (!seen.has(id)) { seen.add(id); order.push(id); }
    }
    level.playerOrder = order;

    level.started = false;
    level.finished = false;
    level.wRound = 0;
    level.pendingMatches = [];
    level.tables = [];
    level.history = [];
    level.undoStack = [];
    level.grandFinal = null;
    // 抽签编号与轮空记录属于本次比赛进度，退回赛前时一并清除；
    // 下次开始比赛会重新生成，原始报名顺序 playerOrder 不受影响。
    level.drawOrder = [];
    level.byes = [];
    level.banners = { top8Shown: false, top3Shown: false, gfShown: false };
    for (const p of Object.values(players)) {
      p.losses = 0;
      p.eliminatedAt = null;
      p.eliminatedSeq = null;
      p.dropRound = null;
      p.lStage = 0;
      p.placement = null;
      p.bracket = 'W';
    }
    return true;
  };

  W.deletePlayer = function deletePlayer(level, playerId) {
    if (level.started) return;
    delete level.players[playerId];
    level.playerOrder = level.playerOrder.filter((id) => id !== playerId);
    level.drawOrder = (level.drawOrder || []).filter((id) => id !== playerId);
    level.byes = (level.byes || []).filter((b) => b.playerId !== playerId);
  };

  window.WACAA = W;
})();
