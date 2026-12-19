export type ProviderCapabilities = {
  nativeStreaming: boolean;
  anthropicCacheControl: boolean;
  toolReferences: boolean | undefined;
  deferredToolLoading: boolean | undefined;
  requiresDeferredDeclarations: boolean;
};

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  nativeStreaming: true,
  anthropicCacheControl: true,
  toolReferences: undefined,
  deferredToolLoading: undefined,
  requiresDeferredDeclarations: false,
};

export function prefixCacheProvider(): "deepseek" | "refuseless" | undefined {
  try {
    const base = process.env.ANTHROPIC_BASE_URL;
    const host = base ? new URL(base).hostname : "";
    if (host === "api.deepseek.com") return "deepseek";
    if (host === "api.refuseless.com") return "refuseless";
    if (["", "127.0.0.1", "localhost", "[::1]"].includes(host)) {
      const profile = process.env.FEXOR_PROVIDER;
      if (profile === "deepseek" || profile === "refuseless") return profile;
    }
  } catch {
    return undefined;
  }
}

// The provider may have accepted a request even if we never got its reply.
// A capacity rejection or a confirmed pre-connect failure can still retry.
export function uncertainGeneration(
  status: number | undefined,
  retryHeader: string | null | undefined,
  cause?: string
): boolean {
  if (!prefixCacheProvider()) return false;
  if (retryHeader === "false") return true;
  if (status === 429 || status === 529) return false;
  if (!status)
    return !["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(cause ?? "");
  return status === 408 || (status >= 500 && retryHeader !== "true");
}

// Only reorder the MCP slots. Preserve built-in tool order and schema contents.
export function stableMcpCatalog<T extends { name: string }>(
  tools: readonly T[]
): readonly T[] {
  if (!prefixCacheProvider()) return tools;
  const isMcp = (t: T) => t.name.startsWith("mcp__");
  const sorted = tools
    .filter(isMcp)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let index = 0;
  return tools.map((t) => (isMcp(t) ? sorted[index++]! : t));
}

export function getProviderCapabilities(model = ""): ProviderCapabilities {
  const provider = prefixCacheProvider();
  if (!provider) return DEFAULT_CAPABILITIES;
  if (provider === "refuseless")
    return {
      ...DEFAULT_CAPABILITIES,
      anthropicCacheControl: false,
      toolReferences: false,
      deferredToolLoading: false,
    };

  const isFlash = /^deepseek-(?:v4(?:\.1)?-)?flash(?:-\d+)?(?:\[1m\])?$/i.test(
    model
  );
  // Registration runs before the request model is known. Serialization always
  // requires a concrete supported model.
  return {
    nativeStreaming: true,
    anthropicCacheControl: false,
    toolReferences: isFlash,
    deferredToolLoading: model === "" || isFlash,
    requiresDeferredDeclarations: isFlash,
  };
}

export function launcherAllowsFlashSearch(model?: string): boolean {
  return (
    process.env.FEXOR_FLASH_TOOL_SEARCH === "1" &&
    getProviderCapabilities(model).deferredToolLoading === true
  );
}
