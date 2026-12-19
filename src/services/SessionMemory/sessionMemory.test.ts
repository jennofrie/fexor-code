import { afterEach, describe, expect, test } from "bun:test";
import { isSessionMemoryGateEnabled } from "./sessionMemory.js";

const original = process.env.CLAUDE_CODE_DISABLE_SESSION_MEMORY;

afterEach(() => {
  if (original === undefined)
    delete process.env.CLAUDE_CODE_DISABLE_SESSION_MEMORY;
  else process.env.CLAUDE_CODE_DISABLE_SESSION_MEMORY = original;
});

describe("session memory local activation", () => {
  test("does not depend on a remote experiment", () => {
    delete process.env.CLAUDE_CODE_DISABLE_SESSION_MEMORY;
    expect(isSessionMemoryGateEnabled()).toBe(true);
  });

  test("has an explicit local opt-out", () => {
    process.env.CLAUDE_CODE_DISABLE_SESSION_MEMORY = "1";
    expect(isSessionMemoryGateEnabled()).toBe(false);
  });
});
