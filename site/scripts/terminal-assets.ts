export const terminalAssets = "/terminal-assets/";
export const parentStartup = "?startup=parent";
export const terminalEmbedSrc = "/terminal-embed" + parentStartup + "#use-scheduling-api";
export const shellEmbedSrc = "/terminal-embed" + parentStartup + "#shell-use-scheduling-api";
const parentStateTimeoutMs = 5000;

// Browsers report a failed fetch without its URL ("TypeError: Load failed"), so add the path.
export function assetError(url: string, error: unknown) {
    const cause = error instanceof Error ? error : new Error(String(error));
    const named = new Error(`${cause.message} for ${url.split("?")[0]}`, { cause });
    named.name = cause.name;
    return named;
}

export async function fetchAsset(url: string, options?: RequestInit) {
    const response = await fetch(url, options).catch((error) => { throw assetError(url, error); });
    if (!response.ok) throw new Error(`Terminal download failed: ${response.status} for ${url.split("?")[0]}`);
    return response;
}

const downloadAttempts = 3;

// Phone connections can drop a transfer partway; retry network failures, not HTTP errors.
export async function fetchBuffer(url: string, options?: RequestInit) {
    for (let attempt = 1; ; attempt++) {
        let response: Response;
        try {
            response = await fetch(url, options);
        } catch (error) {
            if (attempt === downloadAttempts || options?.signal?.aborted) throw assetError(url, error);
            await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
            continue;
        }
        if (!response.ok) throw new Error(`Terminal download failed: ${response.status} for ${url.split("?")[0]}`);
        try {
            return await response.arrayBuffer();
        } catch (error) {
            if (attempt === downloadAttempts || options?.signal?.aborted) throw assetError(url, error);
            await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
    }
}

export function versionedAsset(url: string, version: string) {
    return version ? url + "?v=" + version : url;
}

export async function loadState(version: string, signal?: AbortSignal, partCount?: number, shell = false, firstPart?: Promise<ArrayBuffer | null>): Promise<ArrayBuffer> {
    const files = terminalAssets + (shell ? "shell/" : "state/");
    // Leave room for the frame, its scripts and WebAssembly to load while
    // the browser queues the much larger snapshot transfers.
    const options: RequestInit = { credentials: "omit", signal, priority: "low" };
    const part = (index: number) =>
        fetchBuffer(versionedAsset(files + `part-${String(index).padStart(3, "0")}`, version), options);
    // A failed head request gets the same retry handling as every other part.
    const initial = firstPart ? firstPart.then(buffer => buffer ?? part(0)) : part(0);
    const restOf = async (count: number) => {
        if (!Number.isSafeInteger(count) || count < 1 || count > 256) throw new Error("Invalid terminal part count");
        // A low priority alone still fills all six HTTP/1 connections. Reserve
        // space for the sandbox and its modules even on a cold cache.
        const rest = new Array<ArrayBuffer>(count - 1);
        let next = 1;
        const download = async () => {
            while (next < count) {
                const index = next++;
                rest[index - 1] = await part(index);
            }
        };
        try {
            await Promise.all([download(), download(), initial.then(download)]);
        } finally {
            // Don't start more requests after a sibling has failed.
            next = count;
        }
        return rest;
    };
    const remaining = partCount && Number.isSafeInteger(partCount) && partCount > 0 && partCount <= 256
        ? restOf(partCount)
        : fetchAsset(versionedAsset(files + "count.json", version), options).then(async (response) => restOf(await response.json()));
    const [first, rest] = await Promise.all([initial, remaining]);
    if (!rest.length) return first;
    const state = new Uint8Array(rest.reduce((size, buffer) => size + buffer.byteLength, first.byteLength));
    state.set(new Uint8Array(first));
    let offset = first.byteLength;
    for (const buffer of rest) {
        state.set(new Uint8Array(buffer), offset);
        offset += buffer.byteLength;
    }
    return state.buffer;
}

export async function loadStartupState(frame: Window, version: string, partCount?: number, shell = false): Promise<ArrayBuffer> {
    if (frame.parent === frame || frame.location.search !== parentStartup) return loadState(version, undefined, partCount, shell);
    const buffer = await new Promise<ArrayBuffer | null>((resolve) => {
        const finish = (buffer: ArrayBuffer | null) => {
            clearTimeout(timeout);
            frame.removeEventListener("message", receive);
            resolve(buffer);
        };
        const receive = (event: MessageEvent) => {
            if (event.source !== frame.parent || event.origin !== frame.location.origin) return;
            // A slow connection can take longer than the timeout; a second download would compete with it.
            if (event.data?.type === "terminal:state-loading" && event.data.version === version) clearTimeout(timeout);
            if (event.data?.type !== "terminal:state") return;
            finish(event.data.version === version && event.data.buffer instanceof ArrayBuffer ? event.data.buffer : null);
        };
        const timeout = setTimeout(() => finish(null), parentStateTimeoutMs);
        frame.addEventListener("message", receive);
        frame.parent.postMessage({ type: "terminal:state-request" }, "*");
    });
    return buffer ?? loadState(version, undefined, partCount, shell);
}

export type PackIndex = Record<string, [pack: string, offset: number, length: number]>;

export function createPackLoader(url: string, version: string) {
    const startup = new Map<string, Promise<Uint8Array>>();
    const recent = new Map<string, Promise<Uint8Array>>();
    return (pack: string) => {
        const cache = pack === "startup-0.bin" ? startup : recent;
        let data = cache.get(pack);
        cache.delete(pack);
        if (!data) {
            data = fetchBuffer(versionedAsset(url + pack, version)).then((buffer) => new Uint8Array(buffer));
            data.catch(() => { if (cache.get(pack) === data) cache.delete(pack); });
        }
        cache.set(pack, data);
        if (recent.size > 3) recent.delete(recent.keys().next().value!);
        return data;
    };
}
