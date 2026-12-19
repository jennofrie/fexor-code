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

function isDeepSeekProvider(): boolean {
  try {
    const base = process.env.ANTHROPIC_BASE_URL;
    const host = base ? new URL(base).hostname : "";
    return (
      host === "api.deepseek.com" ||
      (process.env.FEXOR_PROVIDER === "deepseek" &&
        ["", "127.0.0.1", "localhost", "[::1]"].includes(host))
    );
  } catch {
    return false;
  }
}

export function getProviderCapabilities(model = ""): ProviderCapabilities {
  if (!isDeepSeekProvider()) return DEFAULT_CAPABILITIES;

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
