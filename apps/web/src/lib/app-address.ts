import { getHostRuntime } from "./host-runtime";

/**
 * Where an app or tool sends its requests. Inside YouEye that is the box's own address, which passes /v1 on to
 * YouEye AI. On its own, YouEye AI answers apps on a port it does not know the outside address of: only the path is sure.
 */
export const appAddress = () => getHostRuntime() ? new URL("/v1", window.location.origin).href : "/v1";

/** The app's page in YouEye's settings; null outside YouEye, where there is no such page. */
export const appSettingsPage = (appId: string) => getHostRuntime() ? `/settings/apps/${encodeURIComponent(appId)}` : null;

/** Set on an app that YouEye connected: YouEye keeps its name, group and key. */
export type ManagedApplication = { externalInstallationId: string; appId: string; displayName: string; state: string };
