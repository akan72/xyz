// What the page scripts share on `window`. They load separately, so each one
// may be missing.
interface Window {
    /** Mounts the figure on /projects; subway-vis.ts sets it when it loads. */
    xyzMountProjects?: () => void;
    /** Stops the mounted figure's drawing, for a page that is fading out. */
    xyzPauseProjects?: (() => void) | null;
    /** Frees the mounted figure. */
    xyzDisposeProjects?: (() => void) | null;
    xyzHydraLoading?: Promise<boolean> | null;
    /** Settles once the current page change has finished fading. */
    __pageTransitionFinished?: Promise<unknown>;
}
