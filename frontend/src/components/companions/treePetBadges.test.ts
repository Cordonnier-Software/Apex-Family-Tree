import { describe, expect, it } from 'vitest';
import { householdBadges, type PlacedDatum } from './treePetBadges';

const at = (id: string, x: number, y: number, tid = id): PlacedDatum => ({
  x, y, tid, data: { id, data: { 'first name': id, 'last name': 'Carter' } },
});
const family = { id: 'fam', spouse1_id: 'robert', spouse2_id: 'linda' };
const counts = { persons: {}, households: { fam: 2 } };

describe('householdBadges', () => {
  it("finds an ancestor couple through the co-parent, in the family's partner order", () => {
    const linda = at('linda', 250, 0);
    const robert = { ...at('robert', 0, 0), coparent: linda };
    expect(householdBadges([robert, linda], [family], counts, false)).toEqual([
      { key: 'fam:linda|robert', familyId: 'fam', title: 'robert Carter & linda Carter', count: 2, x: 125, y: -20 },
    ]);
  });

  it('badges each place a duplicated couple is drawn, but a couple seen from both sides once', () => {
    const lindaA = at('linda', 250, 0, 'la');
    const robertA = { ...at('robert', 0, 0, 'ra'), spouses: [lindaA] };
    const lindaB = { ...at('linda', 250, 600, 'lb'), coparent: at('robert', 0, 600, 'rb') };
    const badges = householdBadges([robertA, { ...lindaA, coparent: robertA }, lindaB], [family], counts, false);
    expect(badges.map((b) => [b.x, b.y])).toEqual([[125, -20], [125, 580]]);
  });

  it('moves the badge off the line sideways when the tree runs horizontally', () => {
    const robert = { ...at('robert', 0, 0), spouses: [at('linda', 0, 150)] };
    expect(householdBadges([robert], [family], counts, true)[0]).toMatchObject({ x: -40, y: 75 });
  });

  it('draws nothing for a household without pets, or when pets are off', () => {
    const robert = { ...at('robert', 0, 0), spouses: [at('linda', 250, 0)] };
    expect(householdBadges([robert], [family], { persons: {}, households: {} }, false)).toEqual([]);
    expect(householdBadges([robert], [family], null, false)).toEqual([]);
  });
});
