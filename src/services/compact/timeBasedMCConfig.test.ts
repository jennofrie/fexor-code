import { expect, test } from "bun:test";
import { getTimeBasedMCConfig } from "./timeBasedMCConfig.js";

// The clear only lasts one turn (it is never written back to the transcript),
// so the next turn restores the old results and rebuilds the prompt again.
test("time-based microcompact stays off by default", () => {
  expect(getTimeBasedMCConfig().enabled).toBe(false);
});
