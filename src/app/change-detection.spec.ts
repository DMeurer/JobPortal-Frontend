import { ApplicationRef, ChangeDetectorRef, Component, Injector, afterNextRender, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';

/**
 * Pins the change-detection constraint this app depends on.
 *
 * The app is zoneless. ng-apexcharts builds its chart inside afterNextRender,
 * and afterRender hooks are executed by ApplicationRef.tick() only.
 * ChangeDetectorRef.detectChanges() refreshes a single view directly and never
 * reaches tick(), so calling it after setting chart options left the chart
 * queued until some unrelated event (in practice, an HTTP response) happened to
 * schedule a tick. The chart then appeared all at once, long after it should
 * have.
 *
 * If these tests fail, the components' use of markForCheck() needs revisiting.
 */
@Component({
  selector: 'app-render-hook-probe',
  standalone: true,
  template: '<span>{{ value }}</span>',
})
class RenderHookProbe {
  value = 0;
  hookRan = false;

  readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);

  scheduleRenderHook(): void {
    afterNextRender({ read: () => { this.hookRan = true; } }, { injector: this.injector });
  }
}

describe('zoneless change detection and afterRender hooks', () => {
  it('detectChanges() does NOT run afterRender hooks', () => {
    const fixture = TestBed.createComponent(RenderHookProbe);
    const probe = fixture.componentInstance;

    probe.scheduleRenderHook();
    probe.value = 1;
    probe.cdr.detectChanges();

    // The view updated...
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('1');
    // ...but the render hook is still queued. This is the bug.
    expect(probe.hookRan).toBe(false);
  });

  it('ApplicationRef.tick() DOES run afterRender hooks', () => {
    const fixture = TestBed.createComponent(RenderHookProbe);
    const probe = fixture.componentInstance;

    probe.scheduleRenderHook();
    probe.cdr.detectChanges();
    expect(probe.hookRan).toBe(false);

    TestBed.inject(ApplicationRef).tick();

    expect(probe.hookRan).toBe(true);
  });

  it('markForCheck() schedules a tick, so afterRender hooks run', async () => {
    const fixture = TestBed.createComponent(RenderHookProbe);
    const probe = fixture.componentInstance;
    fixture.autoDetectChanges();

    probe.scheduleRenderHook();
    probe.value = 2;
    probe.cdr.markForCheck();

    await fixture.whenStable();

    expect(probe.hookRan).toBe(true);
  });
});
