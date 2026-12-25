import { WorkerEntrypoint } from "cloudflare:workers";

// The Worker itself is in src/, in Rust. worker-build writes it to build/.
export * from "./build/worker/shim.mjs";
export { default } from "./build/worker/shim.mjs";

interface Env { VESTA_REFRESH: DurableObjectNamespace }

// Administrative RPC uses the same coordinator and cooldown, with no public
// URL. It's here because Rust Workers can't export a named entrypoint.
export class VestaOperations extends WorkerEntrypoint<Env> {
    async refresh(): Promise<string> {
        const coordinator = this.env.VESTA_REFRESH.getByName("six-instruments-alpaca");
        const response = await coordinator.fetch(`https://vesta-refresh/manual/${Math.floor(Date.now() / 1000)}`);
        return response.text();
    }
}
