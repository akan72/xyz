// The light/dark theme. ThemeScript.astro puts this inline in <head>.
(() => {
    const STORAGE_KEY = 'theme';
    const BAR_COLORS: Record<string, string> = { light: '#f4f4f4', dark: '#161616' }; // browser UI tint, matches the homepage background

    const root = document.documentElement;
    const systemDark = matchMedia('(prefers-color-scheme: dark)');

    function saved() {
        try {
            const theme = localStorage.getItem(STORAGE_KEY);
            return theme === 'light' || theme === 'dark' ? theme : null;
        } catch (e) {
            return null;
        }
    }

    function apply() {
        const theme = saved() ?? (systemDark.matches ? 'dark' : 'light');
        root.dataset.theme = theme;
        const favicon = document.querySelector('link[rel="icon"][data-light-href][data-dark-href]');
        if (favicon) favicon.setAttribute('href', favicon.getAttribute(`data-${theme}-href`)!);
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR_COLORS[theme]);
        const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
        for (const el of document.querySelectorAll<HTMLElement>('[data-theme-toggle]')) {
            el.setAttribute('aria-label', label);
            el.title = label;
        }
    }

    function toggle() {
        const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        try {
            localStorage.setItem(STORAGE_KEY, next);
        } catch (e) {}
        apply();
    }

    apply();
    systemDark.addEventListener('change', apply);
    // Another tab switched the theme
    addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY || e.key === null) apply();
    });
    document.addEventListener('DOMContentLoaded', () => {
        for (const el of document.querySelectorAll('[data-theme-toggle]')) {
            el.addEventListener('click', toggle);
        }
        apply(); // the theme-color tag and toggles are parsed after this script first runs
    });
})();
