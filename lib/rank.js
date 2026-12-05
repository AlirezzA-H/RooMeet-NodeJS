// Reputation rank = how many different players "liked" you (one like per pair of players).
// The site owner can override it by hand (users.rank_override: a tier name, or 'any' = no rank). NULL = automatic.
const STEPS = [['bronze', 1], ['silver', 5], ['gold', 15], ['platinum', 40], ['diamond', 100], ['master', 250]];
const LABELS = { any: 'بدون رنک', bronze: 'برنز', silver: 'نقره', gold: 'طلا', platinum: 'پلاتینیوم', diamond: 'الماس', master: 'مستر' };
const TIERS = ['any', ...STEPS.map(([t]) => t)];

function rankFor(likes, override) {
  likes = Math.max(0, Number(likes) || 0);
  let idx = -1;
  STEPS.forEach(([, at], i) => { if (likes >= at) idx = i; });
  const manual = !!override && TIERS.includes(override);
  if (manual) idx = STEPS.findIndex(([t]) => t === override); // 'any' -> -1
  const next = manual ? null : (STEPS[idx + 1] || null);
  return { tier: idx < 0 ? 'any' : STEPS[idx][0], likes, order: idx + 1, next: next ? { tier: next[0], at: next[1] } : null, manual };
}

module.exports = { rankFor, LABELS, STEPS, TIERS };
