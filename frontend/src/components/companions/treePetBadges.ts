/**
 * Pet badges on the family-chart tree (#50).
 *
 * family-chart owns the tree's DOM, so the badges are plain elements added to
 * it rather than React components: a person's badge inside their card, which
 * then moves with the card, and a household's in the cards layer at the
 * midpoint between the two partners' cards. Neither changes the layout, so
 * turning pets on or off never moves a card.
 */

export interface PetCounts {
  persons: Record<string, number>;
  households: Record<string, number>;
}

export type PetBadgeTarget =
  | { kind: 'person'; id: string; title: string }
  | { kind: 'household'; id: string; title: string };

export const PERSON_BADGE_CLASS = 'aft-pet-badge';
export const HOUSEHOLD_LAYER_CLASS = 'aft-pet-households';

/* The paw from CompanionRow, as markup: these badges live outside React. */
const PAW_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" focusable="false">
<ellipse cx="6" cy="9" rx="2.2" ry="2.8" fill="currentColor"/><ellipse cx="10" cy="5.5" rx="2.2" ry="2.8" fill="currentColor"/>
<ellipse cx="14" cy="5.5" rx="2.2" ry="2.8" fill="currentColor"/><ellipse cx="18" cy="9" rx="2.2" ry="2.8" fill="currentColor"/>
<path d="M12 11c-3.2 0-6 3.6-6 6.3 0 1.8 1.4 2.7 3 2.7 1.2 0 2-.6 3-.6s1.8.6 3 .6c1.6 0 3-.9 3-2.7C18 14.6 15.2 11 12 11z" fill="currentColor"/></svg>`;

const plural = (n: number) => (n === 1 ? 'pet' : 'pets');

function makeBadge(kind: PetBadgeTarget['kind'], count: number, label: string, onOpen: (el: HTMLElement) => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = kind === 'person' ? PERSON_BADGE_CLASS : `${PERSON_BADGE_CLASS} ${PERSON_BADGE_CLASS}--household`;
  button.dataset.kind = kind;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.innerHTML = `${PAW_SVG}<span>${count}</span>`;
  /* The card's own click listener re-centres the tree on the person. A click
     on the badge is a different question, so it stops here. pointerdown is
     stopped too, or the tree's pan would start and close the popover. */
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onOpen(button);
  });
  button.addEventListener('pointerdown', (event) => event.stopPropagation());
  button.addEventListener('dblclick', (event) => event.stopPropagation());
  return button;
}

/** Adds, replaces or removes the badge on one person's card. */
export function decoratePersonCard(
  cardCont: Element,
  personId: string,
  name: string,
  counts: PetCounts | null,
  onOpen: (target: PetBadgeTarget, anchor: HTMLElement) => void,
): void {
  const card = cardCont.querySelector('.card');
  if (!card) return;
  card.querySelectorAll(`:scope > .${PERSON_BADGE_CLASS}`).forEach((el) => el.remove());
  const count = counts?.persons[personId] ?? 0;
  if (count <= 0) return;
  const label = `${count} ${plural(count)} of ${name}`;
  card.appendChild(makeBadge('person', count, label, (el) => onOpen({ kind: 'person', id: personId, title: name }, el)));
}

/** The parts of family-chart's TreeDatum that placing a badge needs. */
export interface PlacedDatum {
  x: number;
  y: number;
  tid?: string;
  data: { id: string; data: Record<string, unknown> };
  spouses?: PlacedDatum[];
  coparent?: PlacedDatum;
}

export interface HouseholdBadge {
  key: string;
  familyId: string;
  title: string;
  count: number;
  x: number;
  y: number;
}

const nameOf = (d: PlacedDatum) =>
  `${String(d.data.data['first name'] ?? '')} ${String(d.data.data['last name'] ?? '')}`.trim();

/**
 * Where each household's badge goes: the midpoint between the partners' card
 * centres, nudged off the line between them so the badge does not sit on the
 * point the children's line leaves from. Couples are found the way
 * family-chart finds them for its own spouse links -- a person's spouses,
 * and an ancestor's co-parent -- and matched to a family by its two partners.
 */
export function householdBadges(
  tree: PlacedDatum[],
  families: { id: string; spouse1_id: string | null; spouse2_id: string | null }[],
  counts: PetCounts | null,
  horizontal: boolean,
): HouseholdBadge[] {
  if (!counts) return [];
  const familyByPair = new Map<string, { id: string; first: string }>();
  for (const f of families) {
    if (f.spouse1_id && f.spouse2_id && (counts.households[f.id] ?? 0) > 0) {
      familyByPair.set([f.spouse1_id, f.spouse2_id].sort().join('|'), { id: f.id, first: f.spouse1_id });
    }
  }
  if (familyByPair.size === 0) return [];

  const badges: HouseholdBadge[] = [];
  const seen = new Set<string>();
  const add = (a: PlacedDatum, b: PlacedDatum) => {
    const family = familyByPair.get([a.data.id, b.data.id].sort().join('|'));
    if (!family) return;
    const familyId = family.id;
    // Named in the family's own partner order, as on the family page.
    const [p1, p2] = a.data.id === family.first ? [a, b] : [b, a];
    // A couple drawn twice (a duplicated branch) gets a badge at each place.
    const key = `${familyId}:${[a.tid ?? a.data.id, b.tid ?? b.data.id].sort().join('|')}`;
    if (seen.has(key)) return;
    seen.add(key);
    badges.push({
      key,
      familyId,
      title: [nameOf(p1), nameOf(p2)].filter(Boolean).join(' & '),
      count: counts.households[familyId],
      x: (a.x + b.x) / 2 + (horizontal ? -40 : 0),
      y: (a.y + b.y) / 2 + (horizontal ? 0 : -20),
    });
  };
  for (const d of tree) {
    if (d.coparent) add(d, d.coparent);
    for (const sp of d.spouses ?? []) add(sp, d);
  }
  return badges;
}

/**
 * Brings the household badge layer in line with `badges`. Badges are reused
 * by key, so one that stays moves (with a CSS transition matching the
 * tree's) instead of blinking out and back.
 */
export function drawHouseholdBadges(
  cardsView: Element,
  badges: HouseholdBadge[],
  onOpen: (target: PetBadgeTarget, anchor: HTMLElement) => void,
): void {
  let layer = cardsView.querySelector<HTMLElement>(`:scope > .${HOUSEHOLD_LAYER_CLASS}`);
  if (!layer) {
    layer = document.createElement('div');
    layer.className = HOUSEHOLD_LAYER_CLASS;
    cardsView.appendChild(layer);
  }
  const existing = new Map<string, HTMLElement>();
  layer.querySelectorAll<HTMLElement>(':scope > [data-key]').forEach((el) => existing.set(el.dataset.key!, el));

  for (const badge of badges) {
    let holder = existing.get(badge.key);
    existing.delete(badge.key);
    const label = `${badge.count} household ${plural(badge.count)} of ${badge.title}`;
    if (!holder || holder.dataset.count !== String(badge.count) || holder.dataset.title !== badge.title) {
      holder?.remove();
      holder = document.createElement('div');
      holder.dataset.key = badge.key;
      holder.dataset.count = String(badge.count);
      holder.dataset.title = badge.title;
      const { familyId, title } = badge;
      holder.appendChild(makeBadge('household', badge.count, label, (el) => onOpen({ kind: 'household', id: familyId, title }, el)));
      layer.appendChild(holder);
    }
    holder.style.transform = `translate(${badge.x}px, ${badge.y}px)`;
  }
  existing.forEach((el) => el.remove());
}
