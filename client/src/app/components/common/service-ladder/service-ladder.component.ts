import { Component, Input, OnChanges } from '@angular/core';
import { RouterLink } from '@angular/router';

/** A post just before or after a stay (e.g. where a pastor came from). */
export interface LadderPost {
  label: string;
  link: any[] | null;
  query?: Record<string, any>;
}

/** One row: a person at a place, or a place in a career, with the years listed. */
export interface LadderRow {
  key: string;
  label: string;
  link: any[] | null;
  /** 'pers', 'inst' or 'place': the record-link colour. */
  kind: 'pers' | 'inst' | 'place';
  /** Query parameters for this row's link, in place of the ladder's `linkQuery`. */
  query?: Record<string, any>;
  /** An id set after the name in the record-id face (a diocese's id). */
  code?: string;
  /** A line under the name (e.g. the names a diocese was printed under). */
  note?: string;
  /** Roles, or the place: set small after the name. */
  detail?: string;
  years: number[];
  /** Years to shade lightly: the row's subject was there, though not listed (a diocese that existed, the institution under another). */
  faint?: number[];
  /** Years to hatch: the row's subject did not exist then. */
  none?: number[];
  /** Years to flag in rubric: expected but not listed (a gap between listings). */
  miss?: number[];
  before?: LadderPost | null;
  after?: LadderPost | null;
  /** Picked out in rubric (e.g. the two ids of a possible duplicate). */
  mark?: boolean;
  /** Indented under the row before it: a child institution under its parent. */
  depth?: number;
}

/** What a cell shows: listed, flagged as missing, lightly shaded, hatched, or nothing. */
type LadderCell = 'on' | 'miss' | 'faint' | 'none' | '';

/** The key's wording, for a ladder that uses the light and hatched cells. */
export interface LadderKey {
  on: string;
  faint?: string;
  none?: string;
  miss?: string;
}

/**
 * A ladder of service: one row per person (or post), one column per almanac
 * year, the years listed filled in, so succession and overlap read at a
 * glance. Years that aren't consecutive (the 1838–1864 gap) get a marked
 * break; the selected year's column is picked out.
 */
@Component({
  selector: 'app-service-ladder',
  imports: [RouterLink],
  templateUrl: './service-ladder.component.html',
  styleUrl: './service-ladder.component.scss'
})
export class ServiceLadderComponent implements OnChanges {
  @Input() rows: LadderRow[] = [];
  /** The columns: every year to show, ascending. */
  @Input() years: number[] = [];
  @Input() selectedYear: number | null = null;
  /** Accessible name of the table. */
  @Input() caption = '';
  /** Query parameters for every row's link (e.g. keep the selected year). */
  @Input() linkQuery: Record<string, any> | null = null;
  /** Shown under the ladder when given; the light and hatched entries only if some row uses them. */
  @Input() key: LadderKey | null = null;

  view: (LadderRow & { cells: LadderCell[]; span: string })[] = [];
  hasFaint = false;
  hasNone = false;
  hasMiss = false;
  heads: { year: number; label: string; gapBefore: boolean }[] = [];
  columns = '';

  ngOnChanges(): void {
    const years = this.years;
    this.heads = years.map((y, i) => {
      const gapBefore = i > 0 && y - years[i - 1] > 1;
      // full years where a run starts, '34 elsewhere
      return { year: y, label: i === 0 || gapBefore ? String(y) : `’${String(y).slice(2)}`, gapBefore };
    });
    // a host can widen the name column or the narrowest year (--ladder-name, --ladder-year)
    this.columns = `minmax(var(--ladder-name, 11rem), 3fr) repeat(${years.length}, minmax(var(--ladder-year, 14px), 1fr))`;
    this.view = this.rows.map(r => {
      const sorted = [...r.years].sort((a, b) => a - b);
      const first = sorted[0], last = sorted[sorted.length - 1];
      const cells = years.map((y): LadderCell =>
        r.years.includes(y) ? 'on' : r.miss?.includes(y) ? 'miss' : r.none?.includes(y) ? 'none' : r.faint?.includes(y) ? 'faint' : '');
      return { ...r, cells, span: first === last ? `${first}` : `${first}–${last}` };
    });
    this.hasFaint = this.view.some(r => r.cells.includes('faint'));
    this.hasNone = this.view.some(r => r.cells.includes('none'));
    this.hasMiss = this.view.some(r => r.cells.includes('miss'));
  }
}
