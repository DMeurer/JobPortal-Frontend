import type { ApexChart, ApexMarkers, ApexStroke, ApexTooltip, ApexXAxis } from 'ng-apexcharts';

/**
 * ApexCharts renders to SVG, so its cost is driven by how many DOM nodes it
 * emits. A line chart emits one <path> per series plus one <circle> per data
 * point per series when markers are enabled.
 *
 * The thresholds below are density-based rather than total-count based, because
 * the cosmetic features being dropped stop being *visible* at roughly the same
 * density at which they start being expensive. A chart is typically ~1000px
 * wide, so once a series has more than ~60 points the markers are under ~16px
 * apart and merge into a solid band: they cost real DOM but convey nothing.
 */

/** Points per series beyond which markers visually merge and are dropped. */
const MARKER_DENSITY_LIMIT = 60;

/** Points per series beyond which bezier smoothing is not visible. */
const SMOOTH_CURVE_DENSITY_LIMIT = 100;

/** Total rendered points beyond which entry animation is skipped entirely. */
const ANIMATION_TOTAL_LIMIT = 3_000;

/** Series count beyond which a shared tooltip is too costly to rebuild on hover. */
const SHARED_TOOLTIP_SERIES_LIMIT = 12;

export interface ChartScale {
  seriesCount: number;
  pointsPerSeries: number;
  totalPoints: number;
}

export function chartScale(seriesCount: number, pointsPerSeries: number): ChartScale {
  return {
    seriesCount,
    pointsPerSeries,
    totalPoints: seriesCount * pointsPerSeries
  };
}

/**
 * ApexCharts defaults to `animateGradually: { enabled: true, delay: 150 }`, which
 * staggers the entry of every series by 150ms. With N series that is an N x 150ms
 * timeline, and each stagger step synchronously injects that series' whole SVG
 * subtree. That is the visible "animation stops, then continues a moment later"
 * stutter: the main thread is blocked building nodes while the animation is
 * supposed to be running. Staggering is always disabled; the whole animation is
 * dropped once the node count gets large.
 */
export function perfAnimations(scale: ChartScale): ApexChart['animations'] {
  if (scale.totalPoints > ANIMATION_TOTAL_LIMIT) {
    return { enabled: false };
  }

  return {
    // Entry animation is off deliberately.
    //
    // Charts are built during page startup, alongside the Angular bootstrap and
    // a ~186 KB ApexCharts parse - measured at ~370ms of main-thread long tasks
    // on a fast machine. An entry animation cannot get its frames during that,
    // so it stalls and then jumps to the finished state, which reads as the
    // chart "freezing and then popping in". Drawing immediately is both faster
    // and steadier.
    //
    // dynamicAnimation still applies to later series updates, which happen when
    // the main thread is idle and do animate smoothly.
    enabled: false,
    dynamicAnimation: { enabled: true, speed: 250 }
  };
}

/**
 * `size: 0` removes the per-point <circle> elements entirely. ApexCharts still
 * draws a single marker under the cursor because `hover.size` is non-zero, so
 * hover affordance and tooltips are unchanged.
 */
export function perfMarkers(scale: ChartScale, size: number, hoverSize: number): ApexMarkers {
  return {
    size: scale.pointsPerSeries > MARKER_DENSITY_LIMIT ? 0 : size,
    hover: { size: hoverSize }
  };
}

/**
 * A 'smooth' curve emits cubic bezier control points for every segment. Past a
 * certain density the extra path data costs more to build and rasterise while
 * being indistinguishable from straight segments.
 */
export function perfStroke(scale: ChartScale, width: number): ApexStroke {
  return {
    curve: scale.pointsPerSeries > SMOOTH_CURVE_DENSITY_LIMIT ? 'straight' : 'smooth',
    width
  };
}

/**
 * A shared tooltip makes ApexCharts scan every series for the nearest point on
 * each mousemove and rebuild an N-row tooltip. Fine for a handful of series,
 * unusable for dozens.
 */
export function perfTooltipSharing(scale: ChartScale): Pick<ApexTooltip, 'shared' | 'intersect'> {
  return {
    shared: scale.seriesCount <= SHARED_TOOLTIP_SERIES_LIMIT,
    intersect: false
  };
}

/**
 * Maximum x-axis labels to draw regardless of how many points there are.
 *
 * A date label like "Aug 26" is ~45px wide, so a ~1000px chart fits roughly 20
 * before they collide. Capping the label COUNT (rather than using a fixed step
 * like "every 3rd point") is what makes this scale: the step grows automatically
 * as the selected range widens, so a 3-month and a 3-year range are equally
 * readable.
 */
const MAX_X_AXIS_LABELS = 20;

export function perfXAxisLabels(scale: ChartScale): Pick<ApexXAxis, 'tickAmount'> & {
  rotate: number;
  hideOverlappingLabels: boolean;
} {
  return {
    // ApexCharts spaces this many ticks evenly across the categories.
    tickAmount: Math.max(1, Math.min(scale.pointsPerSeries, MAX_X_AXIS_LABELS)),
    // Angled labels pack tighter; ApexCharts still straightens them when there
    // is room, because rotateAlways is left off at the call site.
    rotate: -45,
    hideOverlappingLabels: true
  };
}

/**
 * `Date.prototype.toLocaleDateString` constructs a fresh Intl.DateTimeFormat on
 * every call, which is one of the more expensive routine operations in JS. Reuse
 * a single formatter and memoise per ISO date; the cache is naturally bounded by
 * the number of distinct dates in the dataset, and dates repeat across companies.
 *
 * NOTE: `new Date('YYYY-MM-DD')` parses as UTC midnight while the formatter
 * renders in local time, so labels can be off by one day west of UTC. That is
 * pre-existing behaviour and is preserved here deliberately.
 */
const SHORT_DATE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const shortDateCache = new Map<string, string>();

export function formatShortDate(isoDate: string): string {
  let label = shortDateCache.get(isoDate);
  if (label === undefined) {
    label = SHORT_DATE_FORMAT.format(new Date(isoDate));
    shortDateCache.set(isoDate, label);
  }
  return label;
}

/**
 * Dates from the API are ISO 8601 (`YYYY-MM-DD`), which is fixed-width and
 * zero-padded, so lexicographic order is already chronological order. Comparing
 * the strings directly avoids allocating two Date objects per comparison.
 */
export function compareIsoDate(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
