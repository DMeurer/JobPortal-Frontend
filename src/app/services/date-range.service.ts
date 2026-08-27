import { Injectable, computed, signal } from '@angular/core';

export interface DateRange {
  /** Inclusive start, ISO `YYYY-MM-DD`. */
  from: string;
  /** Inclusive end, ISO `YYYY-MM-DD`. */
  to: string;
}

/** Default window width when nothing has been chosen yet. */
const DEFAULT_MONTHS = 3;

/**
 * Format a Date as ISO `YYYY-MM-DD` using its LOCAL parts.
 *
 * `toISOString()` converts to UTC first, which shifts the date by a day for
 * anyone east of UTC in the evening (or west in the morning). The API compares
 * against calendar scrape dates, so local parts are what we want.
 */
function toIsoDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isValidIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * The reporting window shared by the Dashboard and the Time Curve, so switching
 * pages keeps the same range instead of silently resetting it.
 *
 * Dates are held as ISO strings rather than Date objects: that is what both the
 * API and `<input type="date">` speak, and it avoids repeatedly crossing the
 * Date/timezone boundary.
 */
@Injectable({ providedIn: 'root' })
export class DateRangeService {
  private readonly STORAGE_KEY = 'app-date-range';

  private rangeSignal = signal<DateRange>(this.getInitialRange());

  readonly range = computed(() => this.rangeSignal());
  readonly from = computed(() => this.rangeSignal().from);
  readonly to = computed(() => this.rangeSignal().to);

  /** Today, local. Used as the `max` on both inputs so no future date is selectable. */
  readonly maxDate = toIsoDate(new Date());

  /**
   * The `date_to` value to send to the API, or undefined to mean "up to the
   * latest data".
   *
   * "Today" here is the BROWSER's today, but the server validates against its
   * own clock and rejects future dates. A browser east of the server (CEST vs a
   * UTC server, just after midnight) is a calendar day ahead, and would get a
   * 400. Omitting the bound expresses the same intent without depending on the
   * two clocks agreeing. An explicitly chosen earlier end date is still sent.
   */
  apiTo(): string | undefined {
    const to = this.rangeSignal().to;
    return to >= toIsoDate(new Date()) ? undefined : to;
  }

  /** The default window, recomputed rather than stored so it stays relative to now. */
  defaultRange(): DateRange {
    const to = new Date();
    const from = new Date();
    from.setMonth(from.getMonth() - DEFAULT_MONTHS);
    return { from: toIsoDate(from), to: toIsoDate(to) };
  }

  private getInitialRange(): DateRange {
    // typeof window is not enough: jsdom provides a window but no localStorage,
    // and browsers throw on access when cookies are blocked.
    if (typeof localStorage !== 'undefined') {
      try {
        const stored = JSON.parse(localStorage.getItem(this.STORAGE_KEY) ?? 'null');
        if (stored && isValidIsoDate(stored.from) && isValidIsoDate(stored.to)) {
          return this.clamp(stored.from, stored.to);
        }
      } catch {
        // Corrupt or unreadable storage just falls through to the default.
      }
    }
    return this.defaultRange();
  }

  /**
   * Force the range to be usable: no future dates, and from <= to. Applied to
   * anything that arrives from storage or the UI, so the rest of the app can
   * assume a sane window.
   */
  private clamp(from: string, to: string): DateRange {
    const max = this.maxDate;
    let f = from > max ? max : from;
    let t = to > max ? max : to;
    if (f > t) {
      f = t;
    }
    return { from: f, to: t };
  }

  setRange(from: string, to: string): void {
    if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
      return;
    }
    const next = this.clamp(from, to);
    const current = this.rangeSignal();
    if (next.from === current.from && next.to === current.to) {
      return;
    }
    this.rangeSignal.set(next);
    this.persist(next);
  }

  setFrom(from: string): void {
    this.setRange(from, this.rangeSignal().to);
  }

  setTo(to: string): void {
    this.setRange(this.rangeSignal().from, to);
  }

  /** Jump to a relative window ending today, e.g. the 1M / 3M / 1Y shortcuts. */
  setLastMonths(months: number): void {
    const to = new Date();
    const from = new Date();
    from.setMonth(from.getMonth() - months);
    this.setRange(toIsoDate(from), toIsoDate(to));
  }

  reset(): void {
    const def = this.defaultRange();
    this.setRange(def.from, def.to);
  }

  private persist(range: DateRange): void {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(this.STORAGE_KEY, JSON.stringify(range));
      } catch {
        // Storage full or blocked; the in-memory range still works.
      }
    }
  }
}
