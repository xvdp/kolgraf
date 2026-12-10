import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { exportCommit } from '../src/host/headless/archive';
import { HeadlessProvider } from '../src/host/headless/provider';
import { serverFor } from '../src/host/headless/servers';
import { buildAround } from '../src/host/levels';

// language servers run by kolgraf without VS Code (commit views); skipped where the server is absent
const root = mkdtempSync(path.join(tmpdir(), 'kolgraf-headless-'));
const write = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
write('moo/__init__.py', '');
write('moo/util.py', 'def helper(x):\n    return x\n');
write('moo/core.py', 'from .util import helper\n\n\nclass Engine:\n    def step(self):\n        return helper(2)\n\n\ndef run():\n    return Engine().step()\n');
write('web/tsconfig.json', '{ "compilerOptions": { "strict": true }, "include": ["*.ts"] }');
write('web/util.ts', 'export function helper(x: number) { return x; }\n');
write('web/app.ts', 'import { helper } from "./util";\nexport class Shoo {\n    run() { return helper(1); }\n}\nexport function main() { return new Shoo().run(); }\n');
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(!serverFor('py'))('headless pyright', () => {
    it('builds callers and called of a seed with live-view keys', async () => {
        const p = new HeadlessProvider(root);
        try {
            const a = await buildAround(p, root, ['moo/core.py#Engine.step'], ['in', 'out'], 2);
            const keys = Object.keys(a.doc.graph.nodes);
            expect(a.doc.view.seeds).toEqual(['py:moo/core.py#Engine.step']);
            expect(keys).toEqual(expect.arrayContaining(['py:moo/util.py#helper', 'py:moo/core.py#run', 'py:moo/core.py#Engine', 'dir:moo']));
            expect(a.doc.graph.nodes['py:moo/util.py#helper'].module).toBe('moo.util');
            const calls = a.doc.graph.edges.map((e) => `${e.from} -> ${e.to}`);
            expect(calls).toEqual(expect.arrayContaining(['py:moo/core.py#Engine.step -> py:moo/util.py#helper', 'py:moo/core.py#run -> py:moo/core.py#Engine.step']));
        } finally { await p.stop(); }
    }, 120_000);
});

describe.skipIf(!serverFor('ts'))('headless tsserver', () => {
    it('builds callers and called of a seed with live-view keys', async () => {
        const p = new HeadlessProvider(root);
        try {
            const a = await buildAround(p, root, ['web/app.ts#Shoo.run'], ['in', 'out'], 2);
            const calls = a.doc.graph.edges.map((e) => `${e.from} -> ${e.to}`);
            expect(a.doc.view.seeds).toEqual(['ts:web/app.ts#Shoo.run']);
            expect(calls).toEqual(expect.arrayContaining(['ts:web/app.ts#Shoo.run -> ts:web/util.ts#helper', 'ts:web/app.ts#main -> ts:web/app.ts#Shoo.run']));
        } finally { await p.stop(); }
    }, 120_000);
});

describe.skipIf(!serverFor('py'))('commit trees', () => {
    it('builds from the files of an older commit, repository untouched', async () => {
        const repo = mkdtempSync(path.join(tmpdir(), 'kolgraf-repo-'));
        const out = mkdtempSync(path.join(tmpdir(), 'kolgraf-commit-'));
        const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString().trim();
        const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); writeFileSync(path.join(repo, rel), text); };
        try {
            g('init', '-q', '-b', 'main');
            put('a.py', 'def old_helper():\n    return 1\n\n\ndef run():\n    return old_helper()\n');
            g('add', '-A'); g('commit', '-q', '-m', 'c0');
            const c0 = g('rev-parse', 'HEAD');
            put('a.py', 'def new_helper():\n    return 2\n\n\ndef run():\n    return new_helper()\n');
            g('commit', '-qam', 'c1');
            await exportCommit(repo, c0, out);
            const p = new HeadlessProvider(out);
            try {
                const a = await buildAround(p, out, ['a.py#run'], ['in', 'out'], 2);
                expect(a.doc.graph.edges.map((e) => `${e.from} -> ${e.to}`)).toEqual(['py:a.py#run -> py:a.py#old_helper']);
            } finally { await p.stop(); }
            expect(g('status', '--porcelain')).toBe('');
            expect(g('worktree', 'list').split('\n')).toHaveLength(1);
        } finally {
            rmSync(repo, { recursive: true, force: true });
            rmSync(out, { recursive: true, force: true });
        }
    }, 120_000);
});
