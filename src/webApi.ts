/** API base URL for the web build, aligned with the page's mount path.
 *
 * The same bundle is served at `/` and under a reverse-proxy subpath such as
 * `/waveform-viewer/`; deriving `/api` from the current page address keeps
 * requests under that prefix instead of escaping to the origin root.
 * A final segment without an extension (`/waveform-viewer`) is treated as
 * the app directory (some proxies do not redirect to the trailing slash),
 * while a document path (`/waveform-viewer/index.html`) drops its file name. */
export function webApiBase(pageUrl: string | null | undefined): string {
  if (!pageUrl) return "/api";
  try {
    // A base origin lets relative addresses (`/?file=a.h5`) parse too.
    const path = new URL(pageUrl, "http://nsh.invalid").pathname || "/";
    const lastSlash = path.lastIndexOf("/");
    const last = path.slice(lastSlash + 1);
    const dir = path.endsWith("/")
      ? path.slice(0, -1)
      : last.includes(".")
        ? path.slice(0, lastSlash)
        : path;
    const prefix = dir.replace(/\/+$/, "");
    return `${prefix}/api`;
  } catch {
    return "/api";
  }
}
