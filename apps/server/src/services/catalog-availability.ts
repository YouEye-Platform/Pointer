export type CatalogRouteIdentity = {
  providerId: string;
  providerModelKey: string;
};

export type AvailableCatalogRoute<T extends CatalogRouteIdentity> = T & {
  available: boolean;
};

export function projectCatalogAvailability<T extends CatalogRouteIdentity>(
  routes: readonly T[],
  availableProviderModelKeys: ReadonlySet<string>,
): {
  routes: AvailableCatalogRoute<T>[];
  providerCount: number;
  availableProviderCount: number;
  available: boolean;
} {
  const projected = routes.map((route) => ({
    ...route,
    available: availableProviderModelKeys.has(route.providerModelKey),
  }));
  const providerCount = new Set(projected.map((route) => route.providerId)).size;
  const availableProviderCount = new Set(
    projected.filter((route) => route.available).map((route) => route.providerId),
  ).size;
  return {
    routes: projected,
    providerCount,
    availableProviderCount,
    available: availableProviderCount > 0,
  };
}

type ServableItem = {
  kind: string;
  alsoKinds?: readonly string[];
  available: boolean;
  availableProviderCount: number;
  providers: readonly { providerId: string; available: boolean; accounts: readonly { id: string }[] }[];
};

/**
 * An item as far as it can be used for `job` (any of its jobs without one): a connection that offers the model but
 * cannot be used for the job here does not make it available.
 */
export function servableItem<T extends ServableItem>(item: T, serves: (accountId: string, job: string) => boolean, job?: string): T {
  const jobs = job ? [job] : [item.kind, ...(item.alsoKinds ?? [])];
  let changed = false;
  const providers = item.providers.map(route => {
    const accounts = route.accounts.filter(account => jobs.some(kind => serves(account.id, kind)));
    if (accounts.length === route.accounts.length) return route;
    changed = true;
    return { ...route, accounts, available: route.available && accounts.length > 0 };
  });
  if (!changed) return item;
  const availableProviderCount = new Set(providers.filter(route => route.available).map(route => route.providerId)).size;
  return { ...item, providers, availableProviderCount, available: availableProviderCount > 0 };
}
