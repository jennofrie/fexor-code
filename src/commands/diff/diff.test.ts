import { planDiffAttachment } from "../../components/diff/diffHost.js";
import { describe, expect, test } from "bun:test";
import { call } from "./diff.js";

describe("/diff fullscreen routing", () => {
  test("uses the supplied dialog on narrow or keyboard-only terminals", async () => {
    let rendered = false;
    await call(
      () => {},
      {
        messages: [],
        supportsDiffPanel: false,
        renderDiffDialog: () => {
          rendered = true;
          return null;
        },
      } as never,
      ""
    );
    expect(rendered).toBe(true);
  });
  test("toggles the persistent panel without opening a modal", async () => {
    let open = false;
    let display: string | undefined;
    const context = {
      messages: [],
      supportsDiffPanel: true,
      setAppState(
        update: (prev: { diffPanelOpen: boolean }) => { diffPanelOpen: boolean }
      ) {
        open = update({ diffPanelOpen: open }).diffPanelOpen;
      },
    } as never;

    expect(
      await call(
        (_result, options) => {
          display = options?.display;
        },
        context,
        ""
      )
    ).toBeNull();
    expect(open).toBe(true);
    expect(display).toBe("skip");
    await call(() => {}, context, "");
    expect(open).toBe(false);
  });
});

describe("Ask preserves the existing editor", () => {
  test("appends to prompt drafts at the original cursor", () => {
    expect(
      planDiffAttachment("prompt", "[Image #2] notes", 3, true, "patch")
    ).toEqual({
      text: "[Image #2] notes\n\npatch",
      cursor: 3,
      stash: false,
    });
  });
  test("separates shell input and refuses to replace a full stash", () => {
    expect(planDiffAttachment("bash", "echo test", 3, false, "patch")).toEqual({
      text: "patch",
      cursor: 5,
      stash: true,
    });
    expect(
      planDiffAttachment("bash", "echo test", 3, true, "patch")
    ).toBeNull();
  });
});
