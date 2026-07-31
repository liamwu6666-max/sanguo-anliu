/*
 * social_sim.js — ③会谈+④暗线 平衡自对弈
 * 用法: node social_sim.js <局数> <种子>
 * 输出: 暗线类型胜率分布 / 胜负类型分布 / 背约频率 / 回合 / 信誉，写 social_report.json
 */
const E = require('./social_engine.js');

function run(N, seedBase) {
  const typeWins = {}; E.DARK_TYPES.forEach(t => typeWins[t] = 0);
  const winType = { dark: 0, public: 0, survival: 0, timeout: 0 };
  let betraySum = 0, roundsSum = 0, repSum = 0, aliveSum = 0;
  const betrayByWinnerType = { dark: 0, public: 0, survival: 0, timeout: 0 };

  for (let i = 0; i < N; i++) {
    const S = E.runGame((seedBase + i * 97) >>> 0);
    const r = E.summarize(S);
    if (r.darkType) typeWins[r.darkType] += 1;
    winType[r.winType] += 1;
    betraySum += r.betrayTotal;
    roundsSum += r.rounds;
    repSum += r.repEnd;
    aliveSum += r.alive;
    if (r.winType) betrayByWinnerType[r.winType] += (S.players[r.winner] ? S.players[r.winner].betrayedCount : 0);
  }

  const report = {
    games: N,
    darkTypeWinRate: Object.fromEntries(E.DARK_TYPES.map(t => [t, +(typeWins[t] / N * 100).toFixed(1)])),
    winTypeDist: winType,
    avgBetrayPerGame: +(betraySum / N).toFixed(2),
    avgRounds: +(roundsSum / N).toFixed(1),
    avgRepEnd: +(repSum / N).toFixed(1),
    avgAliveEnd: +(aliveSum / N).toFixed(2),
  };
  return report;
}

const N = parseInt(process.argv[2] || '500', 10);
const seed = parseInt(process.argv[3] || '42', 10);
const report = run(N, seed);
console.log(JSON.stringify(report, null, 2));
require('fs').writeFileSync(__dirname + '/social_report.json', JSON.stringify(report, null, 2));
