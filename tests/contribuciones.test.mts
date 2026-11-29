import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
const { app } = await import("../src/app.ts");
const { prisma } = await import("../src/lib/prisma.ts");
const server = app.listen(0);
const port = (server.address() as { port: number }).port;
const B = `http://127.0.0.1:${port}/api`;
async function req(method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) {
  const raw = typeof body === "string" ? body : body ? JSON.stringify(body) : undefined;
  const r = await fetch(B + path, { method, headers: { "content-type": "application/json", ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: raw });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
}
let n = 0; const ok = (name: string) => console.log(`  ok ${++n} ${name}`);
const reg = async (f: string) => (await req("POST", "/auth/register", { firstName: f, lastName: "Test", email: `${f.toLowerCase()}@c.com`, password: "Secreta123" })).body;
const A = await reg("Ana"), Bo = await reg("Bruno"), X = await reg("Xavi");
const T = A.token;
const P = (await req("POST", "/projects", { name: "Huertos", summary: "S", modality: "remoto" }, T)).body.project;

// ---------- HU42: vincular herramientas
let r = await req("POST", `/projects/${P.id}/tools`, { url: "https://gitlab.com/equipo/repo" }, T);
assert.equal(r.status, 400); assert.equal(r.body.code, "INVALID_TOOL_URL"); assert.equal(r.body.message, "Solo se admiten enlaces de GitHub, Figma o Trello");
for (const url of ["http://github.com/a/b", "https://github.com.evil.com/a/b", "https://github.com", "no es url"]) {
  assert.equal((await req("POST", `/projects/${P.id}/tools`, { url }, T)).body.code, "INVALID_TOOL_URL", url);
}
r = await req("POST", `/projects/${P.id}/tools`, { url: "https://github.com/equipo/repo" }, Bo.token);
assert.equal(r.status, 403); assert.equal(r.body.code, "NOT_OWNER");
const gh = (await req("POST", `/projects/${P.id}/tools`, { url: "https://github.com/equipo/repo/" }, T)).body.tool;
const fg = (await req("POST", `/projects/${P.id}/tools`, { url: "https://www.figma.com/design/abc/App" }, T)).body.tool;
const tr = (await req("POST", `/projects/${P.id}/tools`, { url: "https://trello.com/b/xyz/tablero" }, T)).body.tool;
assert.equal(gh.url, "https://github.com/equipo/repo"); assert.equal(gh.tool, "github"); assert.match(gh.webhook.url, new RegExp(`/api/webhooks/github/${gh.id}$`));
assert.equal((await req("POST", `/projects/${P.id}/tools`, { url: "https://github.com/equipo/repo" }, T)).body.code, "TOOL_ALREADY_LINKED");
r = await req("GET", `/projects/${P.id}/tools`, undefined, T); assert.equal(r.body.tools.length, 3); assert.equal(r.body.canManage, true);
assert.equal((await req("GET", `/projects/${P.id}/tools`, undefined, X.token)).body.code, "NOT_MEMBER");
ok("HU42: solo GitHub, Figma o Trello; solo el creador vincula; ajenos no las ven");

// ---------- HU43: webhooks
const push = JSON.stringify({ commits: [
  { id: "a1b2c3d4e5", message: "Agrega mapa\n\ndetalle", url: "https://github.com/equipo/repo/commit/a1b2c3d4e5", author: { name: "Bruno", email: "BRUNO@c.com" } },
  { id: "ffff000011", message: "Arregla estilos", url: "https://github.com/equipo/repo/commit/ffff000011", author: { name: "Externo", email: "externo@otro.com" } },
] });
const firma = (secret: string, body: string) => ({ "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` });
r = await req("POST", `/webhooks/github/${gh.id}`, push);
assert.equal(r.status, 403); assert.equal(r.body.code, "INVALID_SIGNATURE");
assert.equal((await req("POST", `/webhooks/github/${gh.id}`, push, undefined, firma("otro-secreto", push))).status, 403);
assert.equal((await req("POST", `/webhooks/figma/${gh.id}`, push, undefined, firma(gh.webhook.secret, push))).body.code, "WEBHOOK_NOT_FOUND");
assert.equal(await prisma.contribucion.count(), 0);
ok("HU43: firma inválida o plataforma equivocada no registra nada");

r = await req("POST", `/webhooks/github/${gh.id}`, push, undefined, firma(gh.webhook.secret, push));
assert.deepEqual(r.body, { received: 2, created: 2 });
r = await req("POST", `/webhooks/github/${gh.id}`, push, undefined, firma(gh.webhook.secret, push));
assert.deepEqual(r.body, { received: 2, created: 0 });
r = await req("GET", "/me/contributions", undefined, T);
const mapa = r.body.find((c: any) => c.summary.includes("Agrega mapa"));
const externo = r.body.find((c: any) => c.summary.includes("Arregla estilos"));
assert.equal(mapa.status, "pendiente"); assert.equal(mapa.collaborator.id, Bo.user.id); assert.equal(mapa.summary, "Commit a1b2c3d: Agrega mapa");
assert.equal(externo.status, "no_asociada"); assert.equal(externo.collaborator, null); assert.equal(externo.actorEmail, "externo@otro.com");
assert.equal((await req("GET", "/me/contributions?status=no_asociada", undefined, T)).body.length, 1);
assert.equal((await req("GET", "/me/contributions", undefined, Bo.token)).body.length, 0);
ok("HU43: asocia por correo; sin cuenta coincidente queda «No asociada»; reenvíos no duplican");

// Figma y Trello nativos no traen correo -> no asociada
r = await req("POST", `/webhooks/figma/${fg.id}`, { passcode: fg.webhook.secret, event_type: "FILE_UPDATE", file_key: "abc", file_name: "App", timestamp: "2026-11-28T10:00:00Z", triggered_by: { id: "1", handle: "bruno" } });
assert.deepEqual(r.body, { received: 1, created: 1 });
r = await req("POST", new URL(tr.webhook.url).pathname.replace("/api", "") + new URL(tr.webhook.url).search, { action: { id: "act1", memberCreator: { fullName: "Bruno T", username: "bruno" }, data: { card: { name: "API", shortLink: "q1" }, listAfter: { name: "Hecho" } } } });
assert.deepEqual(r.body, { received: 1, created: 1 });
const sinCorreo = (await req("GET", "/me/contributions?status=no_asociada", undefined, T)).body;
assert.equal(sinCorreo.length, 3); assert.ok(sinCorreo.some((c: any) => c.summary === "Tarjeta «API» movida a «Hecho»" && c.actorName === "Bruno T"));
// formato común con correo (automatizaciones)
r = await req("POST", `/webhooks/figma/${fg.id}`, { actorEmail: "bruno@c.com", summary: "Prototipo de inicio" }, undefined, { "x-webhook-secret": fg.webhook.secret });
assert.deepEqual(r.body, { received: 1, created: 1 });
assert.deepEqual((await req("POST", `/webhooks/github/${gh.id}`, { zen: "ping" }, undefined, { "x-webhook-secret": gh.webhook.secret })).body, { received: 0, created: 0 });
ok("HU43: Figma, Trello y formato común; eventos sin contenido se ignoran");

// ---------- revisión y HU41
assert.equal((await req("GET", `/users/${Bo.user.id}/contributions`, undefined, X.token)).body.length, 0);
assert.equal((await req("POST", `/contributions/${mapa.id}/validate`, undefined, Bo.token)).body.code, "NOT_OWNER");
assert.equal((await req("POST", `/contributions/${externo.id}/validate`, undefined, T)).body.code, "NOT_ASSOCIATED");
r = await req("POST", `/contributions/${mapa.id}/validate`, undefined, T); assert.equal(r.status, 200); assert.equal(r.body.contribution.status, "validada");
assert.equal((await req("POST", `/contributions/${mapa.id}/reject`, undefined, T)).body.code, "NOT_PENDING");
const proto = (await req("GET", "/me/contributions?status=pendiente", undefined, T)).body[0];
assert.equal((await req("POST", `/contributions/${proto.id}/reject`, undefined, T)).body.contribution.status, "rechazada");
// el proyecto sigue en borrador: no se muestra en el perfil público
assert.equal((await req("GET", `/users/${Bo.user.id}/contributions`, undefined, X.token)).body.length, 0);
await prisma.proyecto.update({ where: { id: BigInt(P.id) }, data: { estado: "Abierto" } });
r = await req("GET", `/users/${Bo.user.id}/contributions`, undefined, X.token);
assert.equal(r.body.length, 1); assert.equal(r.body[0].summary, "Commit a1b2c3d: Agrega mapa"); assert.equal(r.body[0].actorEmail, null);
ok("HU41: el perfil muestra solo las validadas y sin correo");

// desvincular conserva el historial
assert.equal((await req("DELETE", `/projects/${P.id}/tools/${gh.id}`, undefined, Bo.token)).status, 403);
assert.equal((await req("DELETE", `/projects/${P.id}/tools/${gh.id}`, undefined, T)).status, 204);
assert.equal((await req("POST", `/webhooks/github/${gh.id}`, push, undefined, firma(gh.webhook.secret, push))).status, 404);
assert.equal((await req("GET", "/me/contributions", undefined, T)).body.length, 5);
ok("desvincular apaga el webhook y conserva las contribuciones");

server.close(); await prisma.$disconnect();
console.log(`\n${n} comprobaciones OK`);
process.exit(0);
