// The mingus figure's 3D map and SQL views (site/components/MingusEmbed.astro).
// On wide screens both panels sit side by side and start together when the
// stage nears the viewport. On narrower screens they share a tabbed box, and
// the SQL frame (which downloads DuckDB) is created only when its tab is
// hovered, focused or selected: hovering starts DuckDB in the gap before the
// click. Until the tab is selected the frame sits in its hidden panel, which
// keeps it out of the focus order, and the framed page skips its own focus
// under ?embed, so a prewarmed frame neither takes focus nor scrolls the page.
// Listens on the document so it also works when page-navigation.ts brings the
// projects page in without a reload.
const SIDE_BY_SIDE = '(min-width: 860px)';
const media = typeof matchMedia === 'function' ? matchMedia(SIDE_BY_SIDE) : null;
const isSideBySide = () => Boolean(media?.matches);
const tabAt = (target: EventTarget | null) => (target as Element).closest?.<HTMLElement>('.mingus-embed [role="tab"]');
const panelOf = (tab: Element) => tab.closest('.mingus-embed')!.querySelector<HTMLElement>('#' + tab.getAttribute('aria-controls'));
const activeStage = () => document.querySelector<HTMLElement>('main:not([data-outgoing-page]) .mingus-embed .stage');

function addFrame(panel: HTMLElement | null) {
    if (!panel?.dataset?.src || panel.querySelector('iframe')) return;
    const frame = document.createElement('iframe');
    frame.src = panel.dataset.src;
    frame.title = panel.dataset.title!;
    frame.referrerPolicy = 'no-referrer';
    panel.append(frame);
}

function loadVisiblePanels(stage: Element) {
    addFrame(stage.querySelector('#mingus-panel-map'));
    if (isSideBySide()) addFrame(stage.querySelector('#mingus-panel-sql'));
}

function syncLayout() {
    const stage = activeStage();
    if (!stage) return;
    const figure = stage.closest('.mingus-embed');
    if (isSideBySide()) {
        for (const id of ['#mingus-panel-map', '#mingus-panel-sql']) {
            const panel = stage.querySelector<HTMLElement>(id);
            if (panel) panel.hidden = false;
        }
        if (stageVisible) loadVisiblePanels(stage);
        return;
    }
    if (!figure) return;
    for (const tab of figure.querySelectorAll('[role="tab"]')) {
        const panel = panelOf(tab);
        if (panel) panel.hidden = tab.getAttribute('aria-selected') !== 'true';
    }
}

function select(tab: HTMLElement) {
    for (const other of tab.parentElement!.querySelectorAll<HTMLElement>('[role="tab"]')) {
        const on = other === tab;
        other.setAttribute('aria-selected', String(on));
        other.tabIndex = on ? 0 : -1;
        panelOf(other)!.hidden = !on;
    }
    addFrame(panelOf(tab));
}

let mapObserver: IntersectionObserver | undefined;
let stageVisible = false;
function observeMap() {
    mapObserver?.disconnect();
    stageVisible = false;
    const stage = activeStage();
    if (!stage) return;
    syncLayout();
    if (typeof IntersectionObserver === 'undefined') {
        stageVisible = true;
        return loadVisiblePanels(stage);
    }
    const threshold = 0.45;
    mapObserver = new IntersectionObserver(([entry], observer) => {
        if (entry.intersectionRatio < threshold || !stage.isConnected || stage.closest('[data-outgoing-page]')) return;
        observer.disconnect();
        stageVisible = true;
        loadVisiblePanels(stage);
    }, { rootMargin: '320px 0px', threshold });
    mapObserver.observe(stage);
}
observeMap();
document.addEventListener('xyz:navigated', observeMap);
media?.addEventListener?.('change', syncLayout);

// Neither event bubbles, so both are caught on the way down
for (const type of ['pointerenter', 'focus']) {
    document.addEventListener(type, event => {
        const tab = tabAt(event.target);
        if (tab) addFrame(panelOf(tab));
    }, true);
}
document.addEventListener('click', event => {
    const tab = tabAt(event.target);
    if (tab) select(tab);
});
document.addEventListener('keydown', event => {
    const tab = tabAt(event.target);
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...tab.parentElement!.querySelectorAll<HTMLElement>('[role="tab"]')];
    const i = tabs.indexOf(tab);
    const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (i + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    event.preventDefault();
    next.focus();
    select(next);
});
