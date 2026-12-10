/** @xvdp
 * Call hierarchy clients without VS Code, one server process per language family and root folder.
 * LspClient: any LSP server with call hierarchy (pyright, basedpyright, rust-analyzer, gopls, clangd).
 * TsClient: tsserver protocol; document symbols and items converted as the VS Code TypeScript extension converts them
 * (documentSymbol.ts `convertNavTree`, callHierarchy.ts `fromProtocolCallHierarchyItem`), so keys match live views.
 * Positions: 0-based line and character. Symbol kinds: vscode.SymbolKind numbering (LSP kind - 1).
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LspConnection, TsConnection } from './rpc';

export interface Pos { line: number; character: number }
export interface Rng { start: Pos; end: Pos }
export interface HSym { name: string; kind: number; range: Rng; selectionRange: Rng; children: HSym[] }
export interface HItem { name: string; kind: number; file: string; range: Rng; selectionRange: Rng; detail?: string; raw: unknown }
export interface Call { item: HItem; ranges: Rng[] }

export interface CallClient {
    symbols(file: string): Promise<HSym[]>;
    prepare(file: string, pos: Pos): Promise<HItem[]>;
    /** Callers; undefined: no answer. */
    incoming(item: HItem): Promise<Call[] | undefined>;
    /** Called; undefined: no answer. */
    outgoing(item: HItem): Promise<Call[] | undefined>;
    stop(): Promise<void>;
}

const LANGUAGE_ID: Record<string, string> = { py: 'python', ts: 'typescript', js: 'javascript', rs: 'rust', go: 'go', c: 'c', cpp: 'cpp', cuda: 'cuda-cpp' };
const START_MS = 120_000;

// ---- LSP ------------------------------------------------------------------------------------------------

export class LspClient implements CallClient {
    private readonly conn: LspConnection;
    private readonly ready: Promise<boolean>;
    private readonly opened = new Set<string>();

    constructor(cmd: string, args: string[], root: string, private readonly lang: string) {
        const folders = [{ uri: pathToFileURL(root).href, name: path.basename(root) }];
        this.conn = new LspConnection(cmd, args, root, (method, params) => {
            if (method === 'workspace/configuration') return (params?.items ?? []).map(() => null);
            if (method === 'workspace/workspaceFolders') return folders;
            return null;
        });
        this.ready = this.conn.request('initialize', {
            processId: process.pid, rootUri: folders[0].uri, rootPath: root, workspaceFolders: folders,
            capabilities: {
                textDocument: { callHierarchy: {}, documentSymbol: { hierarchicalDocumentSymbolSupport: true } },
                workspace: { configuration: true, workspaceFolders: true },
            },
        }, START_MS).then((r) => { if (r) this.conn.notify('initialized', {}); return !!r; });
    }

    private async open(file: string): Promise<boolean> {
        if (!(await this.ready)) return false;
        if (!this.opened.has(file)) {
            this.opened.add(file);
            const text = await fs.readFile(file, 'utf8').catch(() => '');
            this.conn.notify('textDocument/didOpen', { textDocument: { uri: pathToFileURL(file).href, languageId: LANGUAGE_ID[this.lang] ?? this.lang, version: 1, text } });
        }
        return true;
    }

    async symbols(file: string): Promise<HSym[]> {
        if (!(await this.open(file))) return [];
        const r = await this.conn.request('textDocument/documentSymbol', { textDocument: { uri: pathToFileURL(file).href } });
        const conv = (s: any): HSym => ({ name: s.name, kind: s.kind - 1, range: s.range ?? s.location?.range,
            selectionRange: s.selectionRange ?? s.location?.range, children: (s.children ?? []).map(conv) });
        return Array.isArray(r) ? r.map(conv) : [];
    }

    private item(x: any): HItem {
        return { name: x.name, kind: x.kind - 1, file: fileURLToPath(x.uri), range: x.range, selectionRange: x.selectionRange, detail: x.detail, raw: x };
    }

    async prepare(file: string, pos: Pos): Promise<HItem[]> {
        if (!(await this.open(file))) return [];
        const r = await this.conn.request('textDocument/prepareCallHierarchy', { textDocument: { uri: pathToFileURL(file).href }, position: pos });
        return Array.isArray(r) ? r.filter((x) => x?.uri?.startsWith('file:')).map((x) => this.item(x)) : [];
    }

    async incoming(item: HItem): Promise<Call[] | undefined> {
        const r = await this.conn.request('callHierarchy/incomingCalls', { item: item.raw });
        if (r === undefined) return undefined;
        return (r ?? []).filter((c: any) => c.from?.uri?.startsWith('file:')).map((c: any) => ({ item: this.item(c.from), ranges: c.fromRanges ?? [] }));
    }

    async outgoing(item: HItem): Promise<Call[] | undefined> {
        const r = await this.conn.request('callHierarchy/outgoingCalls', { item: item.raw });
        if (r === undefined) return undefined;
        return (r ?? []).filter((c: any) => c.to?.uri?.startsWith('file:')).map((c: any) => ({ item: this.item(c.to), ranges: c.fromRanges ?? [] }));
    }

    async stop(): Promise<void> {
        if (await Promise.race([this.ready, new Promise((r) => setTimeout(() => r(false), 1000))])) {
            await this.conn.request('shutdown', null, 2000);
            this.conn.notify('exit', null);
        }
        setTimeout(() => this.conn.kill(), 500);
    }
}

// ---- tsserver -------------------------------------------------------------------------------------------

// ScriptElementKind => vscode.SymbolKind (typeConverters.SymbolKind.fromProtocolScriptElementKind; script => File)
const TS_KIND: Record<string, number> = {
    script: 0, module: 1, class: 4, method: 5, call: 5, index: 5, property: 6, getter: 6, setter: 6, constructor: 8, construct: 8,
    enum: 9, interface: 10, function: 11, 'local function': 11, var: 12, let: 12, const: 12, 'local var': 12, alias: 12,
    string: 14, 'enum member': 21, 'type parameter': 25,
};
// document symbols: documentSymbol.ts getSymbolKind (default Variable)
const TS_SYMBOL_KIND: Record<string, number> = {
    module: 1, class: 4, enum: 9, interface: 10, method: 5, property: 6, getter: 6, setter: 6, var: 12, const: 12, 'local var': 12,
    function: 11, 'local function': 11, construct: 8, constructor: 8,
};
const rngOf = (s: any): Rng => ({ start: { line: s.start.line - 1, character: s.start.offset - 1 }, end: { line: s.end.line - 1, character: s.end.offset - 1 } });
const contains = (r: Rng, p: Pos) => (p.line > r.start.line || (p.line === r.start.line && p.character >= r.start.character))
    && (p.line < r.end.line || (p.line === r.end.line && p.character <= r.end.character));
const intersects = (a: Rng, b: Rng) => contains(a, b.start) || contains(a, b.end) || contains(b, a.start);

export class TsClient implements CallClient {
    private readonly conn: TsConnection;
    private readonly opened = new Set<string>();

    /** `node`: Node.js or Electron binary (ELECTRON_RUN_AS_NODE); `script`: tsserver.js. */
    constructor(node: string, script: string, private readonly root: string) {
        this.conn = new TsConnection(node, [script, '--disableAutomaticTypingAcquisition', '--suppressDiagnosticEvents'], root, { ELECTRON_RUN_AS_NODE: '1' });
    }

    private async open(file: string): Promise<void> {
        if (this.opened.has(file)) return;
        this.opened.add(file);
        await this.conn.request('updateOpen', { openFiles: [{ file, projectRootPath: this.root }] }, START_MS);
    }

    async symbols(file: string): Promise<HSym[]> {
        await this.open(file);
        const tree = await this.conn.request('navtree', { file });
        const out: HSym[] = [];
        const include = (t: any) => t.kind !== 'alias' && !!t.text && t.text !== '<function>' && t.text !== '<class>';
        const convert = (into: HSym[], t: any): boolean => {
            let keep = include(t);
            if (!keep && !t.childItems?.length) return false;
            const children = new Set<any>(t.childItems ?? []);
            for (const span of t.spans ?? []) {
                const range = rngOf(span);
                const sel = t.nameSpan ? rngOf(t.nameSpan) : range;
                const label = t.kind === 'getter' ? `(get) ${t.text}` : t.kind === 'setter' ? `(set) ${t.text}` : t.text;
                const sym: HSym = { name: label, kind: TS_SYMBOL_KIND[t.kind] ?? 12, range, selectionRange: contains(range, sel.start) && contains(range, sel.end) ? sel : range, children: [] };
                for (const c of [...children]) {
                    if ((c.spans ?? []).some((s: any) => intersects(range, rngOf(s)))) {
                        keep = convert(sym.children, c) || keep;
                        children.delete(c);
                    }
                }
                if (keep) into.push(sym);
            }
            return keep;
        };
        for (const c of tree?.childItems ?? []) convert(out, c);
        return out;
    }

    private item(x: any): HItem {
        const fileItem = x.kind === 'script' || (x.kind === 'module' && x.selectionSpan?.start.line === 1 && x.selectionSpan?.start.offset === 1);
        return { name: fileItem ? path.basename(x.file) : x.name, kind: fileItem ? 0 : TS_KIND[x.kind] ?? 12, file: x.file,
            range: rngOf(x.span), selectionRange: rngOf(x.selectionSpan), detail: x.containerName, raw: x };
    }

    async prepare(file: string, pos: Pos): Promise<HItem[]> {
        await this.open(file);
        const r = await this.conn.request('prepareCallHierarchy', { file, line: pos.line + 1, offset: pos.character + 1 });
        return (Array.isArray(r) ? r : r ? [r] : []).map((x: any) => this.item(x));
    }

    private async calls(command: string, item: HItem, end: 'from' | 'to'): Promise<Call[] | undefined> {
        await this.open(item.file);
        const s = item.selectionRange.start;
        const r = await this.conn.request(command, { file: item.file, line: s.line + 1, offset: s.character + 1 });
        if (r === undefined) return undefined;
        return (r ?? []).map((c: any) => ({ item: this.item(c[end]), ranges: (c.fromSpans ?? []).map(rngOf) }));
    }

    incoming(item: HItem): Promise<Call[] | undefined> { return this.calls('provideCallHierarchyIncomingCalls', item, 'from'); }
    outgoing(item: HItem): Promise<Call[] | undefined> { return this.calls('provideCallHierarchyOutgoingCalls', item, 'to'); }

    async stop(): Promise<void> {
        await this.conn.request('exit', {}, 500);
        this.conn.kill();
    }
}
