import { expect, test } from "bun:test";
import { chosenVoice, voiceList } from "./voices";

test("voices are read in every form speech servers list them", () => {
  const ids = (value: unknown) => voiceList(value).map(voice => voice.id);
  expect(ids({ voices: ["af_sky", "af_bella", "af_sky"] })).toEqual(["af_sky", "af_bella"]);
  expect(voiceList({ voices: [{ id: "v1", name: "Amy" }] })).toEqual([{ id: "v1", name: "Amy" }]);
  expect(ids({ data: [{ voice_id: "x", name: "X" }] })).toEqual(["x"]);
  expect(ids({ data: [{ model: "piper", voices: [{ name: "amy", language: "en" }] }] })).toEqual(["amy"]);
  expect(ids(["one", 2, null, { name: "two" }])).toEqual(["one", "two"]);
  for (const nothing of [undefined, null, "x", {}, { data: {} }]) expect(ids(nothing)).toEqual([]);
});

test("a voice the model has is used; any other falls back to the group's, then to the model's first", () => {
  const voices = [{ id: "Amy", name: "Amy" }, { id: "joe", name: "Joe" }];
  expect(chosenVoice("amy", "joe", voices)).toBe("Amy");
  expect(chosenVoice("alloy", "joe", voices)).toBe("joe");
  expect(chosenVoice("alloy", null, voices)).toBe("Amy");
  for (const none of ["default", undefined, " "]) expect(chosenVoice(none, "joe", voices)).toBe("joe");
  // Nobody knows the voices: the caller's word stands.
  expect(chosenVoice("alloy", "joe", [])).toBe("alloy");
  expect(chosenVoice("default", null, [])).toBeUndefined();
});
