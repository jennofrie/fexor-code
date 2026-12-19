# GitHub issue tracker

Use [jennofrie/fexor-code](https://github.com/jennofrie/fexor-code/issues) for project issues. Use [the private reporting process](../../SECURITY.md) for sensitive reports.

## Finding work

```sh
gh issue list --repo jennofrie/fexor-code --state open --json number,title,labels
gh issue view NUMBER --repo jennofrie/fexor-code --comments
```

Replace `NUMBER` with the issue number. Check [triage roles](triage-labels.md) against the live label list. Use issue descriptions and linked pull requests for context, then verify the current source and tests.

## Reporting work

For an authorized issue or pull request, use the [issue templates](../../.github/ISSUE_TEMPLATE) or the [pull request checklist](../../.github/PULL_REQUEST_TEMPLATE.md). Include the revision, exact command, platform and observed outcome. Keep credentials, private transcripts and real provider payloads out of reports.
