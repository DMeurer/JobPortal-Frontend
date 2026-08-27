import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';
import { catchError, shareReplay, tap } from 'rxjs/operators';
import { SettingsService } from './settings.service';

export interface DateStatistics {
  date: string;
  open_positions: number;
  newly_added: number;
  removed: number;
}

export interface CompanyStatistics {
  company_name: string;
  dates: DateStatistics[];
}

export interface JobStatistics {
  companies: CompanyStatistics[];
}

export interface JobSearchResult {
  id: number;
  company_name: string;
  job_id: string | null;
  url: string | null;
  title: string | null;
  function: string | null;
  level: string | null;
  contract_type: string | null;
  work_location: string | null;
  work_location_short: string | null;
  all_locations: string | null;
  country: string | null;
  department: string | null;
  flexibility: string | null;
  keywords: string | null;
  date_added: string | null;
  first_seen: string | null;
  last_seen: string | null;
}

export interface PaginatedJobSearchResult {
  jobs: JobSearchResult[];
  total: number;
  skip: number;
  limit: number;
}

export interface FilterOptions {
  companies: string[];
  levels: string[];
  functions: string[];
}

export interface JobSearchParams {
  company_name?: string;
  company_names?: string[];
  found_on_date?: string;
  job_status?: 'new' | 'existing' | 'removed';
  title_contains?: string;
  title_regex?: string;
  level?: string;
  levels?: string[];
  function?: string;
  function_regex?: string;
  skip?: number;
  limit?: number;
}

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  constructor(
    private http: HttpClient,
    private settingsService: SettingsService
  ) {}

  private getHeaders(): HttpHeaders {
    const apiKey = this.settingsService.getApiKey();
    let headers = new HttpHeaders({
      'Content-Type': 'application/json'
    });

    if (apiKey) {
      headers = headers.set('X-API-Key', apiKey);
    }

    return headers;
  }

  private getApiUrl(): string {
    return this.settingsService.getApiUrl();
  }

  /**
   * Cached statistics responses, keyed by reporting window.
   *
   * The Dashboard and the Time Curve request the same window from the same
   * endpoint, so navigating between them refetched an identical payload
   * (~20 KB). Statistics only change when the scrapers run and the materialized
   * view is refreshed - once a day - so a short cache is safe and makes the
   * second page render without waiting on the network.
   */
  private statsCache = new Map<string, { at: number; result: JobStatistics }>();
  private statsInFlight = new Map<string, Observable<JobStatistics>>();
  private readonly STATS_CACHE_TTL_MS = 2 * 60 * 1000;

  /**
   * Job statistics, optionally limited to a reporting window.
   *
   * Passing a window is strongly preferred: the backend bounds its scan to the
   * window (plus one lead-in date), so a narrow range is cheaper to compute as
   * well as smaller to transfer. newly_added/removed on the first reported date
   * are still diffed against the scrape date before the window.
   */
  getJobStatistics(dateFrom?: string, dateTo?: string): Observable<JobStatistics> {
    const key = `${dateFrom ?? ''}|${dateTo ?? ''}`;

    const cached = this.statsCache.get(key);
    if (cached && Date.now() - cached.at < this.STATS_CACHE_TTL_MS) {
      return of(cached.result);
    }

    const pending = this.statsInFlight.get(key);
    if (pending) {
      return pending;
    }

    let params = new HttpParams().set('statistics', 'true');
    if (dateFrom) {
      params = params.set('date_from', dateFrom);
    }
    if (dateTo) {
      params = params.set('date_to', dateTo);
    }

    const url = `${this.getApiUrl()}/api/jobs`;
    const request$ = this.http.get<JobStatistics>(url, {
      headers: this.getHeaders(), params
    }).pipe(
      tap(result => {
        this.statsInFlight.delete(key);
        this.statsCache.set(key, { at: Date.now(), result });
      }),
      catchError(err => {
        this.statsInFlight.delete(key);
        return throwError(() => err);
      }),
      shareReplay({ bufferSize: 1, refCount: false })
    );

    this.statsInFlight.set(key, request$);
    return request$;
  }

  /** Drop cached statistics, e.g. after a manual refresh. */
  clearStatisticsCache(): void {
    this.statsCache.clear();
    this.statsInFlight.clear();
  }

  getFilterOptions(): Observable<FilterOptions> {
    const url = `${this.getApiUrl()}/api/jobs/filters`;
    return this.http.get<FilterOptions>(url, { headers: this.getHeaders() });
  }

  /**
   * Short-lived cache of job-search responses.
   *
   * This exists so speculative prefetching is worth doing: a prefetched page is
   * only useful if the real request later finds it here instead of going to the
   * network. Job data changes once a day when the scrapers run, so a couple of
   * minutes is comfortably safe and still bounds how stale a view can get.
   */
  private jobCache = new Map<string, { at: number; result: PaginatedJobSearchResult }>();

  /** Requests already on the wire, so a prefetch and a real request coalesce. */
  private jobInFlight = new Map<string, Observable<PaginatedJobSearchResult>>();

  private readonly JOB_CACHE_TTL_MS = 2 * 60 * 1000;

  /** Keeps the cache from growing without bound during a long session. */
  private readonly JOB_CACHE_MAX_ENTRIES = 80;

  private buildJobParams(params: JobSearchParams): HttpParams {
    let httpParams = new HttpParams();

    if (params.company_name) {
      httpParams = httpParams.set('company_name', params.company_name);
    }
    if (params.company_names && params.company_names.length > 0) {
      httpParams = httpParams.set('company_names', params.company_names.join(','));
    }
    if (params.found_on_date) {
      httpParams = httpParams.set('found_on_date', params.found_on_date);
    }
    if (params.job_status) {
      httpParams = httpParams.set('job_status', params.job_status);
    }
    if (params.title_contains) {
      httpParams = httpParams.set('title_contains', params.title_contains);
    }
    if (params.title_regex) {
      httpParams = httpParams.set('title_regex', params.title_regex);
    }
    if (params.level) {
      httpParams = httpParams.set('level', params.level);
    }
    if (params.levels && params.levels.length > 0) {
      httpParams = httpParams.set('levels', params.levels.join(','));
    }
    if (params.function) {
      httpParams = httpParams.set('function', params.function);
    }
    if (params.function_regex) {
      httpParams = httpParams.set('function_regex', params.function_regex);
    }
    if (params.skip !== undefined) {
      httpParams = httpParams.set('skip', params.skip.toString());
    }
    if (params.limit !== undefined) {
      httpParams = httpParams.set('limit', params.limit.toString());
    }

    return httpParams;
  }

  private jobCacheKey(httpParams: HttpParams): string {
    // HttpParams.toString() orders keys consistently for a given build order,
    // but sort explicitly so two equivalent requests cannot miss each other.
    return httpParams.keys().sort()
      .map(k => `${k}=${httpParams.getAll(k)?.join(',')}`)
      .join('&');
  }

  searchJobs(params: JobSearchParams): Observable<PaginatedJobSearchResult> {
    const httpParams = this.buildJobParams(params);
    const key = this.jobCacheKey(httpParams);

    const cached = this.jobCache.get(key);
    if (cached && Date.now() - cached.at < this.JOB_CACHE_TTL_MS) {
      return of(cached.result);
    }

    const pending = this.jobInFlight.get(key);
    if (pending) {
      return pending;
    }

    const url = `${this.getApiUrl()}/api/jobs`;
    const request$ = this.http.get<PaginatedJobSearchResult>(url, {
      headers: this.getHeaders(),
      params: httpParams
    }).pipe(
      tap(result => {
        this.jobInFlight.delete(key);
        this.storeJobResult(key, result);
      }),
      catchError(err => {
        this.jobInFlight.delete(key);
        return throwError(() => err);
      }),
      // Without this every subscriber would trigger its own HTTP request,
      // defeating the coalescing above.
      shareReplay({ bufferSize: 1, refCount: false })
    );

    this.jobInFlight.set(key, request$);
    return request$;
  }

  /**
   * Warm the cache for a request the user has not made yet.
   *
   * Fire-and-forget and deliberately quiet: a failed prefetch must never surface
   * as an error, because nothing asked for this data. Skips work that is already
   * cached or already in flight.
   */
  prefetchJobs(params: JobSearchParams): void {
    const key = this.jobCacheKey(this.buildJobParams(params));

    const cached = this.jobCache.get(key);
    if (cached && Date.now() - cached.at < this.JOB_CACHE_TTL_MS) {
      return;
    }
    if (this.jobInFlight.has(key)) {
      return;
    }

    this.searchJobs(params).subscribe({
      next: () => {},
      error: () => {}
    });
  }

  /** Drop cached job results, e.g. when the reporting window changes. */
  clearJobCache(): void {
    this.jobCache.clear();
    this.jobInFlight.clear();
  }

  private storeJobResult(key: string, result: PaginatedJobSearchResult): void {
    if (this.jobCache.size >= this.JOB_CACHE_MAX_ENTRIES) {
      // Map preserves insertion order, so the first key is the oldest.
      const oldest = this.jobCache.keys().next().value;
      if (oldest !== undefined) {
        this.jobCache.delete(oldest);
      }
    }
    this.jobCache.set(key, { at: Date.now(), result });
  }

  testConnection(): Observable<any> {
    const url = `${this.getApiUrl()}/`;
    return this.http.get(url, { headers: this.getHeaders() });
  }
}
