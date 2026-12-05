// Build gold/viewer/pick.html: a blind human-choice page over the Gold acceptance candidates.
// Candidates are re-rendered live (corpus CSS + colgroup widths), anonymised and shuffled per scenario;
// the model verdict is revealed only after the person has saved a choice.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { G, VC, readJ, shuffle } from './lib.mjs';

const repo = join(VC, '..');
const ctx = { window: {} }; ctx.global = ctx.window; vm.createContext(ctx);
vm.runInContext(readFileSync(join(repo, 'src/markdown.js'), 'utf8'), ctx);
const MD = ctx.window.TBMarkdown || ctx.TBMarkdown;
const css = readFileSync(join(repo, 'src/table.css'), 'utf8');
const origin = (c) => c.name === 'contrast' ? '综合阶段故意做坏的对照' : /^d\d$/.test(c.origin) ? `独立设计者 ${c.origin.slice(1)}` : c.origin === 'synth' ? '综合阶段' : c.origin === 'visual-corpus-v1' ? '旧 Visual Corpus 首选' : /auto/.test(c.origin) ? '浏览器自动布局' : /equal/.test(c.origin) ? '等宽' : c.origin;
const data = [];
for (const split of ['research', 'validation', 'holdout']) {
  const d = join(G, 'corpus', split); if (!existsSync(d)) continue;
  for (const f of readdirSync(d).filter(f => f.endsWith('.json') && f !== 'FROZEN.json').sort()) {
    const r = readJ(join(d, f));
    const html = (r.table.html || MD.toHTML(MD.parseTable(r.table.md))).replace(/<table(?![^>]*tb-table)/, '<table class="tb-table"');
    const cands = shuffle(r.candidates, 'human:' + r.id).map(c => ({
      name: c.name, w: c.requestedWidths, tw: Math.round(c.tableWidth), th: Math.round(c.tableHeight), scroll: c.overflow > 0.5,
      label: c.label, mg: c.review.medianGrade, ms: c.review.meanScore, best: c.review.bestVotes, src: [...new Set((c.origins || [c.origin]).map(o => origin({ ...c, origin: o })))].join(' / '),
    }));
    data.push({ id: r.id, split: r.split, title: r.table.title, lang: r.table.lang, html, W: r.conditions.availableWidth, fs: r.conditions.fontSize, policy: r.conditions.policy, status: r.status, top: r.top, cands });
  }
}
const json = s => JSON.stringify(s).replace(/</g, '\\u003c');
const tpl = readFileSync(join(G, 'tools/pick-template.html'), 'utf8');
const out = tpl.replace('/*TABLE_CSS*/', css).replace('/*DATA*/', `window.PICK=${json(data)};`);
writeFileSync(join(G, 'viewer/pick.html'), out);
console.log('pick', data.length, 'scenarios', data.reduce((a, d) => a + d.cands.length, 0), 'layouts', (out.length / 1e6).toFixed(2), 'MB');
