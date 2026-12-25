// The little of Cloudflare's runtime that entry.ts uses.

declare module "cloudflare:workers" {
    export abstract class WorkerEntrypoint<Env> {
        protected env: Env;
    }
}

// Written by worker-build
declare module "*/build/worker/shim.mjs";

interface DurableObjectNamespace {
    getByName(name: string): { fetch(url: string): Promise<Response> };
}
