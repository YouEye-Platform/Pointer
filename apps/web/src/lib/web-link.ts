/** The address when it is a plain https page, else nothing. */
export function webLink(value?: string): string | undefined {
  try { const url = new URL(value ?? ""); return url.protocol === "https:" ? url.href : undefined; } catch { return undefined; }
}

/** The page where a person gets a provider's key, without the referral and campaign codes some engine presets carry:
 *  a click must not tell the provider who sent it. */
export function keyPageLink(value?: string): string | undefined {
  const link = webLink(value);
  if (!link) return undefined;
  const url = new URL(link);
  for (const name of [...url.searchParams.keys()]) if (/^(?:utm_.*|ref|aff)$/i.test(name)) url.searchParams.delete(name);
  return url.href;
}
