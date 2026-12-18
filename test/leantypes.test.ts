import { describe, expect, it } from 'vitest';
import { buildScene, frontierOf } from '../src/core/scene';
import { DEFAULT_STYLE } from '../src/core/style';
import { fixtureDoc, k } from './fixtures';

// shoo => Complex (a type that is also the namespace of its members), shoo => Complex.re (a data field),
// shoo => Complex.exp (a member function), shoo => magoo, magoo => Nat
const E: [string, string][] = [
    ['foo.ghoul:shoo', 'aloo.patata:Complex'],
    ['foo.ghoul:shoo', 'aloo.patata:Complex.re'],
    ['foo.ghoul:shoo', 'aloo.patata:Complex.exp'],
    ['foo.ghoul:shoo', 'foo.ghoul:magoo'],
    ['foo.ghoul:magoo', 'scoobie:Nat'],
];
const names = (keys: Iterable<string>) => [...keys].map((x) => x.slice(x.indexOf('#') + 1)).sort();

describe('Lean types and data fields as symbols (view.leanTypes)', () => {
    const style = { ...DEFAULT_STYLE, boxes: { ...DEFAULT_STYLE.boxes, enabled: false } };
    const shoo = k('foo.ghoul:shoo'), magoo = k('foo.ghoul:magoo'), complex = k('aloo.patata:Complex'), nat = k('scoobie:Nat');
    const re = k('aloo.patata:Complex.re');
    const doc = (leanTypes?: 'nodes') => {
        const d = fixtureDoc(E, { arrange: 'auto', seeds: [shoo], depthUp: 0, depthDown: 2, ...(leanTypes ? { leanTypes } : {}) });
        d.graph.nodes[complex].leanType = true;
        d.graph.nodes[nat].leanType = true;
        d.graph.nodes[re].leanField = true;
        return d;
    };

    it('default: types and data fields leave the graph, other members stay, users list them as symbols with their keys', () => {
        const sc = buildScene(doc(), style);
        expect(names(sc.vg.nodes.keys())).toEqual(['Complex.exp', 'magoo', 'shoo']);
        expect(sc.decor.get(shoo)?.types).toEqual([{ key: complex, text: 'ℂ' }, { key: re, text: 'Re' }]);
        expect(sc.decor.get(shoo)?.post).toBe(' ℂ Re');
        expect(sc.decor.get(magoo)?.types).toEqual([{ key: nat, text: 'ℕ' }]);
    });

    it('nodes: types drawn as vertices, no symbols', () => {
        const sc = buildScene(doc('nodes'), style);
        expect(names(sc.vg.nodes.keys())).toEqual(['Complex', 'Complex.exp', 'Complex.re', 'Nat', 'magoo', 'shoo']);
        expect(sc.decor.get(shoo)?.types).toBeUndefined();
    });

    it('a type as seed stays a vertex', () => {
        const d = doc();
        d.view.seeds = [shoo, complex];
        expect(names(buildScene(d, style).vg.nodes.keys())).toContain('Complex');
    });

    it('symbols: written uses first, uses without a source line (kernel terms) after, statement before proof', () => {
        const d = doc();
        const edge = (to: string) => d.graph.edges.find((e) => e.from === shoo && e.to === to)!;
        delete edge(complex).line;
        edge(complex).part = 'value';
        delete edge(re).line;
        edge(re).part = 'type';
        d.graph.edges.push({ from: shoo, to: nat, line: 40 });
        expect(buildScene(d, style).decor.get(shoo)?.post).toBe(' ℕ Re ℂ');
    });
});

/** Fixture doc with `lean:` keys (host/lean.ts key form), one layer at a time. */
function leanDoc(edges: [string, string][], view: Parameters<typeof fixtureDoc>[1]) {
    const d = fixtureDoc(edges, { arrange: 'grow', ...view });
    const rk = (x: string) => x.replace(/^py:/, 'lean:');
    d.graph.nodes = Object.fromEntries(Object.values(d.graph.nodes).map((n) => [rk(n.key), { ...n, key: rk(n.key), parent: n.parent && rk(n.parent) }]));
    d.graph.edges = d.graph.edges.map((e) => ({ ...e, from: rk(e.from), to: rk(e.to) }));
    d.view.seeds = d.view.seeds.map(rk);
    d.view.open = Object.fromEntries(Object.entries(d.view.open ?? {}).map(([x, s]) => [rk(x), s]));
    d.explored = Object.fromEntries(Object.entries(d.explored ?? {}).map(([x, s]) => [rk(x), s]));
    return d;
}

describe('Lean uses of declarations revealed by their callers side', () => {
    // seed shoo; callers magoo => shoo, zoinks => magoo; magoo => Nat, zoinks => Real; vendor (external) => shoo
    const E: [string, string][] = [
        ['foo.ghoul:magoo', 'foo.ghoul:shoo'],
        ['foo.ghoul:zoinks', 'foo.ghoul:magoo'],
        ['foo.ghoul:magoo', 'scoobie:Nat'],
        ['foo.ghoul:zoinks', 'scoobie:Real'],
        ['aloo.vendor:boop', 'foo.ghoul:shoo'],
    ];
    const L = (id: string) => k(id).replace(/^py:/, 'lean:');
    const shoo = L('foo.ghoul:shoo'), magoo = L('foo.ghoul:magoo'), zoinks = L('foo.ghoul:zoinks'), boop = L('aloo.vendor:boop');
    const nat = L('scoobie:Nat'), real = L('scoobie:Real');
    const style = { ...DEFAULT_STYLE, boxes: { ...DEFAULT_STYLE.boxes, enabled: false } };
    const doc = (leanTypes?: 'nodes') => {
        const d = leanDoc(E, { seeds: [shoo], direction: 'in', open: { [shoo]: 'up', [magoo]: 'up' }, ...(leanTypes ? { leanTypes } : {}) });
        d.graph.nodes[nat].leanType = true;
        d.graph.nodes[real].leanType = true;
        d.graph.nodes[boop].external = true;
        // callers fetched by their users' `in` answers only
        d.explored = { [shoo]: 'in', [magoo]: 'in', [zoinks]: 'in' };
        return d;
    };
    const pairs = (d: ReturnType<typeof doc>) => frontierOf(d, [], true).map((q) => `${q.dir}:${q.key.slice(q.key.indexOf('#') + 1)}`).sort();

    it('frontier: each drawn declaration of the package asks its uses, external code and types do not', () => {
        expect(pairs(doc())).toEqual(['in:boop', 'in:magoo', 'in:shoo', 'in:zoinks', 'out:magoo', 'out:shoo', 'out:zoinks']);
    });

    it('frontier: the same graph with language-server keys asks the calls of the seed only', () => {
        const d = fixtureDoc(E, { arrange: 'grow', seeds: [k('foo.ghoul:shoo')], direction: 'in', open: { [k('foo.ghoul:shoo')]: 'up', [k('foo.ghoul:magoo')]: 'up' } });
        expect(frontierOf(d, [], true).filter((q) => q.dir === 'out').map((q) => q.key)).toEqual([k('foo.ghoul:shoo')]);
    });

    it('symbols: callers revealed upward list the types of their uses', () => {
        const sc = buildScene(doc(), style);
        expect(sc.decor.get(magoo)?.post).toBe(' ℕ');
        expect(sc.decor.get(zoinks)?.post).toBe(' ℝ');
    });

    it('nodes: types of callers revealed upward drawn below them, no side to open, no request', () => {
        const d = doc('nodes');
        const sc = buildScene(d, style);
        expect(names(sc.vg.nodes.keys())).toEqual(['Nat', 'Real', 'boop', 'magoo', 'shoo', 'zoinks']);
        expect(pairs(d).filter((p) => p.endsWith(':Nat') || p.endsWith(':Real'))).toEqual([]);
    });
});
