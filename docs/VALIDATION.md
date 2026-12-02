# Validation status and release checklist

Local validation on 2026-12-01 used Node.js v22.23.5 (the project targets Node.js 24 LTS; all checks also passed on 22). Dependencies were installed with `npm ci` from the committed `package-lock.json`.

| Check                             | Result                                                                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run format`                  | Passed                                                                                                                                                           |
| `npm run lint`                    | Passed                                                                                                                                                           |
| `npm run typecheck`               | Passed                                                                                                                                                           |
| `npm test`                        | Passed: 78 tests across 7 test files                                                                                                                             |
| `npm run test:coverage`           | Passed: 94.0% lines, 85.8% branches, 96.7% functions                                                                                                             |
| `node scripts/verify-offline.mjs` | Passed: 34 dependency-free behavior checks                                                                                                                       |
| `npm run build`                   | Passed                                                                                                                                                           |
| Lockfile validation               | Passed: `npm ci` installed cleanly; lockfile unchanged                                                                                                           |
| HTTP smoke test                   | Built server started on a non-default port; `/health`, `initialize`, `tools/list` (8 tools) and a tool call returning a normalized error all behaved as expected |

Tests mock SAP responses and require no SAP credentials. These results cover local checks, including MCP tool discovery and HTTP access boundaries. They do not establish real-tenant compatibility, Docker deployment validation or a successful GitHub Actions run. Exact `$count` health statistics are verified only against mocked responses; confirm `MessageProcessingLogs/$count` on a real tenant.

## Reproducing local validation

```sh
npm ci
npm run format
npm run lint
npm run typecheck
npm test
npm run build
```

Optional coverage and dependency-free checks:

```sh
npm run test:coverage
node scripts/verify-offline.mjs
```

## Deployment and release checks

- Verify a non-production SAP tenant following [SAP_SETUP.md](SAP_SETUP.md), including OAuth authentication method, projection fields, failure vocabulary, pagination, diagnostic navigation and runtime artifact identifiers. Keep credentials, tenant fixtures, business payloads and production logs out of the repository.
- Test the Docker image and both transports in the intended deployment environment.
- Confirm GitHub Actions passes for the release commit.
- Enable private vulnerability reporting and add a GitHub Actions status badge using the public repository URL.
