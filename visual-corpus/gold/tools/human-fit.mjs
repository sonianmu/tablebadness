// Score every Gold candidate with the Table Badness cost under parameter sets, and compare the ordering
// with one person's blind picks (gold/human/picks-*.json). Tuning uses research+validation only;
// holdout is reported, never fitted.
//   node gold/tools/human-fit.mjs [--search N] [--params '{"rowWeight":3}']
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../../../bench/browser.mjs';
import { G, VC, readJ } from './lib.mjs';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const picksFile = readdirSync(join(G, 'human')).filter(f => /^picks-.*\.json$/.test(f)).sort().pop();
const picks = Object.fromEntries(readJ(join(G, 'human', picksFile)).map(p => [p.id, p]));
const S = [];
for (const split of ['research', 'validation', 'holdout']) for (const f of readdirSync(join(G, 'corpus', split)).filter(f => f.endsWith('.json') && f !== 'FROZEN.json')) {
  const r = readJ(join(G, 'corpus', split, f)), p = picks[r.id]; if (!p) continue;
  S.push({ id: r.id, split, W: r.conditions.availableWidth, fs: r.conditions.fontSize, policy: r.conditions.policy,
    src: { lang: r.table.lang, html: r.table.html, md: r.table.md, rowHeader: r.table.rowHeader },
    cands: r.candidates.map(c => ({ name: c.name, px: c.requestedWidths || c.colWidths, lines: c.cellLines.map(x => x[2]), model: c.review.meanScore })),
    best: p.best, good: p.good || [], bad: p.bad || [] });
}

// human preference pairs: best > every other candidate; marked-good > marked-bad; unmarked > marked-bad
function pairs(s) {
  const P = [], names = s.cands.map(c => c.name);
  if (s.best) for (const n of names) if (n !== s.best) P.push([s.best, n]);
  const good = new Set(s.good), bad = new Set(s.bad);
  for (const a of names) for (const b of names) if (a !== s.best && b !== s.best && bad.has(b) && !bad.has(a)) P.push([a, b]);
  return P;
}

const b = await launch(); const page = await b.newPage({ viewport: { width: 1400, height: 1000 } });
await page.goto(pathToFileURL(join(VC, 'tools/render.html')).href);
await page.evaluate(() => document.fonts.ready);

// returns costs[config][cand] and the algorithm's own layout under each config (if withLayout)
async function scoreAll(configs, withLayout) {
  const out = [];
  for (const s of S) {
    out.push(await page.evaluate(({ s, configs, withLayout }) => {
      const TB = window.TableBadness;
      VC.render({ src: s.src, W: s.W, fs: s.fs, widths: null });
      const table = document.querySelector('#frame table');
      const res = [];
      for (const cfg of configs) {
        const o = Object.assign({ rowHeader: !!s.src.rowHeader }, cfg);
        const M = TB.prepare(table, o), ov = TB.overheadOf(M);
        const rho = M.opts.scrollRate * M.rows / s.W;
        const cost = s.cands.map(c => {
          const w = c.px.map((x, j) => Math.max(1, x - M.colPad[j]));
          const E = TB.evaluate(M, w), over = Math.max(0, c.px.reduce((a, b) => a + b, 0) + M.tableExtra - s.W);
          return E.cost + (s.policy === 'fit' && over > 0.5 ? 1e6 * 0 + rho * over * 4 : rho * over);
        });
        const lines = s.cands.map(c => Array.from(TB.evaluate(M, c.px.map((x, j) => Math.max(1, x - M.colPad[j]))).lines));
        let lay = null;
        if (withLayout) { const path = TB.buildPath(M); const L = TB.layout(M, path, s.W, { scroll: s.policy !== 'fit' }); lay = L.colPx.map(x => +x.toFixed(1)); }
        res.push({ cost, lines, lay });
      }
      return res;
    }, { s, configs, withLayout }));
  }
  return out;
}

function metrics(costs, ci, subset) {
  let agree = 0, n = 0, top1 = 0, nb = 0;
  S.forEach((s, k) => {
    if (!subset(s)) return;
    const c = costs[k][ci].cost, idx = Object.fromEntries(s.cands.map((x, i) => [x.name, i]));
    for (const [a, bb] of pairs(s)) { const d = c[idx[bb]] - c[idx[a]]; agree += d > 1e-6 ? 1 : Math.abs(d) <= 1e-6 ? 0.5 : 0; n++; }
    if (s.best) { nb++; if (c.indexOf(Math.min(...c)) === idx[s.best]) top1++; }
  });
  return { pairAcc: +(agree / n).toFixed(3), pairs: n, top1: `${top1}/${nb}` };
}
const DEV = s => s.split !== 'holdout', HOLD = s => s.split === 'holdout', ALL = () => true;

// reference: the blind model reviewers' mean score ordering against the same human pairs
function modelRef(subset) {
  let agree = 0, n = 0;
  for (const s of S) { if (!subset(s)) continue; const m = Object.fromEntries(s.cands.map(c => [c.name, c.model]));
    for (const [a, bb] of pairs(s)) { const d = m[a] - m[bb]; agree += d > 0 ? 1 : d === 0 ? 0.5 : 0; n++; } }
  return +(agree / n).toFixed(3);
}

const base = {};
const given = opt('--params') ? JSON.parse(opt('--params')) : null;
const N = +(opt('--search') || 0);
const configs = [base, ...(given ? [given] : [])];
// random search over the cost parameters (seeded)
let seed = 12345; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pickOf = xs => xs[Math.floor(rnd() * xs.length)];
for (let i = 0; i < N; i++) configs.push({
  tokenCost: pickOf([0, 0.25, 0.5, 1, 2]), emergencyCost: pickOf([0.5, 1, 2, 4]), rowWeight: pickOf([0.5, 1, 2, 3, 4, 6]),
  scanSkew: pickOf([0, 0.25, 0.5, 0.75]), termWords: pickOf([0, 2, 4]), fragCost: pickOf([0, 0.5, 1, 2]), fragEm: pickOf([8, 12, 16, 20]),
  scrollRate: pickOf([20, 40, 80, 160]),
});
const costs = await scoreAll(configs, false);
const rows = configs.map((cfg, i) => ({ cfg, dev: metrics(costs, i, DEV), hold: metrics(costs, i, HOLD) }));
console.log('picks', picksFile, 'scenarios', S.length, '· model reviewers vs human pairs: dev', modelRef(DEV), 'holdout', modelRef(HOLD));
console.log('default  ', JSON.stringify(rows[0].dev), JSON.stringify(rows[0].hold));
if (given) console.log('given    ', JSON.stringify(rows[1].dev), JSON.stringify(rows[1].hold));
if (N) {
  const ranked = rows.slice(1 + (given ? 1 : 0)).sort((a, b) => b.dev.pairAcc - a.dev.pairAcc);
  console.log('top configs by dev pair accuracy (holdout shown, not used for ranking):');
  for (const r of ranked.slice(0, 10)) console.log(JSON.stringify(r.dev), 'hold', JSON.stringify(r.hold), JSON.stringify(r.cfg));
  writeFileSync(join(G, 'human', 'fit-search.json'), JSON.stringify({ picks: picksFile, generated: new Date().toISOString(), rows: rows.map(r => ({ ...r })) }, null, 1));
}
// prediction sanity: predicted line counts vs measured browser line counts (default config)
let same = 0, tot = 0; S.forEach((s, k) => s.cands.forEach((c, i) => { const p = costs[k][0].lines[i]; if (p.length === c.lines.length) { tot += p.length; p.forEach((x, q) => { if (x === c.lines[q]) same++; }); } }));
console.log('predicted line count = measured:', (same / tot).toFixed(3), `(${tot} cells)`);
await b.close();

// --layout '[{...},{...}]': the algorithm's own layout under each config; which candidate is it nearest to (L1 on column px)?
if (opt('--layout')) {
  const cfgs = JSON.parse(opt('--layout'));
  const b2 = await launch(); const pg = await b2.newPage({ viewport: { width: 1400, height: 1000 } });
  await pg.goto(pathToFileURL(join(VC, 'tools/render.html')).href); await pg.evaluate(() => document.fonts.ready);
  const res = cfgs.map(() => ({ dev: [0, 0, 0], hold: [0, 0, 0] }));
  const detail = [];
  for (const s of S) {
    const lays = await pg.evaluate(({ s, cfgs }) => {
      VC.render({ src: s.src, W: s.W, fs: s.fs, widths: null });
      const table = document.querySelector('#frame table');
      return cfgs.map(cfg => { const M = TableBadness.prepare(table, Object.assign({ rowHeader: !!s.src.rowHeader }, cfg)); const path = TableBadness.buildPath(M);
        return TableBadness.layout(M, path, s.W, { scroll: s.policy !== 'fit' }).colPx; });
    }, { s, cfgs });
    const row = { id: s.id, best: s.best };
    lays.forEach((L, k) => {
      const d = s.cands.map(c => c.px.reduce((a, x, j) => a + Math.abs(x - L[j]), 0)), near = s.cands[d.indexOf(Math.min(...d))].name;
      const bucket = res[k][s.split === 'holdout' ? 'hold' : 'dev'];
      if (s.best) { bucket[2]++; if (near === s.best) bucket[0]++; if (!s.bad.includes(near)) bucket[1]++; }
      row['c' + k] = { near, dBest: s.best ? Math.round(d[s.cands.findIndex(c => c.name === s.best)]) : null, w: L.map(Math.round) };
    });
    detail.push(row);
  }
  cfgs.forEach((c, k) => console.log(JSON.stringify(c), 'nearest = human best  dev', `${res[k].dev[0]}/${res[k].dev[2]}`, 'hold', `${res[k].hold[0]}/${res[k].hold[2]}`, '· nearest not marked bad dev', `${res[k].dev[1]}/${res[k].dev[2]}`, 'hold', `${res[k].hold[1]}/${res[k].hold[2]}`));
  writeFileSync(join(G, 'human', 'fit-layouts.json'), JSON.stringify(detail, null, 1));
  await b2.close();
}
