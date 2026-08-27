import { Component, OnInit, ViewChild, ChangeDetectorRef, inject, effect } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NgApexchartsModule, ChartComponent, ApexAxisChartSeries, ApexChart, ApexXAxis, ApexYAxis, ApexTitleSubtitle, ApexPlotOptions, ApexDataLabels, ApexLegend, ApexTooltip, ApexTheme, ApexGrid } from 'ng-apexcharts';
import { ApiService, JobStatistics, CompanyStatistics, JobSearchResult, DateStatistics, JobSearchParams } from '../../services/api.service';
import { ThemeService } from '../../services/theme.service';
import { DateRangeService } from '../../services/date-range.service';
import { DateRangePickerComponent } from '../shared/date-range-picker/date-range-picker.component';
import { chartScale, compareIsoDate, formatShortDate, perfAnimations, perfXAxisLabels } from '../../utils/chart-perf';
import { afterNextPaint, onIdle, onIdleSequence } from '../../utils/on-idle';

export type ChartOptions = {
  series: ApexAxisChartSeries;
  chart: ApexChart;
  xaxis: ApexXAxis;
  yaxis: ApexYAxis;
  title: ApexTitleSubtitle;
  plotOptions: ApexPlotOptions;
  dataLabels: ApexDataLabels;
  legend: ApexLegend;
  tooltip: ApexTooltip;
  colors: string[];
  theme: ApexTheme;
  grid: ApexGrid;
};

export type JobFilterType = 'all' | 'new' | 'removed' | 'existing';

@Component({
  selector: 'app-time-curve',
  standalone: true,
  imports: [CommonModule, FormsModule, NgApexchartsModule, DateRangePickerComponent],
  templateUrl: './time-curve.component.html',
  styleUrls: ['./time-curve.component.css']
})
export class TimeCurveComponent implements OnInit {
  @ViewChild('chart') chart!: ChartComponent;

  /*
   * NOTE: use cdr.markForCheck(), never cdr.detectChanges().
   *
   * This application is zoneless. detectChanges() runs change detection on this
   * view directly and never goes through ApplicationRef.tick(), which is the
   * only thing that executes afterRender hooks. ng-apexcharts creates the chart
   * inside afterNextRender, so with detectChanges() the chart was queued and
   * then sat there until something else happened to schedule a tick - in
   * practice the job list HTTP response. That is why the chart appeared to
   * freeze and then complete at the exact moment the job rows appeared.
   *
   * markForCheck() notifies the zoneless ChangeDetectionScheduler, which
   * schedules a real tick, which runs the render hooks.
   */

  private themeService = inject(ThemeService);
  private apiService = inject(ApiService);
  private dateRange = inject(DateRangeService);
  private cdr = inject(ChangeDetectorRef);

  /** Cap on speculative company prefetches, so this does not scale with the company list. */
  private static readonly MAX_PREFETCHED_COMPANIES = 4;

  loading = true;
  error: string | null = null;

  companies: CompanyStatistics[] = [];
  selectedCompany: string = '';

  chartOptions: Partial<ChartOptions> | null = null;

  /** True while the chart is being redrawn, so the overlay can cover the stale chart. */
  chartUpdating = false;

  /**
   * Identifies the axis + theme the current chartOptions were built for. While
   * this is unchanged, only `series` is swapped, which keeps ng-apexcharts on
   * its in-place update path instead of a full rebuild.
   */
  private chartShapeKey: string | null = null;

  // Job list properties
  jobs: JobSearchResult[] = [];
  jobsLoading = false;
  jobsError: string | null = null;
  totalJobs = 0;
  currentPage = 0;
  pageSize = 20;
  pageSizeOptions = [20, 50, 100];

  // Filter state from chart interaction
  selectedDate: string | null = null;
  selectedFilterType: JobFilterType = 'all';
  sortedDates: DateStatistics[] = [];

  constructor() {
    // Start downloading and parsing the ApexCharts chunk (~186 KB) now, so it
    // overlaps the statistics request instead of following it. ng-apexcharts
    // imports it lazily at chart-creation time, which only happens once data has
    // arrived - putting a ~170ms fetch-and-parse squarely on the critical path
    // at the moment the chart should have been drawing.
    void import('apexcharts');

    // React to theme changes. This only rebuilds the chart options - it must not
    // touch filter state or fetch anything, otherwise toggling dark mode would
    // clear the user's selected date and fire an extra request.
    effect(() => {
      const isDark = this.themeService.isDark();
      if (this.selectedCompany && this.sortedDates.length > 0) {
        this.buildChart();
        this.cdr.markForCheck();
      }
    });
  }

  ngOnInit(): void {
    this.loadStatistics();
  }

  loadStatistics(): void {
    this.loading = true;
    this.error = null;

    this.apiService.getJobStatistics(this.dateRange.from(), this.dateRange.apiTo()).subscribe({
      next: (data: JobStatistics) => {
        this.companies = data.companies;

        if (this.companies.length > 0) {
          // Keep the current company if it survives into the new window;
          // only pick at random on a genuine first load, otherwise changing
          // the date range would jump the user to a different company.
          const stillPresent = this.companies.some(
            c => c.company_name === this.selectedCompany
          );
          if (!stillPresent) {
            const randomIndex = Math.floor(Math.random() * this.companies.length);
            this.selectedCompany = this.companies[randomIndex].company_name;
          }
          this.updateChart();
        } else {
          this.selectedCompany = '';
          this.chartOptions = null;
          this.sortedDates = [];
          this.jobs = [];
          this.totalJobs = 0;
        }

        this.loading = false;
        this.cdr.markForCheck();
      },
      error: (error) => {
        console.error('Error loading statistics:', error);
        this.error = error.status === 401
          ? 'Authentication required. Please set your API key in Settings.'
          : 'Failed to load statistics. Please check your API configuration.';
        this.loading = false;
        this.cdr.markForCheck();
      }
    });
  }

  onCompanyChange(): void {
    // Rebuilding the chart blocks the main thread for a couple of hundred
    // milliseconds. Show the overlay first and let the browser paint it before
    // starting that work, otherwise the spinner only appears once the work is
    // already done - which is to say, never.
    //
    // The spinner animates `transform`, which the compositor drives, so it keeps
    // turning while the main thread is busy.
    this.chartUpdating = true;
    this.cdr.markForCheck();

    afterNextPaint(() => {
      this.updateChart();

      // Clear on the following paint so the overlay is not removed in the same
      // frame that draws the updated chart.
      afterNextPaint(() => {
        this.chartUpdating = false;
        this.cdr.markForCheck();
      });
    });
  }

  /**
   * Without trackBy, Angular destroys and recreates every row whenever `jobs` is
   * reassigned - on each page change, filter change and company switch - which
   * is a burst of DOM work next to a chart that is often still animating.
   */
  trackJobById(_index: number, job: JobSearchResult): number {
    return job.id;
  }

  private getChartThemeOptions() {
    const isDark = this.themeService.isDark();
    return {
      background: isDark ? '#282828' : '#faf8f5',
      foreColor: isDark ? '#b0b0b0' : '#5a5a5a',
      gridColor: isDark ? '#404040' : '#d5cfc5',
      titleColor: isDark ? '#e8e8e8' : '#2d2d2d',
      labelColor: isDark ? '#b0b0b0' : '#5a5a5a',
      tooltipTheme: isDark ? 'dark' as const : 'light' as const,
      mode: isDark ? 'dark' as const : 'light' as const
    };
  }

  /**
   * Switch to the currently selected company: recompute its date series, rebuild
   * the chart, reset any drill-down filter and reload the job list.
   */
  updateChart(): void {
    const company = this.companies.find(c => c.company_name === this.selectedCompany);

    if (!company) {
      return;
    }

    // The API returns dates newest-first; render oldest-first. These are ISO
    // strings, so compare them directly instead of allocating Dates per comparison.
    this.sortedDates = [...company.dates].sort((a, b) => compareIsoDate(a.date, b.date));

    this.buildChart();

    // Reset filters and load all jobs for this company
    this.selectedDate = null;
    this.selectedFilterType = 'all';
    this.currentPage = 0;
    this.loadJobs();

    this.cdr.markForCheck();
  }

  /**
   * Rebuild the chart options from `sortedDates`. Pure with respect to filter
   * state and the network.
   *
   * Only `series` is rebuilt when nothing else has actually changed. This is
   * load-bearing: ng-apexcharts takes a cheap updateSeries() path when series is
   * the ONLY input whose reference changed, and otherwise destroys and recreates
   * the whole chart. Profiling a company switch showed that teardown costing
   * ~170ms of getBBox (forced synchronous layout) plus ~250ms of DOM add/remove.
   *
   * All companies are scraped on the same dates, so switching company normally
   * leaves the categories identical and only the bar values differ.
   */
  private buildChart(): void {
    const existingJobsData = this.sortedDates.map(stat => {
      return stat.open_positions - stat.newly_added;
    });

    const newJobsData = this.sortedDates.map(stat => stat.newly_added);

    const removedJobsData = this.sortedDates.map(stat => -stat.removed);

    // Memoised formatter; toLocaleDateString rebuilds an Intl.DateTimeFormat per call.
    const categories = this.sortedDates.map(stat => formatShortDate(stat.date));

    const series = [
      { name: 'Removed Jobs', data: removedJobsData },
      { name: 'Existing Jobs', data: existingJobsData },
      { name: 'New Jobs', data: newJobsData }
    ];

    const themeMode = this.themeService.isDark() ? 'dark' : 'light';
    const categoryKey = `${themeMode}|${categories.length}|${categories[0]}|${categories[categories.length - 1]}`;

    if (this.chartOptions && this.chartShapeKey === categoryKey) {
      // Same axis and same theme: swap the data only, keeping every other option
      // object referentially identical so ng-apexcharts updates in place.
      this.chartOptions = { ...this.chartOptions, series };
      return;
    }

    this.chartShapeKey = categoryKey;
    this.chartOptions = this.buildChartShape(series, categories);
  }

  /** Full option set. Only rebuilt when the axis or the theme actually changes. */
  private buildChartShape(
    series: ApexAxisChartSeries,
    categories: string[]
  ): Partial<ChartOptions> {
    const self = this;
    const theme = this.getChartThemeOptions();
    const points = chartScale(3, this.sortedDates.length);
    const xLabels = perfXAxisLabels(points);

    return {
      series,
      chart: {
        type: 'bar',
        height: 450,
        stacked: true,
        background: theme.background,
        foreColor: theme.foreColor,
        animations: perfAnimations(points),
        toolbar: {
          show: true,
          tools: {
            download: true,
            zoom: true,
            zoomin: true,
            zoomout: true,
            pan: true,
            reset: true
          }
        },
        events: {
          dataPointSelection: function(event: any, chartContext: any, config: any) {
            const seriesIndex = config.seriesIndex;
            const dataPointIndex = config.dataPointIndex;
            self.onChartClick(seriesIndex, dataPointIndex);
          }
        }
      },
      theme: {
        mode: theme.mode
      },
      grid: {
        borderColor: theme.gridColor,
        strokeDashArray: 3
      },
      plotOptions: {
        bar: {
          horizontal: false,
          columnWidth: '60%'
        }
      },
      dataLabels: {
        enabled: false
      },
      xaxis: {
        categories: categories,
        // Cap the label COUNT so widening the date range thins labels out
        // instead of overlapping them.
        tickAmount: xLabels.tickAmount,
        title: {
          text: 'Date',
          style: {
            color: theme.labelColor
          }
        },
        labels: {
          rotate: xLabels.rotate,
          hideOverlappingLabels: xLabels.hideOverlappingLabels,
          style: {
            colors: theme.labelColor
          }
        },
        axisBorder: {
          color: theme.gridColor
        },
        axisTicks: {
          color: theme.gridColor
        }
      },
      yaxis: {
        title: {
          text: 'Number of Jobs',
          style: {
            color: theme.labelColor
          }
        },
        labels: {
          style: {
            colors: theme.labelColor
          }
        }
      },
      title: {
        // Deliberately does NOT include the company name. The selected company
        // is already shown in the dropdown directly above and in the section
        // heading; putting it here would make `title` change on every company
        // switch, which costs ng-apexcharts' cheap updateSeries() path and
        // forces a full chart teardown instead.
        text: 'Job Statistics',
        align: 'left',
        style: {
          fontSize: '20px',
          fontWeight: 'bold',
          color: theme.titleColor
        }
      },
      legend: {
        show: true,
        position: 'top',
        horizontalAlign: 'right',
        labels: {
          colors: theme.labelColor
        }
      },
      tooltip: {
        enabled: true,
        shared: true,
        intersect: false,
        theme: theme.tooltipTheme,
        y: {
          formatter: (value: number) => {
            return Math.abs(value) + ' jobs';
          }
        }
      },
      colors: ['#F44336', '#2196F3', '#4CAF50']
    };
  }

  onChartClick(seriesIndex: number, dataPointIndex: number): void {
    const dateData = this.sortedDates[dataPointIndex];
    if (!dateData) return;

    this.selectedDate = dateData.date;

    // Map series index to filter type
    // 0 = Removed, 1 = Existing, 2 = New
    switch (seriesIndex) {
      case 0:
        this.selectedFilterType = 'removed';
        break;
      case 1:
        this.selectedFilterType = 'existing';
        break;
      case 2:
        this.selectedFilterType = 'new';
        break;
      default:
        this.selectedFilterType = 'all';
    }

    this.currentPage = 0;
    this.loadJobs();
    this.cdr.markForCheck();
  }

  clearFilter(): void {
    this.selectedDate = null;
    this.selectedFilterType = 'all';
    this.currentPage = 0;
    this.loadJobs();
  }

  /** Build the job-search params for a given page of the current selection. */
  private jobParams(page: number): JobSearchParams {
    const params: JobSearchParams = {
      company_name: this.selectedCompany,
      skip: page * this.pageSize,
      limit: this.pageSize
    };

    if (this.selectedDate) {
      params.found_on_date = this.selectedDate;

      // Add job_status filter if a specific type is selected
      if (this.selectedFilterType && this.selectedFilterType !== 'all') {
        params.job_status = this.selectedFilterType;
      }
    }

    return params;
  }

  /**
   * Speculatively fetch what the user is most likely to want next.
   *
   * Measured: switching company and paging each cost exactly one job-list
   * request (~6-9 KB, ~130ms). Both are cheap enough to be worth fetching ahead,
   * and ApiService caches the result so the real request is served from memory.
   *
   * Deliberately bounded. Prefetching every company would scale with the
   * company list, and this is speculative work the user never asked for, so it
   * covers the immediate neighbours only.
   */
  private prefetchLikelyNext(): void {
    const tasks: Array<() => void> = [];

    // The next page, if there is one. Most likely next action, so first.
    if (this.currentPage + 1 < this.totalPages) {
      const params = this.jobParams(this.currentPage + 1);
      tasks.push(() => this.apiService.prefetchJobs(params));
    }

    // The previous page, cheap and likely if the user is paging backwards.
    if (this.currentPage > 0) {
      const params = this.jobParams(this.currentPage - 1);
      tasks.push(() => this.apiService.prefetchJobs(params));
    }

    // The first page of the other companies in the dropdown. Only meaningful
    // for the unfiltered view: a date/status filter belongs to the company the
    // user clicked on and does not carry over.
    if (!this.selectedDate) {
      const others = this.companies
        .map(c => c.company_name)
        .filter(name => name !== this.selectedCompany)
        .slice(0, TimeCurveComponent.MAX_PREFETCHED_COMPANIES);

      for (const name of others) {
        tasks.push(() => this.apiService.prefetchJobs({
          company_name: name,
          skip: 0,
          limit: this.pageSize
        }));
      }
    }

    // Spaced out, not fired together: their responses would otherwise all arrive
    // during chart construction and be parsed on the main thread.
    onIdleSequence(tasks);
  }

  loadJobs(): void {
    if (!this.selectedCompany) return;

    this.jobsLoading = true;
    this.jobsError = null;

    const params = this.jobParams(this.currentPage);

    this.apiService.searchJobs(params).subscribe({
      next: (result) => {
        this.jobs = result.jobs;
        this.totalJobs = result.total;
        this.jobsLoading = false;
        this.cdr.markForCheck();

        // Only once the visible page is done: warm what the user is most likely
        // to ask for next. Scheduled on idle so it cannot delay this render.
        onIdle(() => this.prefetchLikelyNext());
      },
      error: (error) => {
        console.error('Error loading jobs:', error);
        this.jobsError = 'Failed to load jobs';
        this.jobsLoading = false;
        this.cdr.markForCheck();
      }
    });
  }

  onPageChange(page: number): void {
    this.currentPage = page;
    this.loadJobs();
  }

  onPageSizeChange(): void {
    this.currentPage = 0;
    this.loadJobs();
  }

  get totalPages(): number {
    return Math.ceil(this.totalJobs / this.pageSize);
  }

  get pageNumbers(): number[] {
    const pages: number[] = [];
    const maxVisible = 5;
    let start = Math.max(0, this.currentPage - Math.floor(maxVisible / 2));
    let end = Math.min(this.totalPages, start + maxVisible);

    if (end - start < maxVisible) {
      start = Math.max(0, end - maxVisible);
    }

    for (let i = start; i < end; i++) {
      pages.push(i);
    }
    return pages;
  }

  getFilterLabel(): string {
    if (!this.selectedDate) return 'All Jobs';

    const dateLabel = new Date(this.selectedDate).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });

    switch (this.selectedFilterType) {
      case 'new':
        return `New Jobs on ${dateLabel}`;
      case 'removed':
        return `Jobs Removed after ${dateLabel}`;
      case 'existing':
        return `Existing Jobs on ${dateLabel}`;
      default:
        return `Jobs on ${dateLabel}`;
    }
  }

  refresh(): void {
    // An explicit refresh must go to the network, otherwise the cache would make
    // the button do nothing.
    this.apiService.clearStatisticsCache();
    this.apiService.clearJobCache();
    this.loadStatistics();
  }

  /** The shared date range changed; refetch for the new window. */
  onRangeChange(): void {
    // Cached and prefetched job lists belong to the previous window's selection;
    // drop them rather than risk serving them for the new one.
    this.apiService.clearJobCache();
    this.loadStatistics();
  }
}
