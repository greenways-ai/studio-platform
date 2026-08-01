# Greenways Studio Platform

Studio Platform is the infrastructure for open, browser-native creative work.
Studio Tooling provides editors, synths, HAL music specifications, and HARP
packages; this repository publishes and audits the resulting work.

The first vertical slice accepts a P-256 signed HAL music release, writes its
artifact to content-addressed R2, and asks Hoplite to append the publication
event to Hestia. The Worker never connects directly to PostgreSQL.

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run verify
npx wrangler dev
```

Production reaches Hoplite through an authenticated Cloudflare Tunnel. See
[docs/hestia-origin.md](docs/hestia-origin.md).
