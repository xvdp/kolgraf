/** @xvdp
 * Show Kolgraf at Commit... Trusted workspaces only (git runs). No window, no worktree.
 * Steps: definition at the cursor; commit from the file's history (`git log`, COMMITS entries); commit files exported
 * by `git archive` to a temporary folder; callers and called to `kolgraf.depth` levels from language servers run by
 * kolgraf on that folder (headless/); view saved to `<workspace folder>/.kolgraf/<name>@<commit>.kolgraf` with a fixed
 * graph (`view.static`, `view.at`) and opened; servers stopped, temporary folder removed.
 * Node URIs: repository paths. Sources and hovers: file text at the commit (`kolgraf-git:` documents, CommitContent).
 * Submodule contents: absent from `git archive`.
 */
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { GNode, NodeKey } from '../core/model';
import { serializeDoc, ViewDoc } from '../core/viewdoc';
import { KolgrafEditor, localOptions } from './editor';
import { exportCommit } from './headless/archive';
import { HeadlessProvider } from './headless/provider';
import { LeanProvider } from './lean';
import { buildAround } from './levels';
import { noLinks } from './safefs';
import { folderOf, kolgrafDir } from './style';

export const COMMIT_SCHEME = 'kolgraf-git';
const SHA = /^[0-9a-f]{7,64}$/;
const COMMITS = 200;

const git = (cwd: string, args: string[]): Promise<string> => new Promise((res, rej) =>
    execFile('git', args, { cwd, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }, (err, out) => (err ? rej(err) : res(out))));

/** Returns read-only document URI of a file at a commit. */
export function commitUri(file: vscode.Uri, sha: string): vscode.Uri {
    return file.with({ scheme: COMMIT_SCHEME, query: sha });
}

/** Provides file text at a commit (`git show <commit>:<path>`) for files inside workspace folders of trusted workspaces. */
export class CommitContent implements vscode.TextDocumentContentProvider {
    async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
        if (!vscode.workspace.isTrusted) throw new Error('kolgraf: sources at a commit need a trusted workspace');
        if (!SHA.test(uri.query)) throw new Error('kolgraf: not a commit hash');
        const file = uri.with({ scheme: 'file', query: '' });
        if (!vscode.workspace.getWorkspaceFolder(file)) throw new Error('kolgraf: file outside the workspace folders');
        // folder removed since the commit: nearest existing folder above
        let dir = path.dirname(file.fsPath);
        while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
        const top = (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
        const rel = path.relative(top, file.fsPath).split(path.sep).join('/');
        return git(top, ['show', `${uri.query}:${rel}`]);
    }
}

/** Returns view with node URIs moved from folder `from` to folder `to` (export -> repository). */
export function rebaseUris(doc: ViewDoc, from: string, to: vscode.Uri): ViewDoc {
    const a = `${vscode.Uri.file(from).toString()}/`, b = `${to.toString()}/`;
    for (const n of Object.values(doc.graph.nodes)) {
        if (!n.uri) continue;
        const u = vscode.Uri.parse(n.uri).toString();
        if (u.startsWith(a)) n.uri = b + u.slice(a.length);
    }
    return doc;
}

/** Writes and opens a commit view of the definition at the cursor. */
export async function treeAtCommit(editor: KolgrafEditor): Promise<void> {
    if (!vscode.workspace.isTrusted) throw new Error('trees at a commit need a trusted workspace (git runs)');
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.document.uri.scheme !== 'file') throw new Error('no file editor');
    const src = ed.document.uri;
    if (LeanProvider.isLean(src)) throw new Error('trees at a commit: Lean needs Lake build output');
    const items = await editor.provider.prepare(src, ed.selection.active);
    const acc: Record<NodeKey, GNode> = {};
    const key = items.length ? await editor.provider.describe(items[0], acc) : undefined;
    const node = key ? acc[key] : undefined;
    if (!node?.qual) throw new Error('no definition with call hierarchy at the cursor');
    const repo = (await git(path.dirname(src.fsPath), ['rev-parse', '--show-toplevel'])).trim();
    const rel = path.relative(repo, src.fsPath).split(path.sep).join('/');
    const log = await git(repo, ['log', '-n', String(COMMITS), '--format=%H%x09%ad%x09%s', '--date=short', '--', rel]);
    const picks = log.split('\n').filter(Boolean).map((l) => {
        const [sha, date, ...subject] = l.split('\t');
        return { label: `${sha.slice(0, 7)}  ${subject.join(' ')}`, description: date, sha };
    }).filter((p) => SHA.test(p.sha));
    if (!picks.length) throw new Error(`${rel}: no commits`);
    const pick = await vscode.window.showQuickPick(picks, { title: `kolgraf: ${node.qual} at commit`, matchOnDescription: true });
    if (!pick) return;
    const sha = pick.sha, short = sha.slice(0, 7);
    try { await git(repo, ['cat-file', '-e', `${sha}:${rel}`]); } catch { throw new Error(`${rel} absent at ${short}`); }

    const cfg = vscode.workspace.getConfiguration('kolgraf', src);
    const depth = cfg.get<number>('depth') ?? 3;
    const name = `${node.name}@${short}`;
    const tsserver = path.join(vscode.env.appRoot, 'extensions', 'node_modules', 'typescript', 'lib', 'tsserver.js');
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'kolgraf-commit-')));
    const headless = new HeadlessProvider(tmp, { servers: cfg.get<Record<string, string>>('headlessServers') ?? {},
        tsserver: existsSync(tsserver) ? tsserver : undefined, node: process.execPath });
    let doc: ViewDoc | undefined;
    try {
        doc = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
            title: `kolgraf: ${node.qual} at ${short}` }, async (progress, token) => {
            progress.report({ message: 'exporting files' });
            await exportCommit(repo, sha, tmp);
            progress.report({ message: 'asking language servers' });
            const a = await buildAround(headless, tmp, [`${rel}#${node.qual}`], ['in', 'out'], depth,
                { maxNodes: cfg.get<number>('maxNodes') ?? 400, cancelled: () => token.isCancellationRequested });
            if (token.isCancellationRequested) return undefined;
            if (!a.doc.view.seeds.length) {
                const why = headless.missing.size ? `no language server (${headless.missingServers().join('; ')}; setting kolgraf.headlessServers)` : 'unknown to the language server';
                throw new Error(`${name}: ${why}`);
            }
            return a.doc;
        });
    } finally {
        await headless.stop();
        await fs.rm(tmp, { recursive: true, force: true });
    }
    if (!doc) return;
    rebaseUris(doc, tmp, vscode.Uri.file(repo));
    const folder = folderOf(src);
    doc.name = name;
    Object.assign(doc.view, { direction: 'both', arrange: 'grow', depth, depthUp: 1, depthDown: 1, between: true, open: {}, static: true, at: sha });
    localOptions(doc, await editor.styles.get(folder), vscode.workspace.getConfiguration('kolgraf', folder));
    doc.commit = short;
    doc.updated = new Date().toISOString();
    const dir = kolgrafDir(folder);
    await noLinks(folder, dir);
    await vscode.workspace.fs.createDirectory(dir);
    const stem = name.replace(/[^\w.@-]+/g, '_');
    let target = vscode.Uri.joinPath(dir, `${stem}.kolgraf`);
    for (let i = 2; existsSync(target.fsPath); i++) target = vscode.Uri.joinPath(dir, `${stem}-${i}.kolgraf`);
    await noLinks(folder, target);
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(serializeDoc(doc)));
    await vscode.commands.executeCommand('vscode.openWith', target, KolgrafEditor.viewType, { viewColumn: vscode.ViewColumn.Beside });
}
