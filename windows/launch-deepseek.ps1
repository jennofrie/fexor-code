#Requires -Version 5.1
# Fexor Windows launcher. Use fexor-c0de.cmd [refuseless|deepseek].
# Direct invocation retains the legacy DeepSeek default. The new command
# defaults to Refuseless Fast. Both resolve their own local credentials.

$ErrorActionPreference = "Stop"

$profileName = if ($env:FEXOR_PROFILE) { $env:FEXOR_PROFILE } else { "deepseek" }
$forward = @($args)
if ($forward.Count -gt 0 -and $forward[0] -in @("deepseek", "refuseless")) {
    $profileName = $forward[0]
    $forward = @($forward | Select-Object -Skip 1)
}
if ($profileName -notin @("deepseek","refuseless")) { throw "Choose deepseek or refuseless." }
$profileName = $profileName.ToLowerInvariant()
$official = $profileName -eq "deepseek"
$env:FEXOR_PROVIDER = $profileName
$env:CLAUDE_CONFIG_DIR = if ($official) { "$HOME\.fexor-code" } else { "$HOME\.fexor-code-refuseless" }
$root = Split-Path $PSScriptRoot -Parent
$env:FEXOR_FLASH_TOOL_SEARCH = $null
if ($official -and !$env:CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS) { $env:FEXOR_FLASH_TOOL_SEARCH = "1" }
# Never apply the other profile's inherited endpoint or authentication.
foreach ($key in @("ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN","ANTHROPIC_BASE_URL",
        "CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR","CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_USE_OPENAI",
        "CLAUDE_CODE_USE_NVIDIA","CLAUDE_CODE_USE_GLM","CLAUDE_CODE_USE_QWEN")) {
    Remove-Item "Env:$key" -ErrorAction SilentlyContinue
}
$ScriptDir = $PSScriptRoot
. (Join-Path $ScriptDir "fexor-launcher-env.ps1")

$DEEPSEEK_FLASH_MAIN = "deepseek-flash[1m]"
$DEEPSEEK_FLASH_BARE = "deepseek-flash"
$DEEPSEEK_FLASH_NAME = "DeepSeek-V4.1-Flash 1214"

function Import-EnvFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
    foreach ($line in [IO.File]::ReadLines($Path)) {
        if ($line -match '^\s*(?:export\s+)?(?:ANTHROPIC_AUTH_TOKEN|DEEPSEEK_API_KEY)\s*=\s*(.*)$') {
            $env:ANTHROPIC_AUTH_TOKEN = $Matches[1].Trim().Trim('"').Trim("'")
            if ($env:ANTHROPIC_AUTH_TOKEN) { return }
        }
    }
}

function Get-WinCred([string]$Target) {
    $src = @'
using System; using System.Runtime.InteropServices; using System.Text;
namespace Fexor { public static class CredStore {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    private struct CREDENTIAL {
        public uint Flags, Type;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetName;
        [MarshalAs(UnmanagedType.LPWStr)] public string Comment;
        public long LastWritten; public uint CredentialBlobSize;
        public IntPtr CredentialBlob; public uint Persist, AttributeCount;
        public IntPtr Attributes;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetAlias;
        [MarshalAs(UnmanagedType.LPWStr)] public string UserName;
    }
    [DllImport("advapi32", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool CredRead(string t, uint tp, int f, out IntPtr c);
    [DllImport("advapi32")] private static extern void CredFree(IntPtr c);
    public static string Get(string target) {
        IntPtr ptr; if (!CredRead(target,1,0,out ptr)) return null;
        try { var c=Marshal.PtrToStructure<CREDENTIAL>(ptr);
              if (c.CredentialBlobSize==0) return "";
              var b=new byte[c.CredentialBlobSize];
              Marshal.Copy(c.CredentialBlob, b, 0, b.Length);
              return Encoding.Unicode.GetString(b); }
        finally { CredFree(ptr); }
    }
}}
'@
    if (-not ([System.Management.Automation.PSTypeName]'Fexor.CredStore').Type) {
        try { Add-Type -TypeDefinition $src -Language CSharp } catch {}
    }
    try { return [Fexor.CredStore]::Get($Target) } catch { return $null }
}

function Has-Arg([string]$Needle, [string[]]$ArgList) {
    foreach ($a in $ArgList) {
        if ($a -eq $Needle -or $a -like "$Needle=*") { return $true }
    }
    return $false
}

$port = 18789
$keyFile = Join-Path $HOME ".config\fexor-code\deepseek_api_key"
if ($official) {
    $upstream = "https://api.deepseek.com/anthropic"
    $env:DEEPSEEK_SEARCH_BASE_URL = "https://api.deepseek.com"
    $env:ANTHROPIC_AUTH_TOKEN = $env:DEEPSEEK_API_KEY
    foreach ($file in @("$root\.env.deepseek","$ScriptDir\.env.deepseek",
            "$root\..\fexor-code\.env.deepseek","$root\..\fexor-code-main\.env.deepseek",
            "$([Environment]::GetFolderPath('Desktop'))\fexor-code\.env.deepseek")) {
        if (!$env:ANTHROPIC_AUTH_TOKEN) { Import-EnvFile $file }
    }
    if ($env:DEEPSEEK_API_KEY_FILE) { $keyFile = $env:DEEPSEEK_API_KEY_FILE }
    if ($env:DEEPSEEK_PROXY_PORT) { $port = [int]$env:DEEPSEEK_PROXY_PORT }
    $useProxy = $env:DEEPSEEK_USE_PROXY -ne "0"
    $defaultEffort = if ($env:DEEPSEEK_EFFORT) { $env:DEEPSEEK_EFFORT } else { "max" }
    $env:MAX_THINKING_TOKENS = "32000"
    $env:CLAUDE_CODE_MAX_OUTPUT_TOKENS = "64000"
    $defaultThinking = if ($env:DEEPSEEK_THINKING) { $env:DEEPSEEK_THINKING } else { "enabled" }
} else {
    $upstream = "https://api.refuseless.com"
    $port = if ($env:REFUSELESS_PROXY_PORT) { [int]$env:REFUSELESS_PROXY_PORT } else { 18788 }
    $useProxy = $env:REFUSELESS_USE_PROXY -ne "0"
    $keyFile = if ($env:REFUSELESS_API_KEY_FILE) { $env:REFUSELESS_API_KEY_FILE } else { "$HOME\.config\fexor-code\refuseless_api_key" }
    $env:ANTHROPIC_AUTH_TOKEN = $env:REFUSELESS_API_KEY
    $DEEPSEEK_FLASH_MAIN = "deepseek-v4.1-flash-abliterated-fast"
    $DEEPSEEK_FLASH_BARE = $DEEPSEEK_FLASH_MAIN
    $DEEPSEEK_FLASH_NAME = "DeepSeek V4.1 Flash 1214 Abliterated Fast"
    $defaultEffort = if ($env:REFUSELESS_EFFORT) { $env:REFUSELESS_EFFORT } else { "high" }
    $env:CLAUDE_CODE_MAX_OUTPUT_TOKENS = "131072"
    $defaultThinking = "enabled"
}
if (!$env:ANTHROPIC_AUTH_TOKEN -and (Test-Path -LiteralPath $keyFile -PathType Leaf)) {
    $env:ANTHROPIC_AUTH_TOKEN = [IO.File]::ReadAllText($keyFile).Trim()
}
if (!$env:ANTHROPIC_AUTH_TOKEN) { $env:ANTHROPIC_AUTH_TOKEN = Get-WinCred ($profileName + "_api_key") }
if (!$env:ANTHROPIC_AUTH_TOKEN) { throw "No local API credential for $profileName." }
$env:DEEPSEEK_API_KEY = $null
$env:REFUSELESS_API_KEY = $null
if (Has-Arg '--model' $forward) { throw "Select the profile instead of overriding --model." }
for ($i=0; $i -lt $forward.Count; $i++) {
    if ($forward[$i] -eq "--effort") { $defaultEffort = $forward[$i+1] }
    elseif ($forward[$i] -like "--effort=*") { $defaultEffort = $forward[$i].Substring(9) }
}
if (!$official) {
    if ($defaultEffort -notin @("high","max")) { throw "Refuseless supports high or max effort." }
    $env:MAX_THINKING_TOKENS = if ($defaultEffort -eq "max") { "31999" } else { "16000" }
}
$env:CLAUDE_CODE_EFFORT_LEVEL = $defaultEffort
$env:ANTHROPIC_BASE_URL = $upstream
if ($useProxy) {
    $selectedPort = & python (Join-Path $root "scripts\ensure-proxy.py") "$port" $upstream $keyFile $env:CLAUDE_CONFIG_DIR --select-port
    if ($LASTEXITCODE -ne 0) { throw "Failed to verify the local $profileName proxy." }
    $env:ANTHROPIC_BASE_URL = "http://127.0.0.1:$([int]$selectedPort)"
}
if (!$env:CLAUDE_CODE_ATTRIBUTION_HEADER) { $env:CLAUDE_CODE_ATTRIBUTION_HEADER = "0" }
$selectedMain = $DEEPSEEK_FLASH_MAIN
$selectedName = $DEEPSEEK_FLASH_NAME
$env:CLAUDE_CODE_MAX_CONTEXT_TOKENS = "1048576"
$env:CLAUDE_CODE_AUTO_COMPACT_WINDOW = "786432"
$env:ANTHROPIC_MODEL = $selectedMain
$env:ANTHROPIC_DEFAULT_OPUS_MODEL = $selectedMain
$env:ANTHROPIC_DEFAULT_FABLE_MODEL = $selectedMain
$env:ANTHROPIC_DEFAULT_SONNET_MODEL = $selectedMain
$env:ANTHROPIC_DEFAULT_HAIKU_MODEL = $DEEPSEEK_FLASH_BARE
foreach ($slot in @("OPUS","SONNET","HAIKU","FABLE")) {
    Set-Item "Env:ANTHROPIC_DEFAULT_${slot}_MODEL_NAME" $selectedName
    Set-Item "Env:ANTHROPIC_DEFAULT_${slot}_MODEL_DESCRIPTION" "$selectedName via $profileName - 1M context"
}
$env:CLAUDE_CODE_SUBAGENT_MODEL = $DEEPSEEK_FLASH_BARE
$env:ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES = "thinking,effort,max_effort"
$env:ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES = "thinking,effort,max_effort"
$env:ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES = "thinking,effort,max_effort"
$env:CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING = "1"
$env:API_TIMEOUT_MS = if ($env:API_TIMEOUT_MS) { $env:API_TIMEOUT_MS } else { "3000000" }
$env:CLAUDE_CODE_AUTO_MODE_SERVER = if ($env:CLAUDE_CODE_AUTO_MODE_SERVER) { $env:CLAUDE_CODE_AUTO_MODE_SERVER } else { "0" }
$env:CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = "1"
$env:DISABLE_INTERLEAVED_THINKING = "1"
$env:CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"
if ($env:FEXOR_RECOVERY_MODE -ne "compatibility") { $env:CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK = "1" }
$launchArgs = [System.Collections.Generic.List[string]]::new()
$launchArgs.Add('--model'); $launchArgs.Add($selectedMain)
if (-not (Has-Arg '--effort' $forward)) {
    $launchArgs.Add('--effort'); $launchArgs.Add($env:CLAUDE_CODE_EFFORT_LEVEL)
}
if (-not (Has-Arg '--thinking' $forward)) {
    $launchArgs.Add('--thinking'); $launchArgs.Add($defaultThinking)
}
# Shared autonomy addendum unless the user supplied one.
$autonomyPrompt = Join-Path (Split-Path $ScriptDir -Parent) "prompts\autonomy-system-prompt.md"
if (-not (Has-Arg '--append-system-prompt' $forward) -and
    -not (Has-Arg '--append-system-prompt-file' $forward) -and
    (Test-Path $autonomyPrompt)) {
    $launchArgs.Add('--append-system-prompt-file'); $launchArgs.Add($autonomyPrompt)
}

if ($env:FEXOR_RECOVERY_MODE -eq "compatibility") {
    [Console]::Error.WriteLine("Compatibility recovery may incur a second generation charge")
}
if ($forward.Count -gt 0 -and $forward[0] -ceq "workflow") {
    $launchArgs.Insert(0, [string]$launchArgs.Count)
    $launchArgs.Insert(0, '--fexor-workflow')
    $launchArgs.AddRange([string[]]@($forward | Select-Object -Skip 1))
} else {
    $launchArgs.AddRange([string[]]$forward)
}

$cliBin = Join-Path (Split-Path $ScriptDir -Parent) "cli-dev.exe"
if (-not (Test-Path $cliBin)) { $cliBin = Join-Path (Split-Path $ScriptDir -Parent) "cli-dev" }
if (-not (Test-Path $cliBin)) { $cliBin = Join-Path $ScriptDir "cli-dev.exe" }
if (-not (Test-Path $cliBin)) { $cliBin = Join-Path $ScriptDir "cli-dev" }
[Console]::Error.WriteLine("[fexor-c0de] profile=$profileName model=$selectedMain base=$env:ANTHROPIC_BASE_URL effort=$defaultEffort")
& $cliBin @launchArgs
exit $LASTEXITCODE
