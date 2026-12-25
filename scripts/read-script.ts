import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

/** A browser script from site/scripts/ as JavaScript, for a test to run against a stand-in page. */
export const readScript = (name: string) =>
    stripTypeScriptTypes(readFileSync(new URL(`../site/scripts/${name}.ts`, import.meta.url), "utf8"));
