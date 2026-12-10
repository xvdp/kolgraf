/** @xvdp
 * Call trees of changed definitions (giddy requests, host/requests.ts).
 *
 * Reach: a ⇝ b for a call path from a to b within `depth` calls in the drawn call graph (scene.ts `callGraph`).
 * Components: classes of the equivalence closure of ⇝ over seeds, by union-find. Seed without call paths to other
 * seeds: component of one. Tree of a component: seeds and transitive callers within `depth` levels in static layout
 * (`arrange: auto`, called levels 0). Callers common to two components: in both trees.
 * Page rule: grouped drawing up to `width` columns; else ungrouped drawing (boxes off) up to `width` columns; else
 * stacked outline (`stackTree`) with callers indented under each called function and no call lines across rows.
 * Cost: O(|S| · (|V| + |E|)) for reach over seeds S. Stacking: O(V + E).
 */
import { toHtmlPre, toText } from './grid';
import { nodeLabel } from './labels';
import { NodeKey } from './model';
import { VGraph } from './quotient';
import { buildScene, callGraph, Outside } from './scene';
import { glyphSet, Style } from './style';
import { defaultView, Depth, PathTest, ViewDoc } from './viewdoc';

/** Returns transitive callers of `keys` within `depth` levels, `keys` included. */
export function callersOf(vg: VGraph, keys: readonly NodeKey[], depth = Infinity): Set<NodeKey> {
    const seen = new Set(keys.filter((k) => vg.nodes.has(k)));
    let level = [...seen];
    for (let d = 0; d < depth && level.length; d++) {
        const next: NodeKey[] = [];
        for (const k of level) {
            for (const e of vg.inc.get(k) ?? []) if (!seen.has(e.from)) { seen.add(e.from); next.push(e.from); }
        }
        level = next;
    }
    return seen;
}

/** Returns seed components joined by call paths. Order: seed order within and across components. */
export function components(vg: VGraph, seeds: readonly NodeKey[], depth = Infinity): NodeKey[][] {
    const s = [...new Set(seeds)].filter((k) => vg.nodes.has(k));
    const up = new Map(s.map((k) => [k, k]));
    const find = (k: NodeKey): NodeKey => { let r = k; while (up.get(r) !== r) r = up.get(r)!; up.set(k, r); return r; };
    for (const b of s) {
        const reach = callersOf(vg, [b], depth);
        for (const a of s) if (a !== b && reach.has(a)) up.set(find(a), find(b));
    }
    const out = new Map<NodeKey, NodeKey[]>();
    for (const k of s) { const r = find(k); if (!out.has(r)) out.set(r, []); out.get(r)!.push(k); }
    return [...out.values()];
}

/** Returns static view of a component: seeds and callers within `depth` levels. */
export function treeDoc(doc: ViewDoc, seeds: NodeKey[], depth: Depth, name = doc.name): ViewDoc {
    const view = { ...defaultView(), ...doc.view, seeds, direction: 'in' as const, arrange: 'auto' as const,
        depthUp: depth, depthDown: 0, static: true, open: undefined, between: undefined, joins: undefined, pinned: undefined };
    return { kolgraf: 1, name, view, graph: doc.graph, explored: doc.explored };
}

export interface DrawnTree {
    pre: string;          // HTML `<pre>` content: links per function, seeds bold
    text: string;         // plain text
    layout: 'grouped' | 'ungrouped' | 'stacked';
    width: number;        // columns
    height: number;       // rows
    functions: number;    // drawn definitions
}

/* secure tooling: HTML export: attributes escape " and ' */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * Returns callers outline of a component. Blocks: one per seed absent from earlier blocks, seeds with most seed
 * callers first. Rows below a function: its callers, indented (`├── `, `└── `), ordered by label. Repeat rows end in
 * `↑` (drawn above). Rows of callers on the current path end in `↻` (loop). Levels: `depth`.
 */
export function stackTree(vg: VGraph, seeds: readonly NodeKey[], depth: number, label: (key: NodeKey) => string,
    href: (key: NodeKey) => string | undefined, bold: (key: NodeKey) => boolean): { pre: string; text: string; functions: number } {
    const s = seeds.filter((k) => vg.nodes.has(k));
    const above = new Map(s.map((k) => [k, s.filter((x) => x !== k && callersOf(vg, [k], depth).has(x)).length]));
    const order = s.slice().sort((a, b) => above.get(b)! - above.get(a)!);
    const drawn = new Set<NodeKey>();
    const text: string[] = [];
    const pre: string[] = [];
    const row = (lead: string, key: NodeKey, mark: string) => {
        const name = label(key);
        const shown = bold(key) ? `<b>${esc(name)}</b>` : esc(name);
        const h = href(key);
        text.push(`${lead}${name}${mark}`);
        pre.push(`${esc(lead)}${h ? `<a href="${esc(h)}">${shown}</a>` : shown}${esc(mark)}`);
    };
    const walk = (key: NodeKey, lead: string, indent: string, path: Set<NodeKey>, level: number) => {
        if (path.has(key)) { row(lead, key, ' ↻'); return; }
        if (drawn.has(key)) { row(lead, key, ' ↑'); return; }
        drawn.add(key);
        row(lead, key, '');
        if (level >= depth) return;
        const callers = [...new Set((vg.inc.get(key) ?? []).map((e) => e.from))].sort((a, b) => label(a).localeCompare(label(b)));
        path.add(key);
        callers.forEach((c, i) => {
            const last = i === callers.length - 1;
            walk(c, `${indent}${last ? '└── ' : '├── '}`, `${indent}${last ? '    ' : '│   '}`, path, level + 1);
        });
        path.delete(key);
    };
    for (const k of order) if (!drawn.has(k)) walk(k, '', '', new Set(), 0);
    return { pre: pre.join('\n'), text: text.join('\n'), functions: drawn.size };
}

/** Returns tree drawing by page rule: grouped, ungrouped, or stacked (`stackTree`). */
export function drawTree(doc: ViewDoc, style: Style, exclude: readonly PathTest[], external: boolean | Outside,
    width: number, href: (key: NodeKey) => string | undefined): DrawnTree {
    const seeds = new Set(doc.view.seeds);
    const gs = glyphSet(style);
    const trim = (t: string) => t.split('\n').map((l) => l.trimEnd()).join('\n');
    const drawing = (grouped: boolean): DrawnTree => {
        const sc = buildScene({ ...doc, view: { ...doc.view, boxes: grouped } }, style, exclude, external);
        return { pre: trim(toHtmlPre(sc.grid, gs, href, (k) => seeds.has(k))), text: trim(toText(sc.grid, gs)),
            layout: grouped ? 'grouped' : 'ungrouped', width: sc.grid.width, height: sc.grid.height, functions: sc.vg.nodes.size };
    };
    if (doc.view.boxes ?? style.boxes.enabled) {
        const g = drawing(true);
        if (g.width <= width) return g;
    }
    const u = drawing(false);
    if (u.width <= width) return u;
    const vg = callGraph(doc, exclude, external);
    const opts = { strip: style.labels.strip, parens: style.labels.parens };
    const depth = typeof doc.view.depthUp === 'number' ? doc.view.depthUp : Infinity;
    const st = stackTree(vg, doc.view.seeds, depth, (k) => nodeLabel(vg.nodes.get(k)!.node, opts), href, (k) => seeds.has(k));
    const lines = st.text.split('\n');
    return { ...st, layout: 'stacked', width: Math.max(...lines.map((l) => [...l].length)), height: lines.length };
}

export { callGraph };
