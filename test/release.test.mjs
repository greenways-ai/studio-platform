import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../src/index.ts";

function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
function base64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}
async function digest(bytes) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
}
function bucket() {
  const values = new Map();
  const object = (entry) => ({
    body: new Response(entry.bytes).body,
    size: entry.bytes.byteLength,
    json: async () => JSON.parse(new TextDecoder().decode(entry.bytes)),
  });
  return {
    async put(key, value, options = {}) {
      const bytes = new Uint8Array(await new Response(value).arrayBuffer());
      if (options.sha256 && await digest(bytes) !== options.sha256) throw new Error("hash mismatch");
      values.set(key, { bytes, options });
      return object(values.get(key));
    },
    async get(key) { return values.has(key) ? object(values.get(key)) : null; },
    async head(key) { return values.has(key) ? { size: values.get(key).bytes.byteLength } : null; },
  };
}
async function fixture() {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const actor = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const artifact = new TextEncoder().encode("HAL MUSIC");
  const payload = {
    schema: "greenways.music/release/v1",
    work_id: "work-demo",
    title: "Open Work",
    version: "1.0.0",
    created_at: "2026-08-02T00:00:00Z",
    artifact: { sha256: await digest(artifact), media_type: "application/vnd.greenways.hal-music", bytes: artifact.byteLength },
    actor_key: actor,
  };
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey,
    new TextEncoder().encode(canonical(payload)));
  return { artifact, manifest: { ...payload, signature: base64url(signature) } };
}
function environment() {
  return {
    RELEASES: bucket(),
    ASSETS: { fetch: async () => new Response("studio") },
    HOPLITE_ORIGIN: "https://hestia-origin.test",
    TAP_URL: "https://tap.test",
    UPLOAD_SECRET: "test-secret-with-more-than-thirty-two-bytes",
    ORIGIN_TOKEN: "origin-test-token",
  };
}

test("signed music release uploads by digest and checkpoints through Hoplite", async () => {
  const env = environment();
  const { artifact, manifest } = await fixture();
  const created = await handle(new Request("https://studio.test/v1/releases", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(manifest),
  }), env);
  assert.equal(created.status, 201);
  const draft = await created.json();
  assert.match(draft.release_id, /^[A-Za-z0-9_-]{43}$/);

  const uploaded = await handle(new Request("https://studio.test" + draft.artifact_upload, {
    method: "PUT",
    headers: { "authorization": "Bearer " + draft.upload_token, "content-length": String(artifact.byteLength) },
    body: artifact,
  }), env);
  assert.equal(uploaded.status, 200);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (request, init) => {
    assert.equal(new URL(request).pathname, "/v1/events");
    assert.equal(init.headers.authorization, "Bearer origin-test-token");
    return Response.json({ sequence: 7, checkpoint: "sha256:test" });
  };
  try {
    const committed = await handle(new Request("https://studio.test" + draft.commit, {
      method: "POST", headers: { "authorization": "Bearer " + draft.upload_token },
    }), env);
    assert.equal(committed.status, 201);
    assert.equal((await committed.json()).checkpoint.sequence, 7);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const status = await handle(new Request("https://studio.test/v1/releases/" + draft.release_id), env);
  assert.equal((await status.json()).state, "published");
});

test("unsigned or modified manifests are rejected", async () => {
  const env = environment();
  const { manifest } = await fixture();
  manifest.title = "Modified after signing";
  const response = await handle(new Request("https://studio.test/v1/releases", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(manifest),
  }), env);
  assert.equal(response.status, 401);
});
