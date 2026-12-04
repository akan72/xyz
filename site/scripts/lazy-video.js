// Play muted decorative videos (e.g. VestaPreview) only when near the viewport
// so offscreen videos don't compete with embeds above them on initial load.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const supportsIntersectionObserver = 'IntersectionObserver' in window;
const posterObserver = supportsIntersectionObserver
    ? new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const video = entry.target;
            const poster = video.dataset.poster;
            if (!poster) continue;
            video.poster = poster;
            delete video.dataset.poster;
            posterObserver.unobserve(video);
        }
    }, { rootMargin: '800px 0px' })
    : null;
const observer = supportsIntersectionObserver
    ? new IntersectionObserver(entries => {
        for (const entry of entries) {
            const video = entry.target;
            if (entry.isIntersecting && !reducedMotion.matches) video.play().catch(() => {});
            else video.pause();
        }
    }, { rootMargin: '200px 0px' })
    : null;

function observeVideos() {
    for (const video of document.querySelectorAll('video[data-autoplay-visible]:not([data-video-observed])')) {
        video.dataset.videoObserved = '';
        if (video.dataset.poster) {
            if (posterObserver) posterObserver.observe(video);
            else {
                video.poster = video.dataset.poster;
                delete video.dataset.poster;
            }
        }
        if (reducedMotion.matches) {
            video.controls = true;
            continue;
        }
        if (observer) observer.observe(video);
        else video.play().catch(() => {});
    }
}

observeVideos();
document.addEventListener('xyz:navigated', observeVideos);
