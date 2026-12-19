import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createChart, handlers } from 'family-chart';
import type { Datum, TreeDatum } from 'family-chart';
import 'family-chart/styles/family-chart.css';
import type { TreeFamily, TreePerson } from '@/stores/canvasStore';
import { toFamilyChartData } from '@/utils/familyChartAdapter';
import { getPersonDisplayName } from '@/utils/entityDisplay';
import { buildKinshipGraph, describeRelationship, relationshipPhrase } from '@/utils/kinship';
import TreePetsPopover from '@/components/companions/TreePetsPopover';
import {
  decoratePersonCard,
  drawHouseholdBadges,
  householdBadges,
  type PetBadgeTarget,
  type PetCounts,
  type PlacedDatum,
} from '@/components/companions/treePetBadges';
import styles from './FamilyChartTree.module.css';

export type FamilyChartOrientation = 'vertical' | 'horizontal';

/** Imperative zoom controls, for hosts (like the display-mode bar) that need
 * zoom buttons outside the chart's own pinch/wheel handling. */
export interface FamilyChartTreeHandle {
  zoomIn: () => void;
  zoomOut: () => void;
}

interface FamilyChartTreeProps {
  persons: TreePerson[];
  families: TreeFamily[];
  mainPersonId: string | null;
  orientation?: FamilyChartOrientation;
  ancestryDepth?: number;
  progenyDepth?: number;
  /** Fired whenever the focused person changes (including the initial render). */
  onMainChange?: (personId: string) => void;
  /** Right-click on a person's card, with viewport coordinates for a menu. */
  onPersonContextMenu?: (personId: string, x: number, y: number) => void;
  /** Double-click on a person's card. */
  onPersonOpen?: (personId: string) => void;
  /**
   * Single click on a person's card. family-chart already re-centres the
   * chart on that person; this fires alongside, so a host page can also
   * select them, open a detail panel and re-root its fetch.
   */
  onPersonSelect?: (personId: string) => void;
  /**
   * Pet counts for the badges (#50): a person's own pets on their card, a
   * household's on the couple. null or absent draws no badges.
   */
  petCounts?: PetCounts | null;
}

/**
 * The person id behind a DOM node, or null if the node is not a person card.
 *
 * family-chart owns this subtree, so there are no React handlers to hang off.
 * It binds each card's datum with d3, which stores it on the element as
 * __data__ — that is the dependable route to the id. The library does write a
 * data-id attribute, but only onto a hidden decoy element and only as
 * Math.random(), so it is no use here.
 */
function personIdFromNode(target: EventTarget | null, known: Set<string>): string | null {
  if (!(target instanceof Element)) return null;
  const card = target.closest('.card_cont');
  if (!card) return null;
  const datum = (card as Element & { __data__?: { data?: { id?: unknown } } }).__data__;
  const id = datum?.data?.id;
  // Guards against family-chart's placeholder and "add relative" cards, which
  // carry ids that match nobody in the tree.
  return typeof id === 'string' && known.has(id) ? id : null;
}

/** How long a card must be hovered before its relationship pops up, so
 * sweeping the pointer across the tree does not flash a popup on each card. */
const RELATIONSHIP_DELAY_MS = 350;

interface HoverPopup {
  personId: string;
  /** Centre of the card, in the wrapper's coordinates. */
  x: number;
  /** Card's top edge (or bottom edge when `below`), in the wrapper's coordinates. */
  y: number;
  below: boolean;
}

/**
 * Renders the family tree with family-chart. The chart is centred on one
 * "main" person; clicking another card re-centres on that person.
 * Pan/zoom and card rendering are handled by the library (HTML cards).
 */
const FamilyChartTree = React.forwardRef<FamilyChartTreeHandle, FamilyChartTreeProps>(({
  persons,
  families,
  mainPersonId,
  orientation = 'vertical',
  ancestryDepth = 3,
  progenyDepth = 3,
  onMainChange,
  onPersonContextMenu,
  onPersonOpen,
  onPersonSelect,
  petCounts = null,
}, ref) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof createChart> | null>(null);
  const changeRef = useRef(onMainChange);
  changeRef.current = onMainChange;
  // Held in a ref so the delegated listeners below can be attached once, for
  // the life of the container, rather than being torn down on every re-render.
  const handlersRef = useRef({ onPersonContextMenu, onPersonOpen, onPersonSelect });
  handlersRef.current = { onPersonContextMenu, onPersonOpen, onPersonSelect };

  const data = useMemo(() => toFamilyChartData(persons, families), [persons, families]);
  const known = useMemo(() => new Set(data.map((d) => d.id)), [data]);
  const canDraw = !!mainPersonId && known.has(mainPersonId);

  // What the chart was last drawn with. The build effect reads these instead
  // of depending on them, and the update effect compares against them, so a
  // new main person or new data moves the live chart rather than rebuilding it.
  const latestRef = useRef({ data, known, mainPersonId, families, petCounts, orientation });
  latestRef.current = { data, known, mainPersonId, families, petCounts, orientation };
  const drawnRef = useRef<{ data: typeof data; mainPersonId: string | null }>({ data, mainPersonId });

  // Relationship popup for the hovered card. Its position is taken once, when
  // it opens; anything that moves the cards (a click, pan, zoom) closes it.
  const kinship = useMemo(() => buildKinshipGraph(persons, families), [persons, families]);
  const [popup, setPopup] = useState<HoverPopup | null>(null);
  const popupTimer = useRef<ReturnType<typeof setTimeout>>();
  const hidePopup = useCallback(() => {
    clearTimeout(popupTimer.current);
    setPopup(null);
  }, []);
  const showPopupSoon = useCallback((cardEl: Element, personId: string) => {
    clearTimeout(popupTimer.current);
    popupTimer.current = setTimeout(() => {
      const wrap = wrapRef.current;
      if (!wrap || !cardEl.isConnected) return;
      const card = cardEl.getBoundingClientRect();
      const box = wrap.getBoundingClientRect();
      // Below the card when there is no room above it for the popup.
      const below = card.top - box.top < 72;
      setPopup({
        personId,
        x: card.left + card.width / 2 - box.left,
        y: below ? card.bottom - box.top : card.top - box.top,
        below,
      });
    }, RELATIONSHIP_DELAY_MS);
  }, []);
  useEffect(() => () => clearTimeout(popupTimer.current), []);
  useEffect(hidePopup, [data, mainPersonId, hidePopup]);

  // The pets behind a badge. Like the relationship popup, its position is
  // taken once; panning, zooming or moving the focus closes it.
  const [petsPopover, setPetsPopover] = useState<{ target: PetBadgeTarget; x: number; y: number; above: boolean } | null>(null);
  const closePets = useCallback(() => setPetsPopover(null), []);
  const openPets = useCallback((target: PetBadgeTarget, anchor: HTMLElement) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    hidePopup();
    const badge = anchor.getBoundingClientRect();
    const box = wrap.getBoundingClientRect();
    // Above the badge when there is no room below it for the list.
    const above = box.bottom - badge.bottom < 300 && badge.top - box.top > box.bottom - badge.bottom;
    setPetsPopover({
      target,
      x: Math.min(Math.max(badge.left + badge.width / 2 - box.left, 190), Math.max(box.width - 190, 190)),
      y: above ? badge.top - box.top : badge.bottom - box.top,
      above,
    });
  }, [hidePopup]);
  useEffect(closePets, [data, mainPersonId, petCounts, closePets]);

  // The key shows only while a badge is on screen: a pet elsewhere in the
  // fetched tree, outside the drawn depth, is no reason to explain badges.
  const [badgesDrawn, setBadgesDrawn] = useState(false);
  const syncKey = useCallback(() => {
    setBadgesDrawn(!!containerRef.current?.querySelector('.aft-pet-badge'));
  }, []);

  /** Re-badges one card; family-chart calls this each time it draws a card. */
  const decorateCard = useCallback((el: Element, d: TreeDatum) => {
    const id = d.data.id;
    if (!latestRef.current.known.has(id)) return;
    const fields = d.data.data ?? {};
    const name = `${fields['first name'] ?? ''} ${fields['last name'] ?? ''}`.trim();
    decoratePersonCard(el, id, name, latestRef.current.petCounts, openPets);
    syncKey();
  }, [openPets, syncKey]);

  /** Places the household badges from the chart's current layout. */
  const drawHouseholds = useCallback(() => {
    const chart = chartRef.current;
    const view = containerRef.current?.querySelector('#htmlSvg .cards_view');
    if (!chart || !view) { syncKey(); return; }
    const { families: fams, petCounts: counts, orientation: orient } = latestRef.current;
    const tree = (chart.store.getTree()?.data ?? []) as unknown as PlacedDatum[];
    drawHouseholdBadges(view, householdBadges(tree, fams, counts, orient === 'horizontal'), openPets);
    syncKey();
  }, [openPets, syncKey]);

  useImperativeHandle(ref, () => ({
    zoomIn: () => {
      const svg = containerRef.current?.querySelector('svg.main_svg');
      if (svg) handlers.manualZoom({ amount: 1.25, svg: svg as SVGElement, transition_time: 200 });
    },
    zoomOut: () => {
      const svg = containerRef.current?.querySelector('svg.main_svg');
      if (svg) handlers.manualZoom({ amount: 0.8, svg: svg as SVGElement, transition_time: 200 });
    },
  }), []);

  // Builds the chart. Only layout settings rebuild it; people and the main
  // person are pushed into the live chart by the effect below, so a click
  // animates to its new centre instead of the canvas blanking and redrawing.
  useEffect(() => {
    const el = containerRef.current;
    const { data: initialData, mainPersonId: initialMain } = latestRef.current;
    if (!el || !canDraw || !initialMain) return;

    const chart = createChart(el, initialData)
      .setTransitionTime(400)
      .setCardXSpacing(250)
      .setCardYSpacing(150)
      .setAncestryDepth(ancestryDepth)
      .setProgenyDepth(progenyDepth)
      .setShowSiblingsOfMain(true)
      .setSingleParentEmptyCard(false);

    if (orientation === 'horizontal') chart.setOrientationHorizontal();
    else chart.setOrientationVertical();

    const card = chart
      .setCardHtml()
      .setCardDisplay([
        (d: Datum) => `${d.data['first name'] ?? ''} ${d.data['last name'] ?? ''}`.trim(),
        (d: Datum) => (d.data.years as string) ?? '',
      ])
      .setCardDim({ w: 200, h: 70, text_x: 75, text_y: 15, img_w: 60, img_h: 60, img_x: 5, img_y: 5 })
      .setMiniTree(true)
      .setStyle('imageRect')
      // Hovering a card lights the cards and links between it and the focus
      // person, a generation at a time; coloured in FamilyChartTree.module.css.
      .setOnHoverPathToMain();

    card.setOnCardUpdate(function (this: HTMLElement, d: TreeDatum) { decorateCard(this, d); });

    // The path highlight owns the library's card hover hooks; wrap them so the
    // same hover also opens the relationship popup. family-chart reads these
    // properties on every render, so replacing them here sticks.
    const enterPath = card.onCardMouseenter;
    const leavePath = card.onCardMouseleave;
    card.onCardMouseenter = (e: Event, d: TreeDatum) => {
      enterPath?.(e, d);
      if (e.currentTarget instanceof Element && latestRef.current.known.has(d.data.id)) {
        showPopupSoon(e.currentTarget, d.data.id);
      }
    };
    card.onCardMouseleave = (e: Event, d: TreeDatum) => {
      leavePath?.(e, d);
      hidePopup();
    };

    // Single clicks go through the library's own hook, not a DOM listener.
    // family-chart's card listener re-renders every card synchronously, which
    // detaches the clicked element before a click could bubble to the
    // container -- a delegated listener there never saw who was clicked (#90).
    card.setOnCardClick((e: MouseEvent, d: TreeDatum) => {
      hidePopup();
      card.onCardClickDefault(e, d); // keep the library's re-centre
      const id = d.data.id;
      if (latestRef.current.known.has(id)) handlersRef.current.onPersonSelect?.(id);
    });

    chart.setAfterUpdate(() => {
      changeRef.current?.(chart.getMainDatum().id);
      drawHouseholds();
    });

    chart.updateMainId(initialMain);
    chart.updateTree({ initial: true });
    chartRef.current = chart;
    drawnRef.current = { data: initialData, mainPersonId: initialMain };

    return () => {
      chartRef.current = null;
      el.innerHTML = '';
    };
  }, [canDraw, orientation, ancestryDepth, progenyDepth, showPopupSoon, hidePopup, decorateCard, drawHouseholds]);

  // Turning pets on or off, or new counts, re-badges the cards already drawn
  // without redrawing the tree, so nothing moves.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !chartRef.current) return;
    el.querySelectorAll('.card_cont').forEach((cont) => {
      const datum = (cont as Element & { __data__?: TreeDatum }).__data__;
      if (datum?.data?.id) decorateCard(cont, datum);
    });
    drawHouseholds();
  }, [petCounts, families, decorateCard, drawHouseholds]);

  // New people (a re-rooted fetch) or a new main person (a click, Home, a
  // search) update the chart in place. After a click the library is already
  // centred on that person, so only the data half usually has work to do.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !canDraw || !mainPersonId) return;
    const drawn = drawnRef.current;
    if (drawn.data === data && drawn.mainPersonId === mainPersonId) return;

    if (drawn.data !== data) chart.updateData(data);
    if (chart.getMainDatum().id !== mainPersonId) chart.updateMainId(mainPersonId);
    chart.updateTree({});
    drawnRef.current = { data, mainPersonId };
  }, [data, mainPersonId, canDraw]);

  // Delegated on the container, which survives the chart being rebuilt — the
  // chart effect clears the container's children but not the container itself.
  // Neither event makes the library re-render first, so the target is still
  // attached when it bubbles here (unlike a single click; see above).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleContextMenu = (event: MouseEvent) => {
      const id = personIdFromNode(event.target, latestRef.current.known);
      if (!id) return;
      event.preventDefault();
      handlersRef.current.onPersonContextMenu?.(id, event.clientX, event.clientY);
    };

    const handleDoubleClick = (event: MouseEvent) => {
      const id = personIdFromNode(event.target, latestRef.current.known);
      if (!id) return;
      event.preventDefault();
      handlersRef.current.onPersonOpen?.(id);
    };

    el.addEventListener('contextmenu', handleContextMenu);
    el.addEventListener('dblclick', handleDoubleClick);
    // Panning and zooming move the cards out from under an open popup.
    const hideAll = () => { hidePopup(); closePets(); };
    el.addEventListener('wheel', hideAll, { passive: true });
    el.addEventListener('pointerdown', hideAll);
    return () => {
      el.removeEventListener('contextmenu', handleContextMenu);
      el.removeEventListener('dblclick', handleDoubleClick);
      el.removeEventListener('wheel', hideAll);
      el.removeEventListener('pointerdown', hideAll);
    };
  }, [hidePopup, closePets]);

  const showPetsKey = !!petCounts && badgesDrawn;

  const popupText = useMemo(() => {
    if (!popup || !mainPersonId) return null;
    const rel = describeRelationship(kinship, mainPersonId, popup.personId);
    const person = persons.find((p) => p.id === popup.personId);
    const focus = persons.find((p) => p.id === mainPersonId);
    if (!rel || !person || !focus) return null;
    return {
      name: getPersonDisplayName(person),
      relationship: relationshipPhrase(rel, getPersonDisplayName(focus)),
    };
  }, [popup, mainPersonId, kinship, persons]);

  return (
    <div ref={wrapRef} className={styles.wrap}>
      <div ref={containerRef} className={`f3 ${styles.chart}`} />
      {popup && popupText && (
        <div
          role="tooltip"
          className={`${styles.relationship} ${popup.below ? styles.relationshipBelow : ''}`}
          style={{ left: popup.x, top: popup.y }}
        >
          <span className={styles.relationshipName}>{popupText.name}</span>
          <span>{popupText.relationship}</span>
        </div>
      )}
      {petsPopover && (
        <TreePetsPopover
          target={petsPopover.target}
          x={petsPopover.x}
          y={petsPopover.y}
          above={petsPopover.above}
          onClose={closePets}
        />
      )}
      {showPetsKey && (
        <div className={styles.petsKey} aria-label="Pets key">
          <span className={styles.petsKeyTitle}>Pets</span>
          <span><span className={`${styles.keySwatch} ${styles.keySwatchHousehold}`}>On a couple</span> that household's pets</span>
          <span><span className={styles.keySwatch}>On a person</span> their own pets</span>
        </div>
      )}
    </div>
  );
});

FamilyChartTree.displayName = 'FamilyChartTree';

export default FamilyChartTree;
