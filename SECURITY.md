# Security policy

Apiward runs in CI pipelines and executes custom rules, so we take security reports seriously.

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security tab) rather than in a public issue. We aim to acknowledge reports within 3 working days.

## Supported versions

| Version | |
|---|---|
| The newest release | Gets all fixes, also for security |
| The 4 minor releases before it | Work as they are, without fixes: update to the newest |
| Older ones | Deprecated on npm: they still install, with a warning |

Fixes are never made for an older version, as long as Apiward is below 1.0. We don't delete published versions, because that would break the pipelines that use them. A version with a serious problem is deprecated at once, whatever its age, and the message says what is wrong.

## What we look for

Areas of particular interest: sandbox escapes from custom rules, YAML alias-expansion (billion laughs) or other resource exhaustion, and unintended network access.
