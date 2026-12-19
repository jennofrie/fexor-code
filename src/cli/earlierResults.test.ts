import { expect, test } from "bun:test";
import { EarlierResults } from "./earlierResults.js";

test("prior answers stay in order without duplicating the final result or errors", () => {
  const prior = new EarlierResults();
  for (const result of ["a", "b"])
    prior.observe({ subtype: "success", is_error: false, result });
  prior.observe({ subtype: "error", is_error: true, result: "ignore" });
  prior.observe({ subtype: "success", is_error: false, result: "last" });
  expect(prior.answers).toEqual(["a", "b"]);
});
