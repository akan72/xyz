export const terminalAssets = "/terminal-assets/";
export const parentStartup = "?startup=parent";

export async function fetchAsset(url: string, options?: RequestInit) {
    const response = await fetch(url, options);
    if (!response.ok) throw new Error("Terminal download failed: " + response.status);
    return response;
}

export async function fetchBuffer(url: string, options?: RequestInit) {
    return (await fetchAsset(url, options)).arrayBuffer();
}

export async function loadState(signal?: AbortSignal): Promise<ArrayBuffer> {
    const files = terminalAssets + "state/";
    const options: RequestInit = { credentials: "omit", signal };
    const part = (index: number) => fetchBuffer(files + `part-${String(index).padStart(3, "0")}`, options);
    const initial = part(0);
    const remaining = fetchAsset(files + "count.json", options).then(async (response) => {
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

export function createPackLoader(url: string) {
    const startup = new Map<string, Promise<Uint8Array>>();
    const recent = new Map<string, Promise<Uint8Array>>();
    return (pack: string) => {
        const cache = pack === "startup-0.bin" ? startup : recent;
        let data = cache.get(pack);
        cache.delete(pack);
        if (!data) {
            data = fetchBuffer(url + pack).then((buffer) => new Uint8Array(buffer));
            data.catch(() => { if (cache.get(pack) === data) cache.delete(pack); });
        }
        cache.set(pack, data);
        if (recent.size > 3) recent.delete(recent.keys().next().value!);
        return data;
    };
}
