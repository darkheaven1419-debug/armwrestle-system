/* utils.js — 工具函数 */
(() => {
  'use strict';
  const W = window.WACAA || {};

  W.uid = () => Math.random().toString(16).slice(2) + Date.now().toString(16);
  W.now = () => Date.now();
  W.deepClone = (x) => JSON.parse(JSON.stringify(x));
  W.safeJsonParse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  /*
   * 只认对象自身的键。players 是普通对象，`players['__proto__']` 会解析到
   * 原型链上，不能用来判断选手是否存在；导入的 JSON 也可能带同名自有键。
   */
  W.hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  W.clampInt = (x, a, b) => {
    const n = Number.parseInt(String(x), 10);
    return Number.isNaN(n) ? a : Math.max(a, Math.min(b, n));
  };

  W.shuffle = function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  W.el = function el(tag, attrs, children) {
    attrs = attrs || {};
    // children 既支持数组，也支持单个节点/文本；null/undefined 视为无子节点。
    if (children === null || children === undefined) children = [];
    else if (!Array.isArray(children)) children = [children];
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null) e.setAttribute(k, String(v));
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      if (typeof c === 'string' || typeof c === 'number') e.appendChild(document.createTextNode(String(c)));
      else if (c && typeof c.nodeType === 'number') e.appendChild(c);
      else throw new TypeError('el() children must be arrays, nodes, strings, numbers, null or undefined');
    }
    return e;
  };

  W.escapeHtml = function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
  };

  /*
   * 选手姓名规范化（同级别查重专用，展示名与比较键分离）：
   * - NFC 规范化（只统一等价的 Unicode 组合，不折叠全角字母/标点）；
   * - 全角/半角空白、制表符、换行统一为一个半角空格；
   * - 去除首尾空白；
   * - 比较时忽略大小写。
   * 不删除姓名内部的正常字符或标点，避免误判不同姓名。
   */
  W.cleanPlayerName = function cleanPlayerName(name) {
    return String(name ?? '')
      .normalize('NFC')
      .replace(/[\s　]+/g, ' ')
      .trim();
  };

  W.normalizeNameKey = (name) => W.cleanPlayerName(name).toLowerCase();

  /*
   * 跨级别占用判断用的身份键：只做规范化，绝不改写真实姓名、绝不合并 playerId。
   * NFKC 统一全角/半角（含全角空格、全角字母），去掉所有空白，大小写归一。
   * 不做拼音、不做模糊匹配；不同名字永远得到不同的键。
   * 仅用于“同一个人是否正在别的级别比赛”的判断，不参与任何成绩或对阵计算。
   */
  W.identityKey = function identityKey(name) {
    return String(name ?? '')
      .normalize('NFKC')
      .replace(/\s+/g, '')
      .toLowerCase();
  };

  W.getPinyin = function getPinyin(name) {
    const n = (name ?? '').trim();
    if (!n) return '';
    if (!window.pinyinPro?.pinyin) return '';
    return window.pinyinPro.pinyin(n, { toneType: 'symbol', type: 'array' }).join(' ');
  };

  // N9: 名字长度限制
  W.truncateName = function truncateName(name, maxLen) {
    maxLen = maxLen || 30;
    const s = (name || '').trim();
    return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
  };

  window.WACAA = W;
})();
