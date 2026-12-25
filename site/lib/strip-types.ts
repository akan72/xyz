import { stripTypeScriptTypes } from "node:module";

/**
 * A script's TypeScript as the JavaScript to serve, for scripts Astro doesn't
 * bundle: ones that must run inline before paint, or keep a fixed URL.
 */
export const stripTypes = (source: string) =>
    stripTypeScriptTypes(source).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
