// The repository's VERSION, inlined into the bundle when the CLI is built (bun build), so a shipped
// cli/pointer.js knows its line without the file next to it.
import VERSION_FILE from "../../../VERSION" with { type: "text" };

// YouEye's numbering (0.Y.Z): Y grows with each normal release, Z is a patch. A version is
// shown as "0.7" when Z is 0 and "0.7.1" for a patch; a prerelease build adds its stage and
// number ("0.7 Dev 5", "0.7.1 Beta 1"). Anything that is not a release version is shown as it is.
const RELEASE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([1-9][0-9]*))?$/;
const STAGES: Record<string, string> = { dev: "Dev", alpha: "Alpha", beta: "Beta" };

export function displayRelease(version: string): string {
  const match = RELEASE.exec(version);
  if (!match) return version;
  const [, major, minor, patch, label, counter] = match;
  if (label && !STAGES[label]) return version;
  const shown = patch === "0" ? `${major}.${minor}` : `${major}.${minor}.${patch}`;
  return label ? `${shown} ${STAGES[label]} ${counter}` : shown;
}

/** Pointer's release line (the repository's VERSION, X.Y.Z, baked in at build time), or "development". */
export function releaseLine(text: string = VERSION_FILE): string {
  const line = text.trim();
  return RELEASE.test(line) ? line : "development";
}
