import { Component, Output, EventEmitter, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DateRangeService } from '../../../services/date-range.service';

/**
 * Reporting-window picker shared by the Dashboard and the Time Curve.
 *
 * The range itself lives in DateRangeService, so both pages stay in sync and the
 * selection survives navigation. This component only edits it and reports when
 * it settles.
 */
@Component({
  selector: 'app-date-range-picker',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './date-range-picker.component.html',
  styleUrls: ['./date-range-picker.component.css']
})
export class DateRangePickerComponent {
  private dateRange = inject(DateRangeService);

  /** Emitted whenever the committed range changes, so the page can refetch. */
  @Output() rangeChange = new EventEmitter<void>();

  readonly from = this.dateRange.from;
  readonly to = this.dateRange.to;

  /** No future dates: both inputs are capped at today. */
  readonly maxDate = this.dateRange.maxDate;

  readonly shortcuts = [
    { label: '1M', months: 1 },
    { label: '3M', months: 3 },
    { label: '6M', months: 6 },
    { label: '1Y', months: 12 }
  ];

  onFromChange(value: string): void {
    const before = this.dateRange.range();
    this.dateRange.setFrom(value);
    this.emitIfChanged(before);
  }

  onToChange(value: string): void {
    const before = this.dateRange.range();
    this.dateRange.setTo(value);
    this.emitIfChanged(before);
  }

  applyMonths(months: number): void {
    const before = this.dateRange.range();
    this.dateRange.setLastMonths(months);
    this.emitIfChanged(before);
  }

  /** Highlight the shortcut matching the current range, if any. */
  isActive(months: number): boolean {
    const to = new Date();
    const from = new Date();
    from.setMonth(from.getMonth() - months);
    const pad = (n: number) => String(n).padStart(2, '0');
    const iso = (d: Date) =>
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return this.from() === iso(from) && this.to() === iso(to);
  }

  private emitIfChanged(before: { from: string; to: string }): void {
    const after = this.dateRange.range();
    if (after.from !== before.from || after.to !== before.to) {
      this.rangeChange.emit();
    }
  }
}
