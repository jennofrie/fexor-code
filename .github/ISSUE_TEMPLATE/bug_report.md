---
name: Bug report
about: Something in fexor-code isn't working
title: "[bug] "
labels: bug
---

**Describe the bug**
A clear description of what went wrong.

**To reproduce**

1. Build: `bun run build:dev:full`
2. Provide the exact command with sensitive arguments removed. Include the profile and whether you used the wrapper or the binary directly.
3. See error

**Expected behavior**
What you expected to happen.

**Environment**

- Git revision and binary version from `git rev-parse --short HEAD` and `./cli-dev --version` (Windows `.\cli-dev.exe --version`)
- Bun version: `bun --version`
- OS / arch:
- Profile and proxy mode, if relevant. Examples include `fexor-c0de deepseek` and `fexor-c0de refuseless`.

**Logs / output**
Include only sanitized output. Omit credentials, transcripts, workflow databases and private provider responses.
