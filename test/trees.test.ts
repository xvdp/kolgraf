import { describe, expect, it } from 'vitest';
import { DEFAULT_STYLE } from '../src/core/style';
import { callGraph, callersOf, components, drawTree, stackTree, treeDoc } from '../src/core/trees';
import { emptyDoc, parseDoc, serializeDoc } from '../src/core/viewdoc';
import { buildFixture, k } from './fixtures';

// app.main -> app.run -> core.step -> util.helper; app.main -> core.setup; tools.check -> util.shine; ext.go -> util.shine
const EDGES: [string, string][] = [
    ['moo.app:main', 'moo.app:run'], ['moo.app:run', 'moo.core:step'], ['moo.core:step', 'moo.util:helper'],
    ['moo.app:main', 'moo.core:setup'], ['moo.tools:check', 'moo.util:shine'], ['moo.ext:go', 'moo.util:shine'],
];

function doc(seeds: string[]) {
    const d = emptyDoc('trees', { seeds: seeds.map(k) });
    d.graph = buildFixture(EDGES);
    return d;
}

describe('call trees', () => {
    it('joins seeds by call paths and leaves the others alone', () => {
        const d = doc(['moo.util:helper', 'moo.app:run', 'moo.util:shine', 'moo.core:setup']);
        const vg = callGraph(d);
        expect(components(vg, d.view.seeds)).toEqual([[k('moo.util:helper'), k('moo.app:run')], [k('moo.util:shine')], [k('moo.core:setup')]]);
        // a common caller joins nothing: main calls run and setup
        expect(components(vg, [k('moo.core:setup'), k('moo.app:run')])).toEqual([[k('moo.core:setup')], [k('moo.app:run')]]);
        // depth bounds reach: run -> step -> helper is two calls
        expect(components(vg, [k('moo.util:helper'), k('moo.app:run')], 1)).toEqual([[k('moo.util:helper')], [k('moo.app:run')]]);
    });

    it('collects every caller', () => {
        const vg = callGraph(doc([]));
        expect([...callersOf(vg, [k('moo.util:helper')])].sort()).toEqual(
            [k('moo.app:main'), k('moo.app:run'), k('moo.core:step'), k('moo.util:helper')].sort());
        expect([...callersOf(vg, [k('moo.util:helper')], 1)].sort()).toEqual([k('moo.core:step'), k('moo.util:helper')].sort());
    });

    it('draws one tree per component with callers only', () => {
        const d = doc(['moo.util:helper', 'moo.app:run', 'moo.util:shine']);
        const [first, second] = components(callGraph(d), d.view.seeds);
        const a = drawTree(treeDoc(d, first, 'all'), DEFAULT_STYLE, [], true, 120, () => undefined);
        expect(a.text).toContain('helper()');
        expect(a.text).toContain('main()');
        expect(a.text).not.toContain('setup()');
        expect(a.text).not.toContain('shine()');
        expect(a.functions).toBe(4);
        const b = drawTree(treeDoc(d, second, 'all'), DEFAULT_STYLE, [], true, 120, (key) => `./x#${key}`);
        expect(b.text).toContain('check()');
        expect(b.text).toContain('go()');
        expect(b.pre).toContain('<b>');
    });

    it('draws ungrouped, then stacked, past the page width', () => {
        const d = doc(['moo.util:helper']);
        const tree = (w: number) => drawTree(treeDoc(d, [k('moo.util:helper')], 'all'), DEFAULT_STYLE, [], true, w, (key) => `./x#${key}`);
        const wide = tree(1000);
        expect(wide.layout).toBe('grouped');
        const flat = { ...d, view: { ...d.view, boxes: false } };
        const u = drawTree(treeDoc(flat, [k('moo.util:helper')], 'all'), DEFAULT_STYLE, [], true, 1000, () => undefined);
        expect(u.layout).toBe('ungrouped');
        expect(u.text).not.toContain('╭');
        expect(tree(wide.width - 1).layout).toBe(u.width < wide.width ? 'ungrouped' : 'stacked');
        const stacked = tree(Math.min(wide.width, u.width) - 1);
        expect(stacked.layout).toBe('stacked');
        expect(stacked.text.split('\n')).toEqual([
            'moo.util.helper()',
            '└── moo.core.step()',
            '    └── moo.app.run()',
            '        └── moo.app.main()',
        ]);
        expect(stacked.pre.split('\n')[0]).toBe(`<a href="./x#${k('moo.util:helper')}"><b>moo.util.helper()</b></a>`);
        expect(stacked.functions).toBe(4);
    });

    it('stacks a function once, repeats and loops marked', () => {
        const d = emptyDoc('loops', { seeds: [k('moo.a:low'), k('moo.a:mid')] });
        d.graph = buildFixture([['moo.a:top', 'moo.a:mid'], ['moo.a:mid', 'moo.a:low'], ['moo.a:top', 'moo.a:low'], ['moo.a:low', 'moo.a:top']]);
        const vg = callGraph(d);
        const st = stackTree(vg, d.view.seeds, Infinity, (key) => key.split('#')[1], () => undefined, () => false);
        expect(st.text.split('\n')).toEqual([
            'low',
            '├── mid',
            '│   └── top',
            '│       └── low ↻',
            '└── top ↑',
        ]);
        expect(st.functions).toBe(3);
    });



    it('keeps the commit of a commit view, drops anything else', () => {
        const d = emptyDoc('c', { seeds: [k('moo.util:helper')], static: true, at: 'abc1234def' });
        expect(parseDoc(serializeDoc(d)).view).toMatchObject({ static: true, at: 'abc1234def' });
        expect(parseDoc(serializeDoc({ ...d, view: { ...d.view, at: 'HEAD; rm -rf' } })).view.at).toBeUndefined();
    });
});
