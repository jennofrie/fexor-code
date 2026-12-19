import { afterEach, describe, expect, test } from "bun:test";
import { acquireAgentSlot } from "./agentConcurrency.js";

const originalLimit = process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS;

afterEach(() => {
  if (originalLimit === undefined) {
    delete process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS;
  } else {
    process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS = originalLimit;
  }
});

describe("top-level agent slots", () => {
  test("release is idempotent and waiters remain FIFO", async () => {
    process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS = "1";
    const releaseFirst = await acquireAgentSlot();
    let secondRelease: (() => void) | undefined;
    let thirdRelease: (() => void) | undefined;
    const second = acquireAgentSlot().then((release) => {
      secondRelease = release;
    });
    const third = acquireAgentSlot().then((release) => {
      thirdRelease = release;
    });

    releaseFirst();
    releaseFirst();
    await second;
    await Bun.sleep(0);
    expect(secondRelease).toBeDefined();
    expect(thirdRelease).toBeUndefined();

    secondRelease!();
    await third;
    expect(thirdRelease).toBeDefined();
    thirdRelease!();
  });

  test("abort removes a queued waiter without consuming a slot", async () => {
    process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS = "1";
    const releaseFirst = await acquireAgentSlot();
    const controller = new AbortController();
    const aborted = acquireAgentSlot(controller.signal);
    const next = acquireAgentSlot();
    controller.abort("stop queued agent");
    await expect(aborted).rejects.toBe("stop queued agent");

    releaseFirst();
    const releaseNext = await next;
    releaseNext();
  });

  test("out-of-order completion does not starve later agents", async () => {
    process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS = "2";
    const releaseFirst = await acquireAgentSlot();
    const releaseSecond = await acquireAgentSlot();
    const order: number[] = [];
    const third = acquireAgentSlot().then((release) => {
      order.push(3);
      return release;
    });
    const fourth = acquireAgentSlot().then((release) => {
      order.push(4);
      return release;
    });

    releaseSecond();
    const releaseThird = await third;
    releaseFirst();
    const releaseFourth = await fourth;
    expect(order).toEqual([3, 4]);
    releaseFourth();
    releaseThird();
  });
});
