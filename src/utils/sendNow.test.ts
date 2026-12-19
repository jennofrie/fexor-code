import { describe, expect, test } from "bun:test";
import { getSendNowAction } from "./sendNow.js";
import { DEFAULT_BINDINGS } from "../keybindings/defaultBindings.js";
import { KeybindingBlockSchema } from "../keybindings/schema.js";

describe("Send Now turn disposition", () => {
  test("continues tool execution in the background", () => {
    expect(getSendNowAction("tool-use")).toBe("background");
    expect(getSendNowAction("tool-input")).toBe("background");
  });

  test("interrupts generation", () => {
    expect(getSendNowAction("requesting")).toBe("interrupt");
    expect(getSendNowAction("thinking")).toBe("interrupt");
    expect(getSendNowAction("responding")).toBe("interrupt");
  });

  test("interrupts when a queued shell command must run first", () => {
    expect(getSendNowAction("tool-use", true)).toBe("interrupt");
  });

  test("registers both upstream shortcuts with valid schema", () => {
    const chat = DEFAULT_BINDINGS.find((block) => block.context === "Chat");
    expect(chat?.bindings["ctrl+enter"]).toBe("chat:sendNow");
    expect(chat?.bindings["ctrl+x ctrl+s"]).toBe("chat:sendNow");
    KeybindingBlockSchema().parse(chat);
  });
});
