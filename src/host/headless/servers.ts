/** @xvdp
 * Language servers for builds without VS Code (commit views). Family per language: one process per family.
 * Command: setting `kolgraf.headlessServers` (`{ "<family>": "<command> <args>" }`), else the first candidate on PATH.
 * TypeScript and JavaScript: tsserver.js of the VS Code installation (`tsserver` option), else `tsserver` on PATH.
 */
import { accessSync, constants } from 'node:fs';
import * as path from 'node:path';

export const FAMILY: Record<string, string> = { py: 'py', ts: 'ts', js: 'ts', rs: 'rs', go: 'go', c: 'c', cpp: 'c', cuda: 'c', objc: 'c', objcpp: 'c' };

const CANDIDATES: Record<string, [string, string[]][]> = {
    py: [['basedpyright-langserver', ['--stdio']], ['pyright-langserver', ['--stdio']]],
    rs: [['rust-analyzer', []]],
    go: [['gopls', []]],
    c: [['clangd', []]],
};

export interface ServerSpec { kind: 'lsp' | 'ts'; cmd: string; args: string[] }
export interface ServerOptions { servers?: Record<string, string>; tsserver?: string; node?: string }

/** Returns executable path of `cmd` on PATH, else undefined. */
export function which(cmd: string): string | undefined {
    if (path.isAbsolute(cmd)) return ok(cmd) ? cmd : undefined;
    const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
    for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
        for (const e of exts) { const p = path.join(dir, cmd + e); if (ok(p)) return p; }
    }
    return undefined;
}

function ok(p: string): boolean {
    try { accessSync(p, constants.X_OK); return true; } catch { return false; }
}

/** Returns server command of a language family, else undefined. */
export function serverFor(family: string, opts: ServerOptions = {}): ServerSpec | undefined {
    const set = opts.servers?.[family]?.trim().split(/\s+/).filter(Boolean);
    if (family === 'ts') {
        const script = set?.[0] ?? opts.tsserver ?? which('tsserver');
        return script ? { kind: 'ts', cmd: opts.node ?? which('node') ?? 'node', args: [script] } : undefined;
    }
    if (set?.length) { const cmd = which(set[0]); return cmd ? { kind: 'lsp', cmd, args: set.slice(1) } : undefined; }
    for (const [name, args] of CANDIDATES[family] ?? []) { const cmd = which(name); if (cmd) return { kind: 'lsp', cmd, args }; }
    return undefined;
}

/** Returns server names tried for a family (messages). */
export const candidatesOf = (family: string): string[] => (family === 'ts' ? ['tsserver'] : (CANDIDATES[family] ?? []).map(([n]) => n));
