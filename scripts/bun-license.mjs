import { readFileSync } from "node:fs";

/** The Bun release the packages are built with and carry as `bun` (`.youeye/build/pointer` names the same). */
export const BUN_VERSION = "1.5.0";
export const BUN_LICENSE = "third-party/bun-LICENSE.md";

/** Bun's license text is packed beside its binary: refuse a file of another release. */
export function checkBunLicense(root, version = BUN_VERSION) {
  let first = "";
  try {
    first = readFileSync(`${root}/${BUN_LICENSE}`, "utf8").split("\n", 1)[0].trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (first !== `Bun ${version}`) {
    throw new Error(`${BUN_LICENSE} must be the license of the packed Bun ${version} (its first line: "Bun ${version}"), and says "${first}"`);
  }
}
