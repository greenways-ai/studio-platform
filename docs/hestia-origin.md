# Hestia origin boundary

Expose only Hoplite's HTTP listener through Cloudflare Tunnel. PostgreSQL,
GoTrue, and the Hestia signalling listener remain bound to localhost or their
private network.

The Worker sends an origin service token and a signed release event to
`POST /v1/events`. Hoplite validates the service token, release signature,
event schema, and replay policy before calling Hestia's least-privilege append
function. The returned sequence/hash checkpoint becomes part of the public
release receipt.

Configure `HOPLITE_ORIGIN` as a Worker variable. Configure `ORIGIN_TOKEN`
with `wrangler secret put ORIGIN_TOKEN`; never place it in Git. Restrict the
Tunnel application to that service identity and rotate it independently of
artist keys.
