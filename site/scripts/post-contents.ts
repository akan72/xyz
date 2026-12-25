interface Section { heading: HTMLElement; links: HTMLAnchorElement[] }

(() => {
    const menus = [...document.querySelectorAll("[data-post-contents]")];
    const sections: Section[] = [...menus[0]?.querySelectorAll("a") ?? []].flatMap((link) => {
        const heading = document.getElementById(decodeURIComponent(link.hash.slice(1)));
        const links = menus.flatMap((menu) => [...menu.querySelectorAll("a")].filter((item) => item.hash === link.hash));
        return heading ? [{ heading, links }] : [];
    });
    if (!sections.length) return;

    let current: Section | undefined, jumped: Section | undefined;
    let readTarget = true;
    let jumpY: number;
    let frame = 0;
    function highlight() {
        frame = 0;
        if (readTarget) {
            const target = document.querySelector(":target");
            jumped = sections.find(({ heading }) => heading === target);
            jumpY = scrollY;
            readTarget = false;
        } else if (scrollY !== jumpY) {
            jumped = undefined;
        }
        const maxScroll = document.documentElement.scrollHeight - innerHeight;
        const atBottom = maxScroll > 0 && scrollY >= maxScroll - 1;
        const readingLine = Math.min(160, innerHeight / 4);
        const active = jumped ?? (atBottom ? sections.at(-1) : sections.findLast(({ heading }) => heading.getBoundingClientRect().top <= readingLine));
        if (active === current) return;
        current?.links.forEach((link) => link.removeAttribute("aria-current"));
        active?.links.forEach((link) => link.setAttribute("aria-current", "location"));
        current = active;
    }
    function schedule() {
        if (!frame) frame = requestAnimationFrame(highlight);
    }
    function followTarget() {
        readTarget = true;
        schedule();
    }
    for (const event of ["scroll", "resize", "pageshow"]) {
        window.addEventListener(event, schedule, { passive: true });
    }
    window.addEventListener("hashchange", followTarget);
    window.addEventListener("pageshow", followTarget, { once: true });
    for (const menu of menus) {
        if (menu instanceof HTMLDetailsElement) menu.setAttribute("data-sticky", "");
        (menu as HTMLElement).addEventListener("click", (event) => {
            if (!(event.target instanceof HTMLAnchorElement) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (menu instanceof HTMLDetailsElement) menu.open = false;
            followTarget();
        });
    }
    schedule();
})();
