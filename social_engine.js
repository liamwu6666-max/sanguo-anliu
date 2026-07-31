/*
 * social_engine.js — ③会谈相位 + ④暗线/背约 纯逻辑引擎（单一真相源实现）
 * 数字孪生：此文件是规则书《会谈与暗线》的可执行版本。
 * 浏览器 / Node 通用。AI 自对弈由 sim.js 驱动做平衡。
 *
 * 所有数值为 [PLACEHOLDER] 假设，集中放 CONFIG，便于调参。
 */
(function (global) {
  'use strict';

  const CONFIG = {
    PLAYERS: 6,
    VP_WIN: 75,                  // 明线公开胜利阈值（暗线常先于其达成，故下调使冲分伪装偶可真赢）
    R_START: 60,                 // 初始信誉（偏信任）
    R_BETRAY_COST: 25,           // 背约扣信誉
    R_RECOVER: 2,                // 每回合信誉恢复
    R_KEEP_DEAL: 5,              // 守约（同盟存续到回合结束）加信誉
    R_TRAITOR_THRESHOLD: 20,     // 低于此触发「众叛」
    ROUNDS_MAX: 20,              // 总回合上限（防无限局）
    START_COINS: 12,
    COINS_PER_CITY: 3,           // 每城每回合产出
    CITY_VP_CAPITAL: 10,         // 持有都城每回合明线分
    CITY_VP_HOME: 1,             // 持有本城每回合明线分（被动持有不应直接取胜）
    CAP_PROGRESS_NEEDED: 2,      // 挟天子：控都累计回合
    ALLY_NEEDED: 2,              // 守望同盟：同盟数
    VP_DARK4: 60,                // 乱中取胜：明线分阈值
    BETRAY_NEEDED: 5,            // 笑里藏刀：背约次数
    BETRAY_GAIN_COINS: 8,        // 背约夺取资源
    MILITARY_RAID_P: 0.45,       // 军事相位发动袭击概率
    ALLY_PROPOSE_P: 0.6,         // 会谈相位提议同盟概率
    ALLY_ACCEPT_REP: 40,         // 信誉高于此才接受同盟
  };

  const DARK_TYPES = ['挟天子', '灭此朝食', '守望同盟', '乱中取胜', '笑里藏刀'];

  // —— 伪随机（可种子，便于复现）——
  function makeRng(seed) {
    let s = (seed >>> 0) || 0x9e3779b9;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function createGame(seed) {
    const rand = makeRng(seed);
    const players = [];
    for (let i = 0; i < CONFIG.PLAYERS; i++) {
      const dark = DARK_TYPES[Math.floor(rand() * DARK_TYPES.length)];
      const p = {
        id: i, name: '势' + i, alive: true,
        vp: 0, coins: CONFIG.START_COINS, rep: CONFIG.R_START,
        cities: 4, hasCapital: false,
        allies: new Set(), betrayedBy: new Set(), betrayedCount: 0,
        darkType: dark, darkTarget: null, darkDone: false, darkProgress: 0,
      };
      if (dark === '灭此朝食') {
        let t; do { t = Math.floor(rand() * CONFIG.PLAYERS); } while (t === i);
        p.darkTarget = t;
      }
      players.push(p);
    }
    return {
      round: 0, players, capitalOwner: null,
      over: false, winner: null, winType: null, log: [],
    };
  }

  function alivePlayers(S) { return S.players.filter(p => p.alive); }
  function player(S, id) { return S.players[id]; }

  function capture(S, p, target, isCapital) {
    target.cities -= 1;
    p.vp += isCapital ? 12 : 3;       // 占城明线分
    if (target.cities <= 0) {
      p.vp += 8;                      // 歼敌明线分
      target.alive = false;
      // 清理他人同盟中的该玩家，并对「灭此朝食」指向者达成暗线
      S.players.forEach(o => {
        if (o.allies.has(target.id)) o.allies.delete(target.id);
      });
      S.players.forEach(o => {
        if (o.alive && o.darkType === '灭此朝食' && o.darkTarget === target.id) {
          o.darkDone = true;
        }
      });
    }
    p.cities += 1;
    if (isCapital) {
      S.capitalOwner = p.id;
      p.hasCapital = true;
      p.darkProgress += 1; // 挟天子进度
    }
    p.coins += CONFIG.BETRAY_GAIN_COINS;
  }

  function formAlliance(a, b) {
    if (!a.allies.has(b.id)) {
      a.allies.add(b.id); b.allies.add(a.id);
    }
  }
  function breakAlliance(a, b) {
    a.allies.delete(b.id); b.allies.delete(a.id);
  }

  // 军事相位（抽象化：袭击非同盟敌方可夺城）
  function phaseMilitary(S, rand) {
    alivePlayers(S).forEach(p => {
      if (rand() > CONFIG.MILITARY_RAID_P) return;
      const enemies = alivePlayers(S).filter(e =>
        e.id !== p.id && !p.allies.has(e.id) && (S.capitalOwner !== e.id || true));
      if (!enemies.length) return;
      const t = enemies[Math.floor(rand() * enemies.length)];
      const isCap = S.capitalOwner === t.id;
      let winP = p.coins / (p.coins + t.coins + 1);
      if (t.rep < CONFIG.R_TRAITOR_THRESHOLD) winP = Math.min(0.95, winP + 0.3); // 众叛者更易被攻击
      if (rand() < winP) {
        capture(S, p, t, isCap);
        S.log.push(`R${S.round} 军事: 势${p.id} 夺取 势${t.id}${isCap ? '(都城)' : ''}`);
      }
    });
  }

  // 会谈相位（同盟 + 背约，社交博弈核心）
  function phaseNegotiation(S, rand) {
    // 众叛：信誉低于阈值者，他人自动解除与其同盟（长期背约代价）
    alivePlayers(S).forEach(p => {
      [...p.allies].forEach(id => {
        if (player(S, id).rep < CONFIG.R_TRAITOR_THRESHOLD) breakAlliance(p, player(S, id));
      });
    });
    alivePlayers(S).forEach(p => {
      // 1) 考虑背约现有盟友
      const allies = [...p.allies].map(id => player(S, id)).filter(a => a.alive);
      for (const a of allies) {
        if (!a.alive) { breakAlliance(p, a); continue; }
        // 背约收益权重：盟友握都城 / 我是笑里藏刀需要背约 / 我是乱中取胜需要资源
        let gain = 0.1;
        if (S.capitalOwner === a.id) gain += 0.2;
        if (p.darkType === '笑里藏刀') gain += 0.35;
        if (p.darkType === '乱中取胜') gain += 0.15;
        // 信誉越低越不敢（但笑里藏刀有内在动力）
        const repFactor = (p.rep - CONFIG.R_TRAITOR_THRESHOLD) / 100;
        let pBetray = 0.08 + gain - repFactor * 0.4;
        if (p.darkType === '笑里藏刀') pBetray = Math.max(pBetray, 0.2);
        pBetray = Math.max(0.03, Math.min(0.7, pBetray));
        if (rand() < pBetray) {
          const isCap = S.capitalOwner === a.id;
          capture(S, p, a, isCap);
          p.rep = Math.max(0, p.rep - CONFIG.R_BETRAY_COST);
          p.betrayedCount += 1;
          a.betrayedBy.add(p.id);
          breakAlliance(p, a);
          S.log.push(`R${S.round} 背约: 势${p.id} 背刺 势${a.id}${isCap ? '(夺都城)' : ''} 信誉-${CONFIG.R_BETRAY_COST}`);
        }
      }
      // 2) 提议新同盟（众叛者无法新结同盟）
      if (rand() < CONFIG.ALLY_PROPOSE_P && p.rep >= CONFIG.R_TRAITOR_THRESHOLD) {
        const cand = alivePlayers(S).filter(e =>
          e.id !== p.id && !p.allies.has(e.id) && !p.betrayedBy.has(e.id) && !e.betrayedBy.has(p.id));
        if (cand.length) {
          const b = cand[Math.floor(rand() * cand.length)];
          if (b.rep >= CONFIG.ALLY_ACCEPT_REP && p.rep >= CONFIG.R_TRAITOR_THRESHOLD) {
            formAlliance(p, b);
            S.log.push(`R${S.round} 同盟: 势${p.id} ⇄ 势${b.id}`);
          }
        }
      }
    });
  }

  function phasePublic(S) {
    alivePlayers(S).forEach(p => {
      p.coins += p.cities * CONFIG.COINS_PER_CITY;
      p.rep = Math.min(100, p.rep + CONFIG.R_RECOVER);
      if (p.hasCapital) p.vp += CONFIG.CITY_VP_CAPITAL;
      else p.vp += CONFIG.CITY_VP_HOME;
    });
  }

  function checkDark(S) {
    alivePlayers(S).forEach(p => {
      if (p.darkDone) return;
      if (p.darkType === '挟天子' && p.darkProgress >= CONFIG.CAP_PROGRESS_NEEDED) p.darkDone = true;
      if (p.darkType === '乱中取胜' && p.vp >= CONFIG.VP_DARK4) p.darkDone = true;
      if (p.darkType === '笑里藏刀' && p.betrayedCount >= CONFIG.BETRAY_NEEDED) p.darkDone = true;
      // 守望同盟 在终局结算
    });
  }

  function checkWin(S) {
    // 1) 暗线优先
    const darkWinner = alivePlayers(S).find(p => p.darkDone);
    if (darkWinner) { S.over = true; S.winner = darkWinner.id; S.winType = 'dark'; return; }
    // 2) 明线次之
    const vpWinner = alivePlayers(S).find(p => p.vp >= CONFIG.VP_WIN);
    if (vpWinner) { S.over = true; S.winner = vpWinner.id; S.winType = 'public'; return; }
    // 3) 兜底：仅剩 1 人
    if (alivePlayers(S).length === 1) { S.over = true; S.winner = alivePlayers(S)[0].id; S.winType = 'survival'; }
  }

  function resolveTimeout(S) {
    // 守望同盟判定
    const keeper = alivePlayers(S).find(p => p.allies.size >= CONFIG.ALLY_NEEDED);
    if (keeper) { S.over = true; S.winner = keeper.id; S.winType = 'dark'; keeper.darkDone = true; return; }
    // 否则按暗线进度 / 明线最高裁决
    const ranked = alivePlayers(S).slice().sort((a, b) =>
      (b.darkProgress - a.darkProgress) || (b.vp - a.vp));
    const w = ranked[0];
    S.over = true; S.winner = w.id;
    S.winType = w.darkProgress >= CONFIG.CAP_PROGRESS_NEEDED ? 'dark' : 'timeout';
  }

  function runGame(seed) {
    const S = createGame(seed);
    const rand = makeRng((seed * 2654435761) >>> 0);
    while (!S.over && S.round < CONFIG.ROUNDS_MAX) {
      S.round += 1;
      phasePublic(S);
      phaseMilitary(S, rand);
      phaseNegotiation(S, rand);
      checkDark(S);
      // 守望同盟仅在终局结算（规则书：与≥2人同盟"到终局"），不在局中提前判
      checkWin(S);
    }
    if (!S.over) resolveTimeout(S);
    return S;
  }

  function summarize(S) {
    const w = player(S, S.winner);
    const betrayTotal = S.players.reduce((s, p) => s + p.betrayedCount, 0);
    const repEnd = alivePlayers(S).reduce((s, p) => s + p.rep, 0) / Math.max(1, alivePlayers(S).length);
    return {
      winner: S.winner,
      winType: S.winType,
      darkType: w ? w.darkType : null,
      rounds: S.round,
      betrayTotal,
      repEnd: Math.round(repEnd),
      alive: alivePlayers(S).length,
    };
  }

  const API = { CONFIG, DARK_TYPES, createGame, runGame, summarize, _internal: { phaseMilitary, phaseNegotiation, phasePublic, checkDark, checkWin } };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.SocialEngine = API;
})(typeof window !== 'undefined' ? window : globalThis);
