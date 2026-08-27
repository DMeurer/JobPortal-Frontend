import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      // The shell renders routerLink navigation, which needs a router.
      providers: [provideRouter([])],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('should render the application title', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Job Portal');
  });

  it('should render navigation to both chart pages', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    const navText = Array.from(compiled.querySelectorAll('.nav-item'))
      .map(el => el.textContent?.trim() ?? '');

    expect(navText.some(t => t.includes('Dashboard'))).toBe(true);
    expect(navText.some(t => t.includes('Time Curve'))).toBe(true);
  });
});
