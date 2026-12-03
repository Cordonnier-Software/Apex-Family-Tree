import { describe, expect, it } from 'vitest';
import type { TreeFamily, TreePerson } from '@/stores/canvasStore';
import { buildKinshipGraph, describeRelationship, relationshipPhrase } from './kinship';

const people: TreePerson[] = [];
const families: TreeFamily[] = [];

function person(id: string, sex: TreePerson['sex']) {
  people.push({
    id, given_name: id, surname: null, sex, birth_date: null, death_date: null,
    is_living: false, is_private: false, photo_url: null,
  });
}
function family(id: string, a: string | null, b: string | null, children: string[]) {
  families.push({ id, spouse1_id: a, spouse2_id: b, children_ids: children, marriage_date: null });
}

/*
 * Five generations down from gg-grandparents G1 + G2:
 *
 *   G1 = G2
 *     ├── A1 = A2 ── P1 = P2 ── focus(M) = Wife ── Kid ── GKid ── GGKid
 *     │              │   └── Sis(F) = SisH(M) ── Niece(F)
 *     │              │   └── HalfBro(M)  (P1 with Other)
 *     │              └── Aunt(F)
 *     │                    └── Cous(M)
 *     └── B1 ── C1 ── D1(F)                       (2nd cousin line)
 *                      └── E1(M)                  (2nd cousin once removed)
 *   WifeDad(M) = WifeMom ── Wife, WifeSis(F)
 */
for (const [id, sex] of [
  ['G1', 'M'], ['G2', 'F'], ['A1', 'M'], ['A2', 'F'], ['B1', 'M'], ['P1', 'M'], ['P2', 'F'],
  ['Aunt', 'F'], ['Cous', 'M'], ['C1', 'F'], ['D1', 'F'], ['E1', 'M'], ['focus', 'M'],
  ['Wife', 'F'], ['Sis', 'F'], ['SisH', 'M'], ['Niece', 'F'], ['Other', 'F'], ['HalfBro', 'M'],
  ['Kid', 'U'], ['GKid', 'M'], ['GGKid', 'F'], ['WifeDad', 'M'], ['WifeMom', 'F'],
  ['WifeSis', 'F'], ['Step', 'M'], ['Stranger', 'M'], ['AuntH', 'M'], ['CousW', 'F'],
] as const) person(id, sex);

family('g', 'G1', 'G2', ['A1', 'B1']);
family('a', 'A1', 'A2', ['P1', 'Aunt']);
family('b', 'B1', null, ['C1']);
family('c', null, 'C1', ['D1']);
family('d', null, 'D1', ['E1']);
family('p', 'P1', 'P2', ['focus', 'Sis']);
family('p-other', 'P1', 'Other', ['HalfBro']);
family('aunt', 'AuntH', 'Aunt', ['Cous']);
family('cous', 'Cous', 'CousW', []);
family('me', 'focus', 'Wife', ['Kid']);
family('kid', 'Kid', null, ['GKid']);
family('gkid', 'GKid', null, ['GGKid']);
family('sis', 'SisH', 'Sis', ['Niece']);
family('wife', 'WifeDad', 'WifeMom', ['Wife', 'WifeSis']);
family('step', 'Step', 'P2', []);

const g = buildKinshipGraph(people, families);
const term = (other: string) => {
  const rel = describeRelationship(g, 'focus', other);
  return rel ? relationshipPhrase(rel, 'Alex') : null;
};

describe('describeRelationship', () => {
  it('names direct ancestors, with ×-greats past great-', () => {
    expect(term('P1')).toBe("Alex's father");
    expect(term('A2')).toBe("Alex's grandmother");
    expect(term('G1')).toBe("Alex's great-grandfather");
  });

  it('names descendants, neutral when sex is unknown', () => {
    expect(term('Kid')).toBe("Alex's child");
    expect(term('GKid')).toBe("Alex's grandson");
    expect(term('GGKid')).toBe("Alex's great-granddaughter");
  });

  it('names siblings, half-siblings, nieces and aunts', () => {
    expect(term('Sis')).toBe("Alex's sister");
    expect(term('HalfBro')).toBe("Alex's half-brother");
    expect(term('Niece')).toBe("Alex's niece");
    expect(term('Aunt')).toBe("Alex's aunt");
    expect(term('B1')).toBe("Alex's great-uncle");
  });

  it('names cousins by degree and removal', () => {
    expect(term('Cous')).toBe("Alex's 1st cousin");
    expect(term('C1')).toBe("Alex's 1st cousin once removed");
    expect(term('D1')).toBe("Alex's 2nd cousin");
    expect(term('E1')).toBe("Alex's 2nd cousin once removed");
  });

  it('does not call a sibling "half" just because one parent is missing', () => {
    // B1's family records only one parent; C1 and A1's line meet at G1 alone
    // for D1, yet that is a full 2nd cousin.
    expect(term('D1')).not.toMatch(/half/);
  });

  it('names the spouse and the spouse\'s family', () => {
    expect(term('Wife')).toBe("Alex's wife");
    expect(term('WifeDad')).toBe("Alex's father-in-law");
    expect(term('WifeSis')).toBe("Alex's sister-in-law");
  });

  it('names people married into the family', () => {
    expect(term('SisH')).toBe("Alex's brother-in-law");
    expect(term('Step')).toBe("Alex's stepfather");
    expect(term('AuntH')).toBe("Husband of Alex's aunt");
    expect(term('CousW')).toBe("Wife of Alex's 1st cousin");
  });

  it('returns null for the focus person and for strangers', () => {
    expect(describeRelationship(g, 'focus', 'focus')).toBeNull();
    expect(describeRelationship(g, 'focus', 'Stranger')).toBeNull();
  });
});

describe('describeRelationship, deep lines', () => {
  it('counts greats past two as N×, and cousins removed many times', () => {
    const ps: TreePerson[] = [];
    const fs: TreeFamily[] = [];
    const add = (id: string, sex: TreePerson['sex']) =>
      ps.push({
        id, given_name: id, surname: null, sex, birth_date: null, death_date: null,
        is_living: false, is_private: false, photo_url: null,
      });
    // Two lines down from one couple: L0..L6 and R1..R2.
    add('top1', 'M');
    add('top2', 'F');
    for (let i = 1; i <= 6; i++) add(`L${i}`, 'M');
    for (let i = 1; i <= 3; i++) add(`R${i}`, 'F');
    fs.push({ id: 'top', spouse1_id: 'top1', spouse2_id: 'top2', children_ids: ['L1', 'R1'], marriage_date: null });
    for (let i = 1; i < 6; i++) {
      fs.push({ id: `l${i}`, spouse1_id: `L${i}`, spouse2_id: null, children_ids: [`L${i + 1}`], marriage_date: null });
    }
    for (let i = 1; i < 3; i++) {
      fs.push({ id: `r${i}`, spouse1_id: null, spouse2_id: `R${i}`, children_ids: [`R${i + 1}`], marriage_date: null });
    }
    const deep = buildKinshipGraph(ps, fs);
    const t = (a: string, b: string) => {
      const rel = describeRelationship(deep, a, b);
      return rel?.kind === 'of' ? rel.term : rel;
    };
    expect(t('L6', 'top1')).toBe('4× great-grandfather');
    expect(t('L6', 'R3')).toBe('2nd cousin 3 times removed');
    expect(t('R3', 'L6')).toBe('2nd cousin 3 times removed');
    // Sister of a 3× great-grandfather: one more generation of great-.
    expect(t('L6', 'R1')).toBe('4× great-aunt');
  });
});
