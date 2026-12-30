import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUN_LICENSE, BUN_VERSION, checkBunLicense } from "./bun-license.mjs";

const root = resolve(import.meta.dir, "..");
const read = file => readFileSync(resolve(root, file), "utf8");

test("the packed Bun, its license file and its notice name one version", () => {
  checkBunLicense(root);
  expect(read(".youeye/build/pointer")).toContain(`\nbun_version=${BUN_VERSION}\n`);
  expect(read("NOTICE.md")).toContain(`${BUN_VERSION} runtime as \`bun\``);
  expect(read(BUN_LICENSE)).toContain("JavaScriptCore (and WebKit) which is LGPL-2 licensed");
});

test("a build with another Bun stops and names the license file", () => {
  expect(() => checkBunLicense(root, "9.9.9")).toThrow(/third-party\/bun-LICENSE\.md must be the license of the packed Bun 9\.9\.9/);
  expect(() => checkBunLicense(resolve(root, "docs"))).toThrow(/third-party\/bun-LICENSE\.md/);
});
