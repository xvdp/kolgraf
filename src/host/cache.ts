/** @xvdp
 * Call cache per workspace folder, in memory for the session: language-server answers (one definition's incoming
 * or outgoing calls) with the node records they introduced; resolved definitions only. No file.
 *
 * Invalidation: a saved, renamed or externally changed file drops its definitions' outgoing entries and all incoming
 * entries (any change can add or remove a call into any definition).
 */
import { ancestors, GEdge, GNode, NodeKey } from '../core/model';

type Dir = 'in' | 'out';
const extOf = (uri: string) => /\.([A-Za-z0-9]+)$/.exec(uri)?.[1];
interface Entry { edges: GEdge[]; at: number; clamped?: number }   // clamped: full answer length when over the call limit

export class CallCache {
    private nodes = new Map<NodeKey, GNode>();
    private entries: Record<Dir, Map<NodeKey, Entry>> = { in: new Map(), out: new Map() };
    private files = new Set<string>();
    private exts = new Set<string>();       // file extensions of cached definitions

    ready(): Promise<void> { return Promise.resolve(); }

    /** Cached (`key`, `dir`) answer with its node and container records. */
    get(key: NodeKey, dir: Dir): { edges: GEdge[]; nodes: Record<NodeKey, GNode>; clamped?: number } | undefined {
        const e = this.entries[dir].get(key);
        if (!e) return undefined;
        const nodes: Record<NodeKey, GNode> = {};
        const take = (k: NodeKey) => {
            for (let n = this.nodes.get(k); n && !nodes[n.key]; n = n.parent ? this.nodes.get(n.parent) : undefined) nodes[n.key] = n;
        };
        take(key);
        for (const x of e.edges) { take(x.from); take(x.to); }
        return { edges: e.edges, nodes, clamped: e.clamped };
    }

    put(key: NodeKey, dir: Dir, edges: GEdge[], acc: Record<NodeKey, GNode>, clamped?: number): void {
        const keep = (k: NodeKey) => {
            const n = acc[k];
            if (!n) return;
            this.remember(k, n);
            if (n.uri) this.files.add(n.uri);
            for (const a of ancestors(acc, k)) if (acc[a]) this.remember(a, acc[a]);
        };
        keep(key);
        for (const e of edges) { keep(e.from); keep(e.to); }
        this.entries[dir].set(key, clamped ? { edges, at: Date.now(), clamped } : { edges, at: Date.now() });
    }

    private remember(k: NodeKey, n: GNode): void {
        this.nodes.set(k, n);
        const e = n.uri ? extOf(n.uri) : undefined;
        if (e) this.exts.add(e);
    }

    /** Forget one answer (asked again on next use). */
    drop(key: NodeKey, dir: Dir): void {
        this.entries[dir].delete(key);
    }

    /**
     * File change: drops its outgoing entries and all incoming entries; no-op for extensions without cached
     * definitions (logs, bytecode, build output).
     */
    invalidate(uri: string): void {
        const ext = extOf(uri);
        if (!this.files.has(uri) && ext !== undefined && !this.exts.has(ext)) return;
        for (const [k] of this.entries.out) if (this.nodes.get(k)?.uri === uri) this.entries.out.delete(k);
        this.entries.in.clear();
        this.files.delete(uri);
    }

    clear(): void {
        this.entries.in.clear();
        this.entries.out.clear();
    }
}
