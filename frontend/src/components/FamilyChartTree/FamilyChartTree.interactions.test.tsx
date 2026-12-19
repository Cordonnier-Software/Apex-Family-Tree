import { act, render, fireEvent, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import React from 'react';
import FamilyChartTree from './FamilyChartTree';
import type { TreeFamily, TreePerson } from '@/stores/canvasStore';

// The library draws its own DOM and needs layout, so it is stubbed. What is
// under test is the event handling and how the chart is driven, not the chart.
//
// The stub's card click is modelled on family-chart 0.9.0's CardHtml: a
// listener on the .card element calls onCardClick, whose default re-centres by
// re-rendering every card synchronously (innerHTML) -- detaching the element
// the user clicked before the event can bubble any further (#90).
const fc = vi.hoisted(() => ({
  createCount: 0,
  onCardClick: null as null | ((e: MouseEvent, d: unknown) => void),
  onCardClickDefault: vi.fn(),
  updateData: vi.fn(),
  updateMainId: vi.fn(),
  updateTree: vi.fn(),
  mainId: 'p1',
  chart: null as null | Record<string, unknown>,
  pathEnter: vi.fn(),
  pathLeave: vi.fn(),
  onCardUpdate: null as null | ((this: HTMLElement, d: unknown) => void),
  treeData: [] as unknown[],
}));

vi.mock('family-chart', () => ({
  createChart: (cont: HTMLElement) => {
    fc.createCount += 1;
    const chart: Record<string, unknown> = {};
    const chainable = [
      'setTransitionTime', 'setCardXSpacing', 'setCardYSpacing', 'setAncestryDepth',
      'setProgenyDepth', 'setShowSiblingsOfMain', 'setSingleParentEmptyCard',
      'setOrientationHorizontal', 'setOrientationVertical', 'setCardHtml',
      'setCardDisplay', 'setCardDim', 'setMiniTree', 'setStyle', 'setAfterUpdate',
    ];
    for (const name of chainable) chart[name] = () => chart;
    // As in the library: the path highlight installs the card hover hooks.
    chart.setOnHoverPathToMain = () => {
      chart.onCardMouseenter = fc.pathEnter;
      chart.onCardMouseleave = fc.pathLeave;
      return chart;
    };
    chart.setOnCardUpdate = (fn: (this: HTMLElement, d: unknown) => void) => {
      fc.onCardUpdate = fn;
      return chart;
    };
    chart.store = { getTree: () => ({ data: fc.treeData }) };
    chart.setOnCardClick = (fn: (e: MouseEvent, d: unknown) => void) => {
      fc.onCardClick = fn;
      return chart;
    };
    chart.onCardClickDefault = (e: MouseEvent, d: { data: { id: string } }) => {
      fc.onCardClickDefault(d.data.id);
      fc.mainId = d.data.id;
      // The library's re-render: every card's markup is replaced.
      cont.querySelectorAll('.card_cont').forEach((c) => { c.innerHTML = '<div class="card"></div>'; });
    };
    chart.updateData = (...args: unknown[]) => { fc.updateData(...args); return chart; };
    chart.updateMainId = (id: string) => { fc.updateMainId(id); fc.mainId = id; return chart; };
    chart.updateTree = (...args: unknown[]) => { fc.updateTree(...args); return chart; };
    chart.getMainDatum = () => ({ id: fc.mainId });
    fc.chart = chart;
    return chart;
  },
}));
vi.mock('family-chart/styles/family-chart.css', () => ({}));

const person = (id: string): TreePerson => ({
  id, given_name: id, middle_name: null, surname: 'Test', sex: 'U',
  birth_date: null, death_date: null, is_living: true, is_private: false, photo_url: null,
});

/**
 * Mimics the card markup family-chart produces: a .card_cont with a d3 datum,
 * wrapping a .card whose own click listener hands off to onCardClick.
 */
function addCard(container: HTMLElement, id: string | null) {
  const cont = document.createElement('div');
  cont.className = 'card_cont';
  const datum = { data: { id: id ?? 'placeholder' } };
  if (id !== null) {
    (cont as unknown as { __data__: unknown }).__data__ = datum;
  }
  const card = document.createElement('div');
  card.className = 'card';
  card.addEventListener('click', (e) => fc.onCardClick?.(e, datum));
  const inner = document.createElement('span');
  inner.textContent = 'card body';
  card.appendChild(inner);
  cont.appendChild(card);
  container.querySelector('.f3')!.appendChild(cont);
  return inner;
}

beforeEach(() => {
  fc.createCount = 0;
  fc.onCardClick = null;
  fc.mainId = 'p1';
  fc.onCardUpdate = null;
  fc.treeData = [];
  vi.clearAllMocks();
});

function renderTree(props: Partial<React.ComponentProps<typeof FamilyChartTree>> = {}) {
  return render(
    <FamilyChartTree
      persons={[person('p1'), person('p2')]}
      families={[]}
      mainPersonId="p1"
      {...props}
    />,
  );
}

describe('FamilyChartTree — interactions the main tree already had', () => {
  it('opens the person on double-click', () => {
    const onPersonOpen = vi.fn();
    const { container } = renderTree({ onPersonOpen });
    const inner = addCard(container, 'p2');

    fireEvent.dblClick(inner);
    expect(onPersonOpen).toHaveBeenCalledWith('p2');
  });

  it('raises a context menu on right-click, with viewport coordinates', () => {
    const onPersonContextMenu = vi.fn();
    const { container } = renderTree({ onPersonContextMenu });
    const inner = addCard(container, 'p2');

    fireEvent.contextMenu(inner, { clientX: 120, clientY: 340 });
    expect(onPersonContextMenu).toHaveBeenCalledWith('p2', 120, 340);
  });

  it('resolves the person from a click on anything inside the card', () => {
    const onPersonOpen = vi.fn();
    const { container } = renderTree({ onPersonOpen });
    const inner = addCard(container, 'p1');

    // The event target is a child element, not the card itself.
    fireEvent.dblClick(inner);
    expect(onPersonOpen).toHaveBeenCalledWith('p1');
  });

  it('ignores a card whose id belongs to nobody in the tree', () => {
    // family-chart renders placeholder and "add relative" cards.
    const onPersonOpen = vi.fn();
    const onPersonContextMenu = vi.fn();
    const { container } = renderTree({ onPersonOpen, onPersonContextMenu });
    const inner = addCard(container, 'not-a-person');

    fireEvent.dblClick(inner);
    fireEvent.contextMenu(inner);
    expect(onPersonOpen).not.toHaveBeenCalled();
    expect(onPersonContextMenu).not.toHaveBeenCalled();
  });

  it('ignores clicks on the empty canvas', () => {
    const onPersonContextMenu = vi.fn();
    const { container } = renderTree({ onPersonContextMenu });
    fireEvent.contextMenu(container.querySelector('.f3')!);
    expect(onPersonContextMenu).not.toHaveBeenCalled();
  });

  it('suppresses the browser menu only over a card', () => {
    const { container } = renderTree({ onPersonContextMenu: vi.fn() });
    const inner = addCard(container, 'p2');

    const onCard = fireEvent.contextMenu(inner, { cancelable: true });
    const offCard = fireEvent.contextMenu(container.querySelector('.f3')!, { cancelable: true });
    // fireEvent returns false when preventDefault was called.
    expect(onCard).toBe(false);
    expect(offCard).toBe(true);
  });
});

describe('FamilyChartTree — single click (#90)', () => {
  it('selects the clicked person even though the library re-renders the card first', () => {
    const onPersonSelect = vi.fn();
    const { container } = renderTree({ onPersonSelect });
    const inner = addCard(container, 'p2');

    fireEvent.click(inner);
    // The clicked element is gone by now -- this is what broke the old
    // delegated listener on the container.
    expect(inner.isConnected).toBe(false);
    expect(onPersonSelect).toHaveBeenCalledWith('p2');
  });

  it('still lets family-chart re-centre on the clicked person', () => {
    const { container } = renderTree({ onPersonSelect: vi.fn() });
    fireEvent.click(addCard(container, 'p2'));
    expect(fc.onCardClickDefault).toHaveBeenCalledWith('p2');
  });

  it('does not select placeholder or "add relative" cards', () => {
    const onPersonSelect = vi.fn();
    const { container } = renderTree({ onPersonSelect });
    fireEvent.click(addCard(container, 'not-a-person'));
    expect(onPersonSelect).not.toHaveBeenCalled();
  });
});

describe('FamilyChartTree — updates the live chart instead of rebuilding it', () => {
  it('moves to a new main person without rebuilding', () => {
    const { rerender } = renderTree();
    expect(fc.createCount).toBe(1);
    fc.updateTree.mockClear();

    rerender(
      <FamilyChartTree persons={[person('p1'), person('p2')]} families={[]} mainPersonId="p2" />,
    );
    expect(fc.createCount).toBe(1);
    expect(fc.updateMainId).toHaveBeenLastCalledWith('p2');
    expect(fc.updateTree).toHaveBeenCalledWith({});
  });

  it('skips updateMainId when a click already centred the chart there', () => {
    const { container, rerender } = renderTree({ onPersonSelect: vi.fn() });
    fireEvent.click(addCard(container, 'p2'));
    fc.updateMainId.mockClear();

    // The host reacts to the click by making p2 the main person.
    rerender(
      <FamilyChartTree persons={[person('p1'), person('p2')]} families={[]} mainPersonId="p2" />,
    );
    expect(fc.createCount).toBe(1);
    expect(fc.updateMainId).not.toHaveBeenCalled();
  });

  it('feeds a re-rooted fetch into the existing chart', () => {
    const { rerender } = renderTree();
    rerender(
      <FamilyChartTree
        persons={[person('p1'), person('p2'), person('p3')]}
        families={[]}
        mainPersonId="p1"
      />,
    );
    expect(fc.createCount).toBe(1);
    expect(fc.updateData).toHaveBeenCalledTimes(1);
    const ids = (fc.updateData.mock.calls[0][0] as { id: string }[]).map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining(['p1', 'p2', 'p3']));
  });

  it('rebuilds when a layout setting changes', () => {
    const { rerender } = renderTree();
    rerender(
      <FamilyChartTree
        persons={[person('p1'), person('p2')]}
        families={[]}
        mainPersonId="p1"
        orientation="horizontal"
      />,
    );
    expect(fc.createCount).toBe(2);
  });
});

describe('FamilyChartTree — relationship popup on hover', () => {
  const parentAndChild = {
    persons: [{ ...person('p1'), sex: 'M' as const }, { ...person('p2'), sex: 'F' as const }],
    families: [
      { id: 'f', spouse1_id: 'p1', spouse2_id: null, children_ids: ['p2'], marriage_date: null },
    ] as TreeFamily[],
  };

  /** Hovers a card the way family-chart does: its mouseenter hook, with the card as currentTarget. */
  function hover(container: HTMLElement, id: string) {
    const card = addCard(container, id).parentElement!;
    const enter = fc.chart!.onCardMouseenter as (e: Event, d: unknown) => void;
    enter({ currentTarget: card } as unknown as Event, { data: { id } });
    return card;
  }
  function leave(card: Element, id: string) {
    const out = fc.chart!.onCardMouseleave as (e: Event, d: unknown) => void;
    out({ currentTarget: card } as unknown as Event, { data: { id } });
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('names the hovered person and how they relate to the focus person, after a pause', () => {
    const { container } = renderTree(parentAndChild);
    hover(container, 'p2');
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => vi.advanceTimersByTime(400));
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('p2 Test');
    expect(tip).toHaveTextContent("p1 Test's daughter");
  });

  it('closes when the pointer leaves the card', () => {
    const { container } = renderTree(parentAndChild);
    const card = hover(container, 'p2');
    act(() => vi.advanceTimersByTime(400));
    act(() => leave(card, 'p2'));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('never opens if the pointer leaves before the pause is up', () => {
    const { container } = renderTree(parentAndChild);
    const card = hover(container, 'p2');
    act(() => leave(card, 'p2'));
    act(() => vi.advanceTimersByTime(400));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows nothing for the focus person themself', () => {
    const { container } = renderTree(parentAndChild);
    hover(container, 'p1');
    act(() => vi.advanceTimersByTime(400));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('keeps the path highlight running underneath', () => {
    const { container } = renderTree(parentAndChild);
    const card = hover(container, 'p2');
    expect(fc.pathEnter).toHaveBeenCalledTimes(1);
    leave(card, 'p2');
    expect(fc.pathLeave).toHaveBeenCalledTimes(1);
  });
});

describe('FamilyChartTree — pet badges (#50)', () => {
  const counts = { persons: { p2: 1 }, households: { fam: 2 } };
  const datum = (id: string, x = 0, y = 0) => ({ x, y, tid: id, data: { id, data: { 'first name': id, 'last name': 'Test' } } });

  /** A card as the library draws it, then badged through its card hook. */
  function drawCard(container: HTMLElement, id: string) {
    addCard(container, id);
    const cont = [...container.querySelectorAll('.card_cont')].pop() as HTMLElement;
    (cont as unknown as { __data__: unknown }).__data__ = datum(id);
    act(() => { fc.onCardUpdate!.call(cont, datum(id)); });
    return cont;
  }

  const inRouter = (props: Partial<React.ComponentProps<typeof FamilyChartTree>>) => (
    <MemoryRouter>
      <FamilyChartTree persons={[person('p1'), person('p2')]} families={[]} mainPersonId="p1" {...props} />
    </MemoryRouter>
  );

  it("badges a person's card with their own pets, and opens the list instead of re-centring", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ own: [{ animal: { id: 'juno', title: 'Juno', species: 'Dog', breed: null, sex: null, birth_date_text: null, death_date_text: null }, link: { link_id: 'l1' }, also_with: [] }], households: [] }),
    });
    const onPersonSelect = vi.fn();
    const { container } = render(inRouter({ petCounts: counts, onPersonSelect }));
    const cont = drawCard(container, 'p2');
    const badge = within(cont).getByRole('button', { name: '1 pet of p2 Test' });

    fireEvent.click(badge);
    expect(onPersonSelect).not.toHaveBeenCalled();
    expect(fc.onCardClickDefault).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: "p2 Test's pets" });
    expect(await within(dialog).findByRole('link', { name: 'Juno' })).toHaveAttribute('href', '/animals/juno');
    expect(dialog).toHaveTextContent("Household pets are on the couple's link");
    expect(global.fetch).toHaveBeenCalledWith('/api/v1/people/p2/companions', expect.anything());
  });

  it('draws no badge for a person without pets, and takes badges off when pets are turned off', () => {
    const { container, rerender } = render(inRouter({ petCounts: counts }));
    // Counts alone are no reason for the key: only a badge on screen is.
    expect(screen.queryByLabelText('Pets key')).toBeNull();
    const withPets = drawCard(container, 'p2');
    const without = drawCard(container, 'p1');
    expect(within(without).queryByRole('button')).toBeNull();
    expect(screen.getByLabelText('Pets key')).toBeInTheDocument();

    rerender(inRouter({ petCounts: null }));
    expect(within(withPets).queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Pets key')).toBeNull();
  });

  it("puts a household's badge between the two partners", () => {
    const families = [{ id: 'fam', spouse1_id: 'p1', spouse2_id: 'p2', children_ids: [], marriage_date: null }];
    const { container, rerender } = render(inRouter({ families, petCounts: null }));
    const html = document.createElement('div');
    html.id = 'htmlSvg';
    html.innerHTML = '<div class="cards_view"></div>';
    container.querySelector('.f3')!.appendChild(html);
    fc.treeData = [{ ...datum('p1', 0, 100), spouses: [datum('p2', 250, 100)] }];

    rerender(inRouter({ families, petCounts: counts }));
    const badge = within(html).getByRole('button', { name: '2 household pets of p1 Test & p2 Test' });
    expect((badge.parentElement as HTMLElement).style.transform).toBe('translate(125px, 80px)');

    rerender(inRouter({ families, petCounts: null }));
    expect(within(html).queryByRole('button')).toBeNull();
  });
});
