/** @xvdp
 * Graph around seeds written by name, level by level, without a view session (commit views). No VS Code API.
 * Seeds: `<path>#<qualified name>` or `<path>:<line>` (seedspec.ts), paths inside `root`; resolution retried while
 * servers load (RETRY_S). Each level: unasked pairs of the level's definitions in `dirs`, unanswered pairs retried
 * (RETRY_S); next level: their new neighbors. Stops at `depth` levels or `maxNodes` definitions.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { GNode, isContainer, NodeKey } from '../core/model';
import { emptyDoc, ViewDoc } from '../core/viewdoc';
import { CallSource, extendGraph, Pair } from './build';
import { SeedSpec, seedSpec } from './seedspec';

const RETRY_S = [2, 4, 8, 15];
const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

export interface SeedSource extends CallSource {
    seedAt(file: string, spec: SeedSpec, acc: Record<NodeKey, GNode>): Promise<NodeKey | undefined>;
}

export interface Around { doc: ViewDoc; found: Map<string, NodeKey>; missing: string[]; unresolved: number; capped: number }

/** Returns graph of seeds with neighbors in `dirs` to `depth` levels. */
export async function buildAround(src: SeedSource, root: string, seeds: string[], dirs: ('in' | 'out')[], depth: number,
    opts: { maxNodes?: number; cancelled?: () => boolean } = {}): Promise<Around> {
    const stop = opts.cancelled ?? (() => false);
    const doc = emptyDoc('around', {});
    const acc: Record<NodeKey, GNode> = {};
    const found = new Map<string, NodeKey>();
    const bad = new Set<string>();
    for (const wait of [0, ...RETRY_S]) {
        const left = seeds.filter((s) => !found.has(s) && !bad.has(s));
        if (!left.length || stop()) break;
        if (wait) await sleep(wait);
        for (const s of left) {
            const spec = seedSpec(s);
            const file = spec ? path.resolve(root, spec.path) : '';
            if (!spec || !file.startsWith(`${root}${path.sep}`)) { bad.add(s); continue; }
            try { await fs.stat(file); } catch { bad.add(s); continue; }
            const key = await src.seedAt(file, spec, acc);
            if (key) found.set(s, key);
        }
    }
    doc.graph.nodes = { ...acc };
    doc.view.seeds = [...new Set(found.values())];
    let unresolved = 0, capped = 0;
    const doubted = new Map<string, number>();
    const asked = (key: NodeKey, dir: 'in' | 'out') => doc.explored?.[key] === dir || doc.explored?.[key] === 'both';
    const seen = new Set(doc.view.seeds);
    let level = doc.view.seeds.slice();
    for (let d = 0; d < depth && level.length && !capped && !stop(); d++) {
        let qs: Pair[] = level.flatMap((key) => dirs.filter((dir) => !asked(key, dir)).map((dir) => ({ key, dir })));
        for (const wait of [0, ...RETRY_S]) {
            if (!qs.length || stop()) break;
            if (wait) await sleep(wait);
            const r = await extendGraph(src, doc, qs, { mode: 'fresh', maxNodes: opts.maxNodes, external: false, doubted });
            doc.graph = r.graph;
            doc.explored = r.explored;
            capped += r.capped;
            qs = r.unresolved;
        }
        unresolved += qs.length;
        const at = new Set(level);
        const next: NodeKey[] = [];
        const take = (k: NodeKey) => { if (!seen.has(k) && !isContainer(doc.graph.nodes[k])) { seen.add(k); next.push(k); } };
        for (const e of doc.graph.edges) {
            if (dirs.includes('in') && at.has(e.to)) take(e.from);
            if (dirs.includes('out') && at.has(e.from)) take(e.to);
        }
        level = next;
    }
    return { doc, found, missing: seeds.filter((s) => !found.has(s)), unresolved, capped };
}
