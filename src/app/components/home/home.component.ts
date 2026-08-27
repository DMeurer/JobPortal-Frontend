import { Component, OnInit, ViewChild, ChangeDetectorRef, inject, effect } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { NgApexchartsModule, ChartComponent, ApexAxisChartSeries, ApexChart, ApexXAxis, ApexYAxis, ApexTitleSubtitle, ApexStroke, ApexLegend, ApexTooltip, ApexMarkers, ApexTheme, ApexGrid } from 'ng-apexcharts';
import { ApiService, JobStatistics } from '../../services/api.service';
import { DateRangeService } from '../../services/date-range.service';
import { DateRangePickerComponent } from '../shared/date-range-picker/date-range-picker.component';
import { ThemeService } from '../../services/theme.service';
import {
  chartScale,
  compareIsoDate,
  formatShortDate,
  perfAnimations,
  perfMarkers,
  perfStroke,
  perfTooltipSharing,
  perfXAxisLabels
} from '../../utils/chart-perf';

export type ChartOptions = {
  series: ApexAxisChartSeries;
  chart: ApexChart;
  xaxis: ApexXAxis;
  yaxis: ApexYAxis;
  title: ApexTitleSubtitle;
  stroke: ApexStroke;
  legend: ApexLegend;
  tooltip: ApexTooltip;
  markers: ApexMarkers;
  colors: string[];
  theme: ApexTheme;
  grid: ApexGrid;
};

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [CommonModule, RouterLink, NgApexchartsModule, DateRangePickerComponent],
  templateUrl: './home.component.html',
  styleUrls: ['./home.component.css']
})
export class HomeComponent implements OnInit {
  @ViewChild('totalChart') totalChart!: ChartComponent;
  @ViewChild('companiesChart') companiesChart!: ChartComponent;

  /*
   * NOTE: use cdr.markForCheck(), never cdr.detectChanges().
   *
   * This application is zoneless. detectChanges() runs change detection on this
   * view directly and never goes through ApplicationRef.tick(), which is the
   * only thing that executes afterRender hooks. ng-apexcharts creates the chart
   * inside afterNextRender, so with detectChanges() chart creation was queued
   * and then waited for some unrelated event to schedule a tick.
   */

  private themeService = inject(ThemeService);
  private apiService = inject(ApiService);
  private dateRange = inject(DateRangeService);
  private cdr = inject(ChangeDetectorRef);

  loading = true;
  error: string | null = null;
  lastUpdated: Date | null = null;

  // Chart options for total sum chart
  totalChartOptions: Partial<ChartOptions> | null = null;

  // Chart options for individual companies chart
  companiesChartOptions: Partial<ChartOptions> | null = null;

  // Store the data for re-rendering on theme change
  private cachedCategories: string[] = [];
  private cachedTotalSeries: ApexAxisChartSeries = [];
  private cachedCompaniesSeries: ApexAxisChartSeries = [];

  constructor() {
    // Start downloading and parsing the ApexCharts chunk (~186 KB) now, so it
    // overlaps the statistics request instead of following it. ng-apexcharts
    // imports it lazily at chart-creation time, which only happens once data has
    // arrived - putting a ~170ms fetch-and-parse squarely on the critical path
    // at the moment the charts should have been drawing.
    void import('apexcharts');

    // React to theme changes
    effect(() => {
      const isDark = this.themeService.isDark();
      if (this.cachedCategories.length > 0) {
        this.createTotalChart(this.cachedCategories, this.cachedTotalSeries);
        this.createCompaniesChart(this.cachedCategories, this.cachedCompaniesSeries);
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
        this.processStatistics(data);
        this.lastUpdated = new Date();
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

  processStatistics(data: JobStatistics): void {
    try {
      // Get all unique dates across all companies
      const allDates = new Set<string>();
      for (const company of data.companies) {
        for (const stat of company.dates) {
          allDates.add(stat.date);
        }
      }

      // ISO dates sort chronologically as plain strings, so this avoids
      // allocating two Date objects for every comparison.
      const sortedDates = Array.from(allDates).sort(compareIsoDate);

      // Column index per date, so filling each company's row below is O(1) per point.
      const dateIndex = new Map<string, number>();
      for (let i = 0; i < sortedDates.length; i++) {
        dateIndex.set(sortedDates[i], i);
      }

      // Build the per-company series and accumulate the overall total in the same
      // pass. The previous version re-scanned every company's date array for every
      // date with Array.find, i.e. O(companies x dates^2) string comparisons - a few
      // million on a year of data, all of it blocking the main thread before the
      // chart even received its data.
      const totalData = new Array<number>(sortedDates.length).fill(0);

      const companiesSeries: ApexAxisChartSeries = data.companies.map(company => {
        const seriesData = new Array<number>(sortedDates.length).fill(0);

        for (const stat of company.dates) {
          const i = dateIndex.get(stat.date);
          if (i === undefined) {
            continue;
          }
          // Accumulate the delta so that a repeated (company, date) row overwrites
          // rather than double-counts, staying consistent with the series above.
          totalData[i] += stat.open_positions - seriesData[i];
          seriesData[i] = stat.open_positions;
        }

        return {
          name: company.company_name,
          data: seriesData
        };
      });

      const totalSeries: ApexAxisChartSeries = [{
        name: 'Total Open Positions',
        data: totalData
      }];

      // Format dates for display (memoised; toLocaleDateString rebuilds an
      // Intl.DateTimeFormat on every call).
      const formattedDates = sortedDates.map(formatShortDate);

      // Cache data for theme change re-render
      this.cachedCategories = formattedDates;
      this.cachedTotalSeries = totalSeries;
      this.cachedCompaniesSeries = companiesSeries;

      // Create charts
      this.createTotalChart(formattedDates, totalSeries);
      this.createCompaniesChart(formattedDates, companiesSeries);
    } catch (error) {
      console.error('Error processing statistics:', error);
      this.error = 'Failed to process statistics data';
      this.loading = false;
      this.cdr.markForCheck();
    }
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

  createTotalChart(categories: string[], series: ApexAxisChartSeries): void {
    const theme = this.getChartThemeOptions();
    const scale = chartScale(series.length, categories.length);
    const xLabels = perfXAxisLabels(scale);

    this.totalChartOptions = {
      series: series,
      chart: {
        type: 'line',
        height: 400,
        background: theme.background,
        foreColor: theme.foreColor,
        animations: perfAnimations(scale),
        zoom: {
          enabled: true,
          type: 'x',
          autoScaleYaxis: true
        },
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
        }
      },
      theme: {
        mode: theme.mode
      },
      grid: {
        borderColor: theme.gridColor,
        strokeDashArray: 3
      },
      stroke: perfStroke(scale, 3),
      title: {
        text: 'Total Open Positions - All Companies',
        align: 'left',
        style: {
          fontSize: '20px',
          fontWeight: 'bold',
          color: theme.titleColor
        }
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
          text: 'Number of Positions',
          style: {
            color: theme.labelColor
          }
        },
        labels: {
          style: {
            colors: theme.labelColor
          }
        },
        min: 0
      },
      tooltip: {
        enabled: true,
        theme: theme.tooltipTheme,
        y: {
          formatter: (value: number) => {
            return value + ' positions';
          }
        }
      },
      markers: perfMarkers(scale, 4, 6),
      colors: ['#008FFB'],
      legend: {
        show: true,
        position: 'top',
        horizontalAlign: 'right',
        labels: {
          colors: theme.labelColor
        }
      }
    };
  }

  createCompaniesChart(categories: string[], series: ApexAxisChartSeries): void {
    const theme = this.getChartThemeOptions();
    // One series per company, so cost here is multiplicative: this is the chart
    // that actually hurts.
    const scale = chartScale(series.length, categories.length);
    const xLabels = perfXAxisLabels(scale);

    this.companiesChartOptions = {
      series: series,
      chart: {
        type: 'line',
        height: 500,
        background: theme.background,
        foreColor: theme.foreColor,
        animations: perfAnimations(scale),
        zoom: {
          enabled: true,
          type: 'x',
          autoScaleYaxis: true
        },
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
        }
      },
      theme: {
        mode: theme.mode
      },
      grid: {
        borderColor: theme.gridColor,
        strokeDashArray: 3
      },
      stroke: perfStroke(scale, 2),
      title: {
        text: 'Open Positions by Company',
        align: 'left',
        style: {
          fontSize: '20px',
          fontWeight: 'bold',
          color: theme.titleColor
        }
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
          text: 'Number of Positions',
          style: {
            color: theme.labelColor
          }
        },
        labels: {
          style: {
            colors: theme.labelColor
          }
        },
        min: 0
      },
      tooltip: {
        enabled: true,
        ...perfTooltipSharing(scale),
        theme: theme.tooltipTheme,
        y: {
          formatter: (value: number) => {
            return value + ' positions';
          }
        }
      },
      markers: perfMarkers(scale, 3, 5),
      legend: {
        show: true,
        position: 'top',
        horizontalAlign: 'right',
        floating: false,
        fontSize: '12px',
        labels: {
          colors: theme.labelColor
        }
      },
      colors: ['#008FFB', '#00E396', '#FEB019', '#FF4560', '#775DD0', '#546E7A', '#26a69a', '#D10CE8']
    };
  }

  refresh(): void {
    // An explicit refresh must go to the network, otherwise the cache would make
    // the button do nothing.
    this.apiService.clearStatisticsCache();
    this.loadStatistics();
  }

  /** The shared date range changed; refetch for the new window. */
  onRangeChange(): void {
    this.loadStatistics();
  }
}
