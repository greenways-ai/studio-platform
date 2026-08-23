# Repository guidance

## Responsibility and authority

Studio Platform owns the browser-native publication Worker in `src/index.ts`.
It accepts signed HAL music release manifests, stores content-addressed
artifacts in R2, and checkpoints publication through Hoplite's Hestia-facing
origin. The release contract is defined by the Greenways music specification in
the companion
[`studio-tooling` repository](https://github.com/greenways-ai/studio-tooling/tree/main/packages/music-spec/spec);
the origin boundary is documented in
[`docs/hestia-origin.md`](docs/hestia-origin.md).

Read [README.md](README.md), `package.json`, `wrangler.jsonc`, the release
tests, and the
[verification workflow](.github/workflows/verify.yml) before editing.

## Prerequisites

- Node.js 24 or newer and npm.
- `npm ci` for the locked TypeScript and Wrangler dependencies.
- `.dev.vars` copied from `.dev.vars.example` for local `npx wrangler dev`;
  replace every placeholder with local-only values and never commit the file.
- R2 bindings plus `HOPLITE_ORIGIN`, `TAP_URL`, `UPLOAD_SECRET`, and
  `ORIGIN_TOKEN` for an end-to-end publication environment.

The local release tests use an in-memory bucket and mocked origin; no real
Cloudflare, Hoplite, Hestia, or production secret is required.

## Validation

Focused release validation:

```sh
node --test test/release.test.mjs
```

Normal repository validation:

```sh
npm ci
npm run verify
```

`npm run verify` runs TypeScript checking and the release tests. CI additionally
performs:

```sh
npx wrangler deploy --dry-run
```

Use `npx wrangler dev` only with local bindings. Run `git diff --check` for
documentation or contract-map changes.

## Generated output and deployment

There is no checked-in generated source. Drafts, receipts, and uploaded
artifacts in R2 are runtime state, not repository files. The
[verification workflow](.github/workflows/verify.yml) is the CI authority;
`wrangler.jsonc` owns Worker, R2, and asset bindings. Production reaches
Hoplite through the authenticated Cloudflare Tunnel described in
`docs/hestia-origin.md`.

## Limits and cleanup

This Worker never connects directly to PostgreSQL and does not own Hestia's
ledger or the package tap. Local tests prove request and signature behavior,
not Cloudflare R2, tunnel authorization, origin replay policy, or production
secrets. Reset the in-memory fixture between tests and remove any local
`.dev.vars` after use.

For rollout work, follow
[greenways-ai/.github](https://github.com/greenways-ai/.github/blob/main/docs/connector-first-delivery.md),
name `https://github.com/greenways-ai/workspace/issues/30` as the sole Primary
issue, and use `Advances` for workspace issue #26.
