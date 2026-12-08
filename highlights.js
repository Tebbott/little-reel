// Which videos count as highlights, and which clips go into a reel.
const NEAR = 10 * 60 * 1000; // clips filmed within 10 minutes are usually the same moment

const monthOf = (v) => { const d = new Date(v.date); return d.getFullYear() * 12 + d.getMonth(); };

// Take the best of each month in turn, so the whole story is covered, then return in date order.
function spread(pool, count, perMonth = Infinity) {
  const months = new Map();
  for (const v of [...pool].sort((a, b) => (b.score || 0) - (a.score || 0))) {
    const k = monthOf(v);
    if (!months.has(k)) months.set(k, []);
    months.get(k).push(v);
  }
  const queues = [...months.keys()].sort((a, b) => a - b).map((k) => ({ left: months.get(k), taken: 0 }));
  const picked = [];
  for (let found = true; found && picked.length < count;) {
    found = false;
    // when there is room for fewer clips than months, step evenly across the timeline
    const live = queues.filter((q) => q.left.length && q.taken < perMonth);
    const room = count - picked.length;
    const turn = live.length <= room ? live : Array.from({ length: room }, (_, i) => live[Math.round((i * (live.length - 1)) / Math.max(1, room - 1))]);
    for (const q of new Set(turn)) {
      let v;
      while ((v = q.left.shift()) && picked.some((p) => Math.abs(p.date - v.date) < NEAR));
      if (v) { picked.push(v); q.taken++; found = true; }
    }
  }
  return picked.sort((a, b) => a.date - b.date);
}

const highlights = (videos) => spread(videos.filter((v) => v.dated !== false && v.score >= 40 && v.duration >= 5), Infinity, 6);

module.exports = { spread, highlights };

if (require.main === module) { // self-check: node highlights.js
  const assert = require('assert');
  const day = 864e5;
  const vids = Array.from({ length: 60 }, (_, i) => ({ id: i, date: Date.UTC(2024, 0, 1) + i * 6 * day, score: i, duration: 10 }));
  const some = spread(vids, 5);
  assert.strictEqual(some.length, 5);
  assert(some[0].date < Date.UTC(2024, 1, 1) && some[4].date >= Date.UTC(2024, 10, 1), 'covers first and last months');
  assert.deepStrictEqual(some.map((v) => v.date), some.map((v) => v.date).sort((a, b) => a - b));
  assert.strictEqual(spread([vids[0], { ...vids[1], date: vids[0].date + 1000 }], 5).length, 1, 'drops same-moment duplicates');
  console.log('ok');
}
