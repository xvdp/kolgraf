import { describe, expect, it } from 'vitest';
import { boxTree, BoxNode } from '../src/core/boxes';
import { buildFixture, k } from './fixtures';

const labels = (b: BoxNode): string[] => [b.label, ...b.children.flatMap(labels)].filter(Boolean);

describe('Group Submodules', () => {
    // package moo: modules a, b; module c enters the view later
    const g = buildFixture([['moo.a:f', 'moo.b:g'], ['moo.b:g', 'moo.c:h']]);
    const opt = { enabled: true, modules: false, root: true };

    it('boxes every module of a grouped package, later ones included', () => {
        const first = boxTree([k('moo.a:f'), k('moo.b:g')], g.nodes, { ...opt, group: new Set(['dir:moo']) });
        expect(labels(first)).toEqual(['moo', 'a', 'b']);
        const later = boxTree([k('moo.a:f'), k('moo.b:g'), k('moo.c:h')], g.nodes, { ...opt, group: new Set(['dir:moo']) });
        expect(labels(later)).toEqual(['moo', 'a', 'b', 'c']);
    });

    it('keeps an ungrouped module in its package box', () => {
        const t = boxTree([k('moo.a:f'), k('moo.b:g'), k('moo.c:h')], g.nodes,
            { ...opt, group: new Set(['dir:moo']), ungroup: new Set([g.nodes[k('moo.b:g')].parent!]) });
        expect(labels(t)).toEqual(['moo', 'a', 'c']);
    });

    it('leaves modules unboxed without the rule', () => {
        expect(labels(boxTree([k('moo.a:f'), k('moo.b:g'), k('moo.c:h')], g.nodes, opt))).toEqual(['moo']);
    });
});
