/** Shareable web links: the page address names the open waveform in its
 * `file` query parameter (`/?file=capture.h5`), so a copied address reopens
 * that waveform directly. */

/** Query parameter carrying the waveform file name. */
export const SHARE_FILE_PARAM = "file";

/** The waveform named by `url`'s `file` parameter, or null when absent or blank. */
export function sharedFileFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    // A base origin lets relative addresses (`/?file=a.h5`) parse too.
    const parsed = new URL(url, "http://nsh.invalid");
    const name = parsed.searchParams.get(SHARE_FILE_PARAM)?.trim() ?? "";
    return name === "" ? null : name;
  } catch {
    return null;
  }
}

/** `current`'s address with the `file` parameter set (`null` removes it).
 * Absolute addresses keep their origin; relative ones stay relative. Returns
 * null when `current` cannot be read (native hosts have no page address). */
export function urlWithSharedFile(
  current: string | null | undefined,
  file: string | null,
): string | null {
  if (!current) return null;
  const absolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(current);
  try {
    const parsed = new URL(current, absolute ? undefined : "http://nsh.invalid");
    if (file === null) parsed.searchParams.delete(SHARE_FILE_PARAM);
    else parsed.searchParams.set(SHARE_FILE_PARAM, file);
    return absolute ? parsed.href : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}
