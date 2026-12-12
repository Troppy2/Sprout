## What changed and why

<!-- One change per pull request. Link the issue: Fixes #123 -->

## How you tested it

<!-- Name the test that failed before your fix. Use the local fixture pages, never a real account. -->

## Checklist

- [ ] I wrote a failing test first, then the fix
- [ ] `npm run typecheck`, `npm run build` and `npm test` pass in every folder I changed
- [ ] This pull request is into `feature`, not `main`
- [ ] No em dashes (U+2014) in any file
- [ ] No secrets, tokens or personal data in the code, tests or screenshots

## Safety

The maintainer reviews anything that touches a safety check, and may run the security tests and layer 4 evals before merging. Say which of these apply.

- [ ] This does **not** change grants, the gate, confirmations, halt, the scanner, the navigation guard, saved logins, manifest permissions or the setup command
- [ ] It **does** change one of them: which one, and why it cannot be done another way
- [ ] It adds or changes a Chrome permission (this needs approval before any code)
- [ ] It sends page content, cookies or screenshots anywhere other than the local MCP client (this is not allowed)

## Invariants

<!-- Name any invariant from the README security section that this touches, or write "none". -->
