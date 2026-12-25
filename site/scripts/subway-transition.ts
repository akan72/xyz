// SubwayHead.astro puts this inline in <head>, before subway-vis.ts loads.
// Register before the first paint; defer WebGL work until the page fade is over.
window.__pageTransitionFinished = new Promise<void>(function (resolve) {
    if (!('onpagereveal' in window)) { resolve(); return; }
    window.addEventListener('pagereveal', function (event: PageRevealEvent) {
        if (event.viewTransition) event.viewTransition.finished.then(resolve, resolve);
        else resolve();
    }, { once: true });
});
