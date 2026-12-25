import { stripTypes } from "../../lib/strip-types.ts";
import source from "../../scripts/subway-vis.ts?raw";

// /assets/subway-vis.js: page-navigation.ts and SubwayHead.astro load it by URL
export const GET = () => new Response(stripTypes(source), { headers: { "Content-Type": "text/javascript" } });
