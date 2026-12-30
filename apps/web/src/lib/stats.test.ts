import assert from "node:assert/strict";
import test from "node:test";
import { createPointerFormats, translatePointer } from "./i18n";
import { usageAmount } from "./stats";

const say = (locale: "en" | "ru") => (unit: Parameters<typeof usageAmount>[0], quantity: number | null) =>
  usageAmount(unit, quantity, createPointerFormats(locale), (text, values) => translatePointer(locale, text, values));

test("an amount is said in its own unit, with real plurals", () => {
  const en = say("en"), ru = say("ru");
  assert.deepEqual([en("pictures", 1), en("pictures", 12), en("characters", 1500), en("searches", 1)], ["1 picture", "12 pictures", "1,500 characters", "1 search"]);
  assert.deepEqual([en("seconds", 1), en("seconds", 8.25), en("seconds", 59.9), en("seconds", 59.97), en("seconds", 90)], ["1 second", "8.3 seconds", "59.9 seconds", "1 minute", "1.5 minutes"]);
  assert.deepEqual([ru("pictures", 3), ru("seconds", 300)], ["3 изображения", "5 минут"]);
  assert.equal(en("pictures", null), "Unknown");
});
