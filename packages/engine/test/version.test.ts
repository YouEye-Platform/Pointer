import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ENGINE_VERSION } from "../src/version";

test("the reported engine version is the installed, exactly pinned release", () => {
  const pinned = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).dependencies["@bitkyc08/opencodex"];
  const installed = JSON.parse(readFileSync(new URL("../node_modules/@bitkyc08/opencodex/package.json", import.meta.url), "utf8")).version;
  expect(pinned).toBe(ENGINE_VERSION);
  expect(installed).toBe(ENGINE_VERSION);
});
