import type { TreeFamily, TreePerson } from '@/stores/canvasStore';

/**
 * Names how one person in the tree is related to another: "sister",
 * "2nd cousin twice removed", "3× great-grandfather", "wife's grandmother".
 *
 * Works only on the people and families it is given -- for the tree page,
 * the fetched walk around the focus person. Anyone drawn on the chart is in
 * that walk, and so is the path between them, so it is enough for a hover.
 */

type Sex = TreePerson['sex'];

export type Relationship =
  /** "{focus}'s {term}" -- e.g. Alex's 2nd cousin, Alex's wife's grandmother. */
  | { kind: 'of'; term: string }
  /** "{term} of {focus}'s {relative}" -- e.g. husband of Alex's 1st cousin. */
  | { kind: 'spouse-of'; term: string; relative: string }
  /** Connected, but by more than one marriage. */
  | { kind: 'by-marriage' };

interface Graph {
  sex: Map<string, Sex>;
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
  spouses: Map<string, string[]>;
}

export function buildKinshipGraph(persons: TreePerson[], families: TreeFamily[]): Graph {
  const sex = new Map(persons.map((p) => [p.id, p.sex]));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const spouses = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, value: string) => {
    const list = map.get(key) ?? [];
    if (!list.includes(value)) list.push(value);
    map.set(key, list);
  };

  for (const f of families) {
    const couple = [f.spouse1_id, f.spouse2_id].filter((id): id is string => !!id && sex.has(id));
    if (couple.length === 2) {
      push(spouses, couple[0], couple[1]);
      push(spouses, couple[1], couple[0]);
    }
    for (const child of f.children_ids) {
      if (!sex.has(child)) continue;
      for (const parent of couple) {
        push(parents, child, parent);
        push(children, parent, child);
      }
    }
  }
  return { sex, parents, children, spouses };
}

/** Every ancestor of a person (and the person, at 0), at the nearest depth. */
function ancestors(g: Graph, id: string): Map<string, number> {
  const depth = new Map([[id, 0]]);
  let frontier = [id];
  for (let d = 1; frontier.length > 0; d++) {
    const next: string[] = [];
    for (const p of frontier) {
      for (const parent of g.parents.get(p) ?? []) {
        if (depth.has(parent)) continue;
        depth.set(parent, d);
        next.push(parent);
      }
    }
    frontier = next;
  }
  return depth;
}

interface Blood {
  /** Generations from the focus person up to the common ancestor. */
  up: number;
  /** Generations from the other person up to the common ancestor. */
  down: number;
  /** Shares only one of the two ancestors at the meeting point. */
  half: boolean;
}

/**
 * Whether a collateral line meets through half-siblings: the two children of
 * the common ancestor, one on each line, each have two parents recorded and
 * they are not the same two. A missing parent is not evidence of a half
 * relationship, so a single recorded parent counts as full.
 */
function isHalf(
  g: Graph,
  a: Map<string, number>,
  b: Map<string, number>,
  meet: { up: number; down: number; via: string },
): boolean {
  const childOf = (line: Map<string, number>, depth: number) =>
    [...line].find(([id, d]) => d === depth && (g.parents.get(id) ?? []).includes(meet.via))?.[0];
  const x = childOf(a, meet.up - 1);
  const y = childOf(b, meet.down - 1);
  if (!x || !y) return false;
  const px = g.parents.get(x) ?? [];
  const py = g.parents.get(y) ?? [];
  return px.length === 2 && py.length === 2 && !px.every((p) => py.includes(p));
}

/**
 * The closest blood relationship, if any: the common ancestor with the
 * fewest steps in all, preferring the more even split on a tie. With pedigree
 * collapse there can be several; the closest is the one people mean.
 */
function blood(g: Graph, focus: string, other: string): Blood | null {
  const a = ancestors(g, focus);
  const b = ancestors(g, other);
  let best: (Blood & { via: string }) | null = null;
  for (const [id, up] of a) {
    const down = b.get(id);
    if (down === undefined) continue;
    const better =
      !best ||
      up + down < best.up + best.down ||
      (up + down === best.up + best.down && Math.abs(up - down) < Math.abs(best.up - best.down));
    if (better) best = { up, down, half: false, via: id };
  }
  if (best && best.up > 0 && best.down > 0) best.half = isHalf(g, a, b, best);
  return best;
}

const ordinal = (n: number) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
};

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

const bySex = (sex: Sex | undefined, male: string, female: string, other: string) =>
  sex === 'M' ? male : sex === 'F' ? female : other;

/** "", "great-", "2× great-" ... for n extra generations past grand-. */
const greats = (n: number) => (n <= 0 ? '' : n === 1 ? 'great-' : `${n}× great-`);

/** The blood term for `other`, seen from the focus person. */
function bloodTerm(rel: Blood, sex: Sex | undefined): string {
  const { up, down, half } = rel;
  const h = half ? 'half-' : '';

  if (down === 0) {
    const base = bySex(sex, 'father', 'mother', 'parent');
    return up === 1 ? base : `${greats(up - 2)}grand${base}`;
  }
  if (up === 0) {
    const base = bySex(sex, 'son', 'daughter', 'child');
    if (down === 1) return base;
    const grand = bySex(sex, 'grandson', 'granddaughter', 'grandchild');
    return `${greats(down - 2)}${grand}`;
  }
  if (up === 1 && down === 1) return h + bySex(sex, 'brother', 'sister', 'sibling');
  if (up === 1) {
    return `${h}${greats(down - 2)}${bySex(sex, 'nephew', 'niece', 'niece or nephew')}`;
  }
  if (down === 1) {
    return `${h}${greats(up - 2)}${bySex(sex, 'uncle', 'aunt', 'aunt or uncle')}`;
  }
  const degree = Math.min(up, down) - 1;
  const removed = Math.abs(up - down);
  const cousin = `${h}${ordinal(degree)} cousin`;
  return removed === 0 ? cousin : `${cousin} ${times(removed)} removed`;
}

const spouseTerm = (sex: Sex | undefined) => bySex(sex, 'husband', 'wife', 'spouse');

/** Is the blood relationship exactly one step of this shape? */
const is = (rel: Blood, up: number, down: number) => rel.up === up && rel.down === down;

/**
 * How `otherId` is related to `focusId`, or null when they are the same
 * person or not connected in the data given.
 */
export function describeRelationship(g: Graph, focusId: string, otherId: string): Relationship | null {
  if (focusId === otherId || !g.sex.has(focusId) || !g.sex.has(otherId)) return null;
  const sex = g.sex.get(otherId);

  const focusSpouses = g.spouses.get(focusId) ?? [];
  if (focusSpouses.includes(otherId)) return { kind: 'of', term: spouseTerm(sex) };

  const direct = blood(g, focusId, otherId);
  if (direct) return { kind: 'of', term: bloodTerm(direct, sex) };

  // The focus person's spouse's relatives: in-laws, stepchildren, and
  // otherwise "wife's grandmother".
  for (const spouse of focusSpouses) {
    const rel = blood(g, spouse, otherId);
    if (!rel) continue;
    if (is(rel, 1, 0)) return { kind: 'of', term: bySex(sex, 'father', 'mother', 'parent') + '-in-law' };
    if (is(rel, 1, 1)) return { kind: 'of', term: bySex(sex, 'brother', 'sister', 'sibling') + '-in-law' };
    if (is(rel, 0, 1)) return { kind: 'of', term: bySex(sex, 'stepson', 'stepdaughter', 'stepchild') };
    return { kind: 'of', term: `${spouseTerm(g.sex.get(spouse))}'s ${bloodTerm(rel, sex)}` };
  }

  // Married to one of the focus person's relatives: step-parents, in-laws,
  // and otherwise "husband of Alex's 1st cousin".
  for (const spouse of g.spouses.get(otherId) ?? []) {
    const rel = blood(g, focusId, spouse);
    if (!rel) continue;
    if (is(rel, 1, 0)) return { kind: 'of', term: bySex(sex, 'stepfather', 'stepmother', 'step-parent') };
    if (is(rel, 1, 1)) return { kind: 'of', term: bySex(sex, 'brother', 'sister', 'sibling') + '-in-law' };
    if (is(rel, 0, 1)) return { kind: 'of', term: bySex(sex, 'son', 'daughter', 'child') + '-in-law' };
    return { kind: 'spouse-of', term: spouseTerm(sex), relative: bloodTerm(rel, g.sex.get(spouse)) };
  }

  return connected(g, focusId, otherId) ? { kind: 'by-marriage' } : null;
}

function connected(g: Graph, from: string, to: string): boolean {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (id === to) return true;
    for (const next of [
      ...(g.parents.get(id) ?? []),
      ...(g.children.get(id) ?? []),
      ...(g.spouses.get(id) ?? []),
    ]) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/** The relationship as a sentence fragment about the focus person. */
export function relationshipPhrase(rel: Relationship, focusName: string): string {
  switch (rel.kind) {
    case 'of':
      return `${focusName}'s ${rel.term}`;
    case 'spouse-of':
      return `${capitalise(rel.term)} of ${focusName}'s ${rel.relative}`;
    case 'by-marriage':
      return `Related to ${focusName} by marriage`;
  }
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
