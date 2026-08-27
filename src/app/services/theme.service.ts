import { Injectable, signal, computed, effect } from '@angular/core';

export type Theme = 'light' | 'dark';

@Injectable({
  providedIn: 'root'
})
export class ThemeService {
  private readonly STORAGE_KEY = 'app-theme';

  // Signal for reactive theme state
  private themeSignal = signal<Theme>(this.getInitialTheme());

  // Public computed signal for reading current theme
  readonly theme = computed(() => this.themeSignal());
  readonly isDark = computed(() => this.themeSignal() === 'dark');

  constructor() {
    // Apply theme on initialization
    this.applyTheme(this.themeSignal());

    // Listen for system preference changes
    const media = this.colorSchemeQuery();
    if (media) {
      media.addEventListener('change', (e) => {
        // Only auto-switch if user hasn't set a preference
        if (!this.readStored()) {
          const newTheme = e.matches ? 'dark' : 'light';
          this.themeSignal.set(newTheme);
          this.applyTheme(newTheme);
        }
      });
    }
  }

  /**
   * The dark-mode media query, or null where matchMedia is unavailable.
   *
   * jsdom implements window but not matchMedia, and it is absent under SSR too,
   * so `typeof window !== 'undefined'` is not a sufficient guard on its own.
   */
  private colorSchemeQuery(): MediaQueryList | null {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return null;
    }
    return window.matchMedia('(prefers-color-scheme: dark)');
  }

  /**
   * Read the stored preference, tolerating environments without localStorage.
   *
   * `typeof window !== 'undefined'` does not imply localStorage exists: jsdom
   * provides a window but no localStorage, and browsers throw on access when
   * cookies are blocked. setTheme/clearPreference already guarded this; the read
   * paths did not, which threw "Cannot read properties of undefined (reading
   * 'getItem')" and broke every test that instantiated this service.
   */
  private readStored(): string | null {
    if (typeof localStorage === 'undefined') {
      return null;
    }
    try {
      return localStorage.getItem(this.STORAGE_KEY);
    } catch {
      return null;
    }
  }

  private getInitialTheme(): Theme {
    const stored = this.readStored();
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }

    // Fall back to browser preference
    return this.getSystemPreference();
  }

  private applyTheme(theme: Theme): void {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
      document.body.classList.remove('light-theme', 'dark-theme');
      document.body.classList.add(`${theme}-theme`);
    }
  }

  toggleTheme(): void {
    const newTheme = this.themeSignal() === 'dark' ? 'light' : 'dark';
    this.setTheme(newTheme);
  }

  setTheme(theme: Theme): void {
    this.themeSignal.set(theme);
    this.applyTheme(theme);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(this.STORAGE_KEY, theme);
    }
  }

  clearPreference(): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(this.STORAGE_KEY);
    }
    const systemTheme = this.getSystemPreference();
    this.themeSignal.set(systemTheme);
    this.applyTheme(systemTheme);
  }

  private getSystemPreference(): Theme {
    return this.colorSchemeQuery()?.matches ? 'dark' : 'light';
  }
}
