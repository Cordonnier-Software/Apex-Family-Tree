import React, { useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { createChart, handlers } from 'family-chart';
import type { Datum, TreeDatum } from 'family-chart';
import 'family-chart/styles/family-chart.css';
import type { TreeFamily, TreePerson } from '@/stores/canvasStore';
import { toFamilyChartData } from '@/utils/familyChartAdapter';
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
}, ref) => {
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
  const latestRef = useRef({ data, known, mainPersonId });
  latestRef.current = { data, known, mainPersonId };
  const drawnRef = useRef<{ data: typeof data; mainPersonId: string | null }>({ data, mainPersonId });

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

    // Single clicks go through the library's own hook, not a DOM listener.
    // family-chart's card listener re-renders every card synchronously, which
    // detaches the clicked element before a click could bubble to the
    // container -- a delegated listener there never saw who was clicked (#90).
    card.setOnCardClick((e: MouseEvent, d: TreeDatum) => {
      card.onCardClickDefault(e, d); // keep the library's re-centre
      const id = d.data.id;
      if (latestRef.current.known.has(id)) handlersRef.current.onPersonSelect?.(id);
    });

    chart.setAfterUpdate(() => {
      changeRef.current?.(chart.getMainDatum().id);
    });

    chart.updateMainId(initialMain);
    chart.updateTree({ initial: true });
    chartRef.current = chart;
    drawnRef.current = { data: initialData, mainPersonId: initialMain };

    return () => {
      chartRef.current = null;
      el.innerHTML = '';
    };
  }, [canDraw, orientation, ancestryDepth, progenyDepth]);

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
    return () => {
      el.removeEventListener('contextmenu', handleContextMenu);
      el.removeEventListener('dblclick', handleDoubleClick);
    };
  }, []);

  return <div ref={containerRef} className={`f3 ${styles.chart}`} />;
});

FamilyChartTree.displayName = 'FamilyChartTree';

export default FamilyChartTree;
