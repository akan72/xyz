export const terminalAssets = "/terminal-assets/";
export const parentStartup = "?startup=parent";
export const terminalEmbedSrc = "/terminal-embed" + parentStartup + "#use-scheduling-api";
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

export async function fetchBuffer(url: string, options?: RequestInit) {
    const response = await fetchAsset(url, options);
    return response.arrayBuffer().catch((error) => { throw assetError(url, error); });
}

export function versionedAsset(url: string, version: string) {
    return version ? url + "?v=" + version : url;
}

export async function loadState(version: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    const files = terminalAssets + "state/";
    const options: RequestInit = { credentials: "omit", signal };
    const part = (index: number) =>
        fetchBuffer(versionedAsset(files + `part-${String(index).padStart(3, "0")}`, version), options);
    const initial = part(0);
    const remaining = fetchAsset(versionedAsset(files + "count.json", version), options).then(async (response) => {
        const count: number = await response.json();
        return Promise.all(Array.from({ length: count - 1 }, (_, index) => part(index + 1)));
    });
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

export async function loadStartupState(frame: Window, version: string): Promise<ArrayBuffer> {
    if (frame.parent === frame || frame.location.search !== parentStartup) return loadState(version);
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
    return buffer ?? loadState(version);
}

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
