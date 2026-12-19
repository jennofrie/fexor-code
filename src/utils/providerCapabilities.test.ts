import { afterEach, describe, expect, test } from "bun:test";
import { getProviderCapabilities } from "./providerCapabilities.js";
import {
  isToolSearchEnabledOptimistic,
  modelSupportsToolReference,
} from "./toolSearch.js";

const originalProvider = process.env.FEXOR_PROVIDER;
const originalBaseUrl = process.env.ANTHROPIC_BASE_URL;
const originalToolSearch = process.env.ENABLE_TOOL_SEARCH;

afterEach(() => {
  if (originalProvider === undefined) delete process.env.FEXOR_PROVIDER;
  else process.env.FEXOR_PROVIDER = originalProvider;
  if (originalBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
  else process.env.ANTHROPIC_BASE_URL = originalBaseUrl;
  if (originalToolSearch === undefined) delete process.env.ENABLE_TOOL_SEARCH;
  else process.env.ENABLE_TOOL_SEARCH = originalToolSearch;
});

describe("DeepSeek provider capabilities", () => {
  test("enables native deferred tools through the official endpoint and launcher proxy", () => {
    for (const baseUrl of [
      "https://api.deepseek.com/anthropic",
      "http://127.0.0.1:8789",
    ]) {
      process.env.ANTHROPIC_BASE_URL = baseUrl;
      process.env.FEXOR_PROVIDER = "deepseek";
      delete process.env.ENABLE_TOOL_SEARCH;
      const capabilities = getProviderCapabilities("deepseek-flash[1m]");
      expect(capabilities.toolReferences).toBe(true);
      expect(capabilities.deferredToolLoading).toBe(true);
      expect(capabilities.requiresDeferredDeclarations).toBe(true);
      expect(capabilities.anthropicCacheControl).toBe(false);
      expect(isToolSearchEnabledOptimistic()).toBe(true);
      expect(modelSupportsToolReference("deepseek-flash[1m]")).toBe(true);
    }
  });

  test("does not send deferred tool shapes to DeepSeek Pro", () => {
    process.env.FEXOR_PROVIDER = "deepseek";
    const capabilities = getProviderCapabilities("deepseek-v4-pro");
    expect(capabilities.toolReferences).toBe(false);
    expect(capabilities.deferredToolLoading).toBe(false);
    expect(capabilities.requiresDeferredDeclarations).toBe(false);
    expect(modelSupportsToolReference("deepseek-v4-pro")).toBe(false);
  });

  test("leaves unknown third-party providers on existing conservative behavior", () => {
    process.env.FEXOR_PROVIDER = "other";
    process.env.ANTHROPIC_BASE_URL = "https://example.invalid";
    delete process.env.ENABLE_TOOL_SEARCH;
    expect(
      getProviderCapabilities("some-model").toolReferences
    ).toBeUndefined();
    expect(isToolSearchEnabledOptimistic()).toBe(false);
  });
});
