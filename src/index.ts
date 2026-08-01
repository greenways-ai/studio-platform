export interface Env {
  RELEASES: R2Bucket;
  ASSETS: Fetcher;
  HOPLITE_ORIGIN: string;
  TAP_URL: string;
  UPLOAD_SECRET: string;
  ORIGIN_TOKEN: string;
}

type Manifest = {
  schema: "greenways.music/release/v1";
  work_id: string;
  title: string;
  version: string;
  created_at: string;
  artifact: { sha256: string; media_type: string; bytes: number };
  actor_key: JsonWebKey;
  signature: string;
};
type Draft = { id: string; manifest: Manifest; created_at: string };

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const item = value as Record<string, unknown>;
    return "{" + Object.keys(item).sort().map((key) => JSON.stringify(key) + ":" + canonical(item[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
function decode64(value: string): Uint8Array<ArrayBuffer> {
  const standard = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(standard + "=".repeat((4 - standard.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
function encode64(value: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(value)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function unsigned(manifest: Manifest): Omit<Manifest, "signature"> {
  const { signature: ignored, ...payload } = manifest;
  void ignored;
  return payload;
}
function valid(value: unknown): value is Manifest {
  if (value === null || typeof value !== "object") return false;
  const item = value as Partial<Manifest>;
  return item.schema === "greenways.music/release/v1"
    && typeof item.work_id === "string" && item.work_id.length > 0
    && typeof item.title === "string" && item.title.length > 0
    && typeof item.version === "string" && item.version.length > 0
    && typeof item.created_at === "string" && !Number.isNaN(Date.parse(item.created_at))
    && item.artifact !== undefined && /^[a-f0-9]{64}$/.test(item.artifact.sha256)
    && Number.isSafeInteger(item.artifact.bytes) && item.artifact.bytes >= 0
    && typeof item.artifact.media_type === "string"
    && item.actor_key?.kty === "EC" && item.actor_key.crv === "P-256"
    && typeof item.signature === "string";
}
async function verifyManifest(manifest: Manifest): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("jwk", manifest.actor_key,
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key,
      decode64(manifest.signature), new TextEncoder().encode(canonical(unsigned(manifest))));
  } catch {
    return false;
  }
}
async function releaseId(manifest: Manifest): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(canonical(unsigned(manifest))));
  return encode64(digest);
}
async function token(env: Env, id: string, digest: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.UPLOAD_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return encode64(await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(id + ":" + digest)));
}
async function draft(env: Env, id: string): Promise<Draft | null> {
  const object = await env.RELEASES.get("drafts/" + id + ".json");
  return object === null ? null : object.json<Draft>();
}
function authorized(request: Request, expected: string): boolean {
  return request.headers.get("authorization") === "Bearer " + expected;
}
async function create(request: Request, env: Env): Promise<Response> {
  let value: unknown;
  try { value = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
  if (!valid(value)) return json({ error: "invalid_manifest" }, 422);
  if (!await verifyManifest(value)) return json({ error: "invalid_signature" }, 401);
  const id = await releaseId(value);
  const record: Draft = { id, manifest: value, created_at: new Date().toISOString() };
  await env.RELEASES.put("drafts/" + id + ".json", JSON.stringify(record), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { state: "draft", work_id: value.work_id },
  });
  const uploadToken = await token(env, id, value.artifact.sha256);
  return json({
    release_id: id, state: "draft", upload_token: uploadToken,
    artifact_upload: "/v1/releases/" + id + "/artifact",
    commit: "/v1/releases/" + id + "/commit",
  }, 201);
}

async function upload(request: Request, env: Env, id: string): Promise<Response> {
  const record = await draft(env, id);
  if (record === null) return json({ error: "release_not_found" }, 404);
  const expected = await token(env, id, record.manifest.artifact.sha256);
  if (!authorized(request, expected)) return json({ error: "invalid_upload_token" }, 401);
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length !== record.manifest.artifact.bytes) {
    return json({ error: "length_mismatch", expected: record.manifest.artifact.bytes }, 400);
  }
  if (request.body === null) return json({ error: "missing_artifact" }, 400);
  await env.RELEASES.put("sha256/" + record.manifest.artifact.sha256, request.body, {
    sha256: record.manifest.artifact.sha256,
    httpMetadata: { contentType: record.manifest.artifact.media_type },
    customMetadata: { release_id: id, work_id: record.manifest.work_id },
  });
  return json({ release_id: id, state: "uploaded", sha256: record.manifest.artifact.sha256 });
}

async function commit(request: Request, env: Env, id: string): Promise<Response> {
  const record = await draft(env, id);
  if (record === null) return json({ error: "release_not_found" }, 404);
  const expected = await token(env, id, record.manifest.artifact.sha256);
  if (!authorized(request, expected)) return json({ error: "invalid_upload_token" }, 401);
  const artifact = await env.RELEASES.head("sha256/" + record.manifest.artifact.sha256);
  if (artifact === null || artifact.size !== record.manifest.artifact.bytes) {
    return json({ error: "artifact_not_uploaded" }, 409);
  }
  const event = {
    type: "@studio/release-published", stream: "work:" + record.manifest.work_id,
    release_id: id, manifest: record.manifest,
    artifact: { sha256: record.manifest.artifact.sha256, bytes: artifact.size,
      r2_key: "sha256/" + record.manifest.artifact.sha256 },
  };
  const origin = await fetch(new URL("/v1/events", env.HOPLITE_ORIGIN), {
    method: "POST",
    headers: { "authorization": "Bearer " + env.ORIGIN_TOKEN, "content-type": "application/json" },
    body: JSON.stringify(event),
  });
  if (!origin.ok) return json({ error: "origin_rejected", status: origin.status }, 502);
  const checkpoint = await origin.json().catch(() => ({ accepted: true }));
  const receipt = {
    schema: "greenways.music/release-receipt/v1", release_id: id, state: "published",
    published_at: new Date().toISOString(), checkpoint, manifest: record.manifest, tap: env.TAP_URL,
  };
  await env.RELEASES.put("releases/" + id + ".json", JSON.stringify(receipt), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { state: "published", work_id: record.manifest.work_id },
  });
  return json(receipt, 201);
}

async function status(env: Env, id: string): Promise<Response> {
  const receipt = await env.RELEASES.get("releases/" + id + ".json");
  if (receipt !== null) return new Response(receipt.body, {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
  });
  return await draft(env, id) === null
    ? json({ error: "release_not_found" }, 404) : json({ release_id: id, state: "draft" });
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/health") return json({ ok: true, service: "greenways-studio-platform" });
  if (url.pathname === "/v1/releases" && request.method === "POST") return create(request, env);
  const action = url.pathname.match(/^\/v1\/releases\/([A-Za-z0-9_-]{43})\/(artifact|commit)$/);
  if (action?.[2] === "artifact" && request.method === "PUT") return upload(request, env, action[1]);
  if (action?.[2] === "commit" && request.method === "POST") return commit(request, env, action[1]);
  const lookup = url.pathname.match(/^\/v1\/releases\/([A-Za-z0-9_-]{43})$/);
  if (lookup && request.method === "GET") return status(env, lookup[1]);
  if (url.pathname.startsWith("/v1/")) return json({ error: "not_found" }, 404);
  return env.ASSETS.fetch(request);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
} satisfies ExportedHandler<Env>;
