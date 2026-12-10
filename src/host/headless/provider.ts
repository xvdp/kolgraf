/** @xvdp
 * Call source over language servers run by kolgraf (clients.ts) on a folder outside VS Code workspaces: a commit
 * exported by `git archive` (commitview.ts). No VS Code API; node keys, containers and module names as in
 * lsp.ts `describe` (file key `<lang>:<path>`, folder chain `dir:<path>`, Python packages by `__init__.py`, symbol
 * chain from document symbols). Definitions outside the folder: left out. Not covered: overload keys, cross-language
 * bindings (bridges.ts), implicit calls (implicit.ts), body hashes.
 */
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LANG, langOf, segments } from '../../core/langs';
import { GEdge, GNode, Kind, NodeKey } from '../../core/model';
import { SeedSpec } from '../seedspec';
import { CallClient, HItem, HSym, LspClient, Pos, Rng, TsClient } from './clients';
import { candidatesOf, FAMILY, serverFor, ServerOptions } from './servers';

/* secure tooling: calls kept per answer (lsp.ts MAX_CALLS). */
const MAX_CALLS = 5000;
// vscode.SymbolKind numbering
const K = { File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Constructor: 8, Enum: 9, Interface: 10, Function: 11,
    Variable: 12, Constant: 13, Object: 18, Struct: 22 };
const SCOPE = new Set([K.Class, K.Interface, K.Struct, K.Enum, K.Function, K.Method, K.Constructor, K.Namespace, K.Module, K.Package,
    K.Object, K.Variable, K.Constant]);

function kindOf(k: number): Kind {
    if (k === K.Method || k === K.Constructor) return 'method';
    if (k === K.Class || k === K.Interface || k === K.Struct) return 'class';
    return 'function';
}

const before = (a: Pos, b: Pos) => a.line < b.line || (a.line === b.line && a.character <= b.character);
const inside = (r: Rng, p: Pos) => before(r.start, p) && before(p, r.end);

function chainAt(syms: readonly HSym[], pos: Pos): HSym[] {
    const chain: HSym[] = [];
    let level: readonly HSym[] | undefined = syms;
    while (level?.length) {
        const s: HSym | undefined = level.find((x) => inside(x.range, pos));
        if (!s) break;
        chain.push(s);
        if (inside(s.selectionRange, pos)) break;
        level = s.children;
    }
    return chain.filter((s, i) => i === chain.length - 1 || SCOPE.has(s.kind));
}

function findQual(syms: readonly HSym[], parts: string[]): HSym | undefined {
    const queue = [...syms];
    while (queue.length) {
        const s = queue.shift()!;
        const seg = segments(s.name);
        if (seg.every((x, i) => parts[i] === x)) {
            if (seg.length === parts.length) return s;
            const hit = findQual(s.children, parts.slice(seg.length));
            if (hit) return hit;
        }
        if (!SCOPE.has(s.kind)) queue.push(...s.children);
    }
    return undefined;
}

export class HeadlessProvider {
    /** Language families without a server. */
    readonly missing = new Set<string>();
    private readonly clients = new Map<string, Promise<CallClient | undefined>>();
    private readonly items = new Map<NodeKey, HItem>();
    private readonly syms = new Map<string, Promise<HSym[]>>();

    constructor(private readonly root: string, private readonly opts: ServerOptions = {}) {}

    private client(file: string): Promise<CallClient | undefined> {
        const family = FAMILY[langOf(file)];
        if (!family) return Promise.resolve(undefined);
        let c = this.clients.get(family);
        if (!c) {
            const spec = serverFor(family, this.opts);
            if (!spec) this.missing.add(family);
            c = Promise.resolve(spec ? (spec.kind === 'ts' ? new TsClient(spec.cmd, spec.args[0], this.root) : new LspClient(spec.cmd, spec.args, this.root, langOf(file))) : undefined);
            this.clients.set(family, c);
        }
        return c;
    }

    /** Returns server names tried for families without a server. */
    missingServers(): string[] { return [...this.missing].map((f) => `${f}: ${candidatesOf(f).join(' or ')}`); }

    private symbols(file: string): Promise<HSym[]> {
        let p = this.syms.get(file);
        if (!p) {
            p = this.client(file).then((c) => c?.symbols(file) ?? []);
            this.syms.set(file, p);
        }
        return p;
    }

    private folders(reldir: string, py: boolean, acc: Record<NodeKey, GNode>): { key: NodeKey | null; pkg: string[] } {
        if (!reldir || reldir === '.') return { key: null, pkg: [] };
        const key = `dir:${reldir}`;
        const up = this.folders(path.posix.dirname(reldir) === '.' ? '' : path.posix.dirname(reldir), py, acc);
        const name = path.posix.basename(reldir);
        const isPkg = py && existsSync(path.join(this.root, reldir, '__init__.py'));
        const pkg = isPkg ? [...up.pkg, name] : [];
        if (!acc[key]) {
            acc[key] = { key, kind: isPkg ? 'package' : 'folder', name, qual: '', module: isPkg ? pkg.join('.') : reldir,
                parent: up.key, uri: pathToFileURL(path.join(this.root, reldir)).href, path: reldir };
        }
        return { key, pkg };
    }

    /** Adds `item` and its containers to `acc`; returns its key, undefined outside the folder. */
    async describe(item: HItem, acc: Record<NodeKey, GNode>): Promise<NodeKey | undefined> {
        const rel = path.relative(this.root, item.file).split(path.sep).join('/');
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
        const ext = path.posix.extname(rel).slice(1).toLowerCase();
        const lang = LANG[ext] ?? (ext || 'txt');
        const py = lang === 'py';
        const reldir = path.posix.dirname(rel);
        const dirs = this.folders(reldir === '.' ? '' : reldir, py, acc);
        const stem = path.posix.basename(rel, path.posix.extname(rel));
        const module = dirs.pkg.length ? [...dirs.pkg, stem].join('.') : rel.slice(0, rel.length - path.posix.extname(rel).length);
        const uri = pathToFileURL(item.file).href;
        const fileKey = `${lang}:${rel}`;
        if (!acc[fileKey]) acc[fileKey] = { key: fileKey, kind: py ? 'module' : 'file', name: stem, qual: '', module, parent: dirs.key, uri, path: rel, line: 0 };

        const moduleItem = item.kind === K.File || item.kind === K.Module;
        const chain = moduleItem ? [] : chainAt(await this.symbols(item.file), item.selectionRange.start);
        let parent = fileKey;
        let qual: string;
        let kind: Kind;
        const container = (segs: { name: string; sym: HSym; lead: boolean }[], i: number) => {
            const q = segs.slice(0, i + 1).map((x) => x.name).join('.');
            const ck = `${fileKey}#${q}`;
            const sym = segs[i].sym;
            if (!acc[ck]) acc[ck] = { key: ck, kind: segs[i].lead ? 'class' : kindOf(sym.kind), name: segs[i].name, qual: q, module, parent, uri, path: rel,
                line: sym.selectionRange.start.line, character: sym.selectionRange.start.character };
            parent = ck;
        };
        if (moduleItem) {
            qual = '<module>';
            kind = 'other';
        } else if (chain.length && inside(chain[chain.length - 1].selectionRange, item.selectionRange.start)) {
            const segs = chain.flatMap((s) => segments(s.name).map((name, j, all) => ({ name, sym: s, lead: j < all.length - 1 })));
            for (let i = 0; i < segs.length - 1; i++) container(segs, i);
            qual = segs.map((x) => x.name).join('.');
            kind = kindOf(chain[chain.length - 1].kind);
        } else {
            const segs = chain.flatMap((sym) => segments(sym.name).map((name, j, all) => ({ name, sym, lead: j < all.length - 1 })));
            for (let i = 0; i < segs.length; i++) container(segs, i);
            qual = [...segs.map((x) => x.name), ...segments(item.name)].join('.');
            kind = kindOf(item.kind);
        }
        const key = `${fileKey}#${qual}`;
        const name = qual.split('.').pop() || item.name;
        acc[key] = { key, kind, name, qual, module, parent, uri, path: rel, line: item.selectionRange.start.line,
            character: item.selectionRange.start.character, detail: item.detail || undefined };
        this.items.set(key, item);
        return key;
    }

    /** Returns key of a seed written by name or line (seedspec.ts) in `file`; undefined while unresolved. */
    async seedAt(file: string, spec: SeedSpec, acc: Record<NodeKey, GNode>): Promise<NodeKey | undefined> {
        const syms = await this.symbols(file);
        if (!syms.length) this.syms.delete(file);    // a loading server answers none: asked again
        let sym: HSym | undefined;
        if (spec.qual) sym = findQual(syms, spec.qual.split('.'));
        else if (spec.line) {
            const l = spec.line - 1;
            const deepest = (list: readonly HSym[]): HSym | undefined => {
                const s = list.find((x) => x.range.start.line <= l && l <= x.range.end.line);
                return s ? deepest(s.children) ?? s : undefined;
            };
            sym = deepest(syms);
        }
        const c = sym ? await this.client(file) : undefined;
        const items = c && sym ? await c.prepare(file, sym.selectionRange.start) : [];
        return items.length ? this.describe(items[0], acc) : undefined;
    }

    private async calls(key: NodeKey, acc: Record<NodeKey, GNode>, dir: 'in' | 'out'): Promise<GEdge[] | undefined> {
        const it = this.items.get(key);
        const c = it ? await this.client(it.file) : undefined;
        if (!it || !c) return undefined;
        const r = dir === 'in' ? await c.incoming(it) : await c.outgoing(it);
        if (!r) return undefined;
        const out: GEdge[] = [];
        for (const x of r.slice(0, MAX_CALLS)) {
            const k = await this.describe(x.item, acc);
            if (k) out.push(dir === 'in' ? { from: k, to: key, line: x.ranges[0]?.start.line } : { from: key, to: k, line: x.ranges[0]?.start.line });
        }
        return out;
    }

    outgoing(key: NodeKey, acc: Record<NodeKey, GNode>): Promise<GEdge[] | undefined> { return this.calls(key, acc, 'out'); }
    incoming(key: NodeKey, acc: Record<NodeKey, GNode>): Promise<GEdge[] | undefined> { return this.calls(key, acc, 'in'); }
    clampOf(): number | undefined { return undefined; }

    /** Stops every server process. */
    async stop(): Promise<void> {
        await Promise.all([...this.clients.values()].map(async (c) => (await c)?.stop()));
        this.clients.clear();
    }
}
