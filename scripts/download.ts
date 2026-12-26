/** Downloads a pinned file for the benchmarks and corpus tests. GitHub's file server fails now and then, so it is asked again. */

const WAIT_MS = [1000, 4000, 10_000];

export async function download(url: string, wait: readonly number[] = WAIT_MS): Promise<{ readonly data: Uint8Array } | { readonly error: string }> {
  for (let attempt = 0; ; attempt++) {
    let error: string;
    let final = false;
    try {
      const res = await fetch(url);
      if (res.ok) return { data: new Uint8Array(await res.arrayBuffer()) };
      error = `HTTP ${res.status}`;
      final = res.status < 500 && res.status !== 408 && res.status !== 429;
    } catch (err) {
      const cause = (err as Error).cause;
      error = cause instanceof Error ? cause.message : (err as Error).message;
    }
    const pause = wait[attempt];
    if (final || pause === undefined) return { error: `${error} for ${url}` };
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}
