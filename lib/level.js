// xpFor(L) = XP needed to REACH level L (for L >= 2):  50 * (L-1)^2 + 100
//   L2 = 150, L3 = 300, L4 = 550, L5 = 900, L10 = 4150.   Level 1 starts at 0 XP.
const xpFor = (level) => 50 * (level - 1) * (level - 1) + 100;

function levelFor(xp) {
  xp = Math.max(0, Number(xp) || 0);
  const level = xp < xpFor(2) ? 1 : Math.floor(Math.sqrt((xp - 100) / 50)) + 1;
  const base = level === 1 ? 0 : xpFor(level);
  const next = xpFor(level + 1);
  return { level, xp, base, next, pct: Math.min(100, Math.max(0, Math.round(((xp - base) / (next - base)) * 100))) };
}

module.exports = { levelFor, xpFor };
