// Exercita o Worker compilado com D1 e R2 locais. Supabase e Mercado Pago são
// simulados: nenhuma chamada sai da máquina.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const SUPABASE = "https://supabase.test";
const ADMIN_ID = "00000000-0000-4000-8000-0000000000ad";
const payments = new Map();
let mercadoPagoDown = false;
let mf;
let db;
let photoCount = 0;

// O token de teste é "<id>|<email>".
async function outboundService(request) {
  const url = new URL(request.url);
  if (url.origin === SUPABASE) {
    const [id, email] = (request.headers.get("authorization") ?? "").replace("Bearer ", "").split("|");
    return email ? Response.json({ id, email }) : Response.json({ msg: "invalid" }, { status: 401 });
  }
  if (url.origin === "https://api.mercadopago.com") {
    if (mercadoPagoDown) return new Response("down", { status: 503 });
    const payment = payments.get(url.pathname.split("/").pop());
    return payment ? Response.json(payment) : new Response("{}", { status: 404 });
  }
  return new Response("blocked", { status: 502 });
}

function createWorker() {
  const root = fileURLToPath(new URL("../dist/server/", import.meta.url));
  return new Miniflare({
    rootPath: root,
    modulesRoot: root,
    modules: [
      "index.js",
      ...readdirSync(root, { recursive: true }).filter((file) => file.endsWith(".js") && file !== "index.js"),
    ].map((file) => ({ type: "ESModule", path: join(root, file) })),
    compatibilityDate: "2026-05-01",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["CONTRIBUTION_IMAGES"],
    bindings: {
      SUPABASE_URL: SUPABASE,
      SUPABASE_ANON_KEY: "anon",
      MERCADO_PAGO_ACCESS_TOKEN: "token",
      ADMIN_BOOTSTRAP_USER_ID: ADMIN_ID,
      ADMIN_BOOTSTRAP_EMAIL: "admin@example.com",
    },
    outboundService,
  });
}

before(async () => {
  mf = createWorker();
  db = await mf.getD1Database("DB");
  assert.equal((await api("/api/platform/plans")).status, 200);
});

after(() => mf.dispose());

beforeEach(async () => {
  mercadoPagoDown = false;
  payments.clear();
  await db.batch([
    "DELETE FROM price_observations WHERE price_condition <> 'demo'",
    "DELETE FROM community_notifications",
    "DELETE FROM consumer_price_alerts",
    "DELETE FROM community_contributions",
    "DELETE FROM contributors",
    "DELETE FROM retailer_subscriptions",
    "DELETE FROM platform_users",
  ].map((sql) => db.prepare(sql)));
});

async function api(path, { user, body, form } = {}) {
  // O Miniflare não reconhece o FormData do Node; envia-se o corpo já serializado.
  const encoded = form && new Response(form);
  const response = await mf.dispatchFetch(`http://localhost${path}`, {
    method: body || form ? "POST" : "GET",
    headers: {
      ...(user ? { authorization: `Bearer ${user}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      ...(encoded ? { "content-type": encoded.headers.get("content-type") } : {}),
    },
    body: encoded ? await encoded.arrayBuffer() : (body ? JSON.stringify(body) : undefined),
  });
  return { status: response.status, data: await response.json() };
}

const user = (name) => `user-${name}|${name}@example.com`;
const fromNow = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();

async function joinCommunity(name) {
  const result = await api("/api/community/contributors", { user: user(name), body: { displayName: name } });
  assert.equal(result.status, 201);
  return user(name);
}

function label(token, { photo = `foto-${++photoCount}`, priceCents = 1899, productId = "cafe-melitta-500g", extra = {} } = {}) {
  const form = new FormData();
  const fields = { storeId: "muffato-portao", productId, priceCents, latitude: -25.47, longitude: -49.29, locationConsent: true, ...extra };
  for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
  form.append("photo", new File([photo], "etiqueta.jpg", { type: "image/jpeg" }));
  return api("/api/community/contributions", { user: token, form });
}

async function addPrice(storeId, productId, priceCents) {
  await db.prepare("INSERT OR IGNORE INTO products VALUES (?, NULL, 'Linguiça toscana', 'Frimesa', 'Carnes', 'kg', ?, 1)").bind(productId, priceCents).run();
  await db.prepare("INSERT INTO price_observations VALUES (?, ?, ?, NULL, ?, 'flyer_ai_reviewed', ?, ?, 90)")
    .bind(crypto.randomUUID(), storeId, productId, priceCents, fromNow(-1), fromNow(24)).run();
}

test("preços de demonstração são identificados e não vencem em 24 horas", async () => {
  const { data } = await api("/api/comparison");
  assert.equal(data.stores.length, 3);
  assert.ok(data.stores.every((store) => store.isDemo && store.itemCount === 3 && store.confidence === 0));
  const { results } = await db.prepare("SELECT MIN(expires_at) AS expiresAt FROM price_observations WHERE price_condition = 'demo'").all();
  assert.ok(results[0].expiresAt > fromNow(24 * 365));
  assert.equal((await api("/api/pricing/radar")).data.isDemo, true);
  assert.ok((await api("/api/catalog")).data.products.every((product) => product.isDemo));
  assert.ok((await api("/api/store-offers?store=muffato-portao")).data.offers.every((offer) => offer.isDemo));
});

test("um preço real válido retira todos os exemplos da cidade", async () => {
  await addPrice("condor-agua-verde", "cafe-melitta-500g", 2100);
  const { data } = await api("/api/comparison");
  assert.deepEqual(data.stores.map((store) => [store.id, store.totalCents, store.isDemo]), [["condor-agua-verde", 2100, false]]);
  assert.deepEqual((await api("/api/catalog")).data.products.map((product) => [product.id, product.isDemo]), [["cafe-melitta-500g", false]]);
  assert.equal((await api("/api/store-offers?store=muffato-portao")).data.offers.length, 0);
  assert.equal((await api("/api/pricing/radar")).data.isDemo, false);
});

test("oferta publicada com SKU canônico entra na cesta", async () => {
  const sku = "sku-frimesa-linguica-toscana-kg";
  await addPrice("condor-agua-verde", sku, 1590);
  const { data } = await api(`/api/comparison?basket=${sku}`);
  assert.equal(data.stores[0].totalCents, 1590);
  assert.equal(data.stores[0].coverage, 100);
});

test("a comunidade exige login e não expõe identificadores", async () => {
  for (const [path, options] of [
    ["/api/community/summary", {}],
    ["/api/community/contributors", { body: { displayName: "Anon" } }],
    ["/api/community/alerts/read", { body: {} }],
    ["/api/community/alerts/preferences", { body: { productId: "cafe-melitta-500g", targetCents: 1 } }],
  ]) assert.equal((await api(path, options)).status, 401, path);
  assert.equal((await label(undefined)).status, 401);
  assert.equal((await api("/api/community/summary", { user: "invalido" })).status, 401);

  const ana = await joinCommunity("ana");
  await joinCommunity("bia");
  const { data } = await api("/api/community/leaderboard");
  assert.equal(data.leaderboard.length, 2);
  assert.ok(data.leaderboard.every((entry) => !("id" in entry)));
  const summary = (await api("/api/community/summary", { user: ana })).data;
  assert.equal(summary.profile.displayName, "ana");
  assert.ok(!("id" in summary.profile));
  assert.deepEqual(summary.leaderboard.map((entry) => entry.isCurrent), [true, false]);
});

test("um id de participante enviado pelo cliente é ignorado", async () => {
  await joinCommunity("ana");
  const bia = await joinCommunity("bia");
  const { id } = await db.prepare("SELECT id FROM contributors WHERE display_name = 'ana'").first();
  assert.equal((await label(bia, { extra: { contributorId: id } })).status, 201);
  const { results } = await db.prepare("SELECT display_name AS name, submission_count AS total FROM contributors ORDER BY name").all();
  assert.deepEqual(results.map((row) => [row.name, row.total]), [["ana", 0], ["bia", 1]]);
});

test("uma conta tem um só perfil e não valida a própria etiqueta", async () => {
  const ana = await joinCommunity("ana");
  await api("/api/community/contributors", { user: ana, body: { displayName: "outra" } });
  assert.equal((await db.prepare("SELECT COUNT(*) AS total FROM contributors").first()).total, 1);
  assert.equal((await label(ana)).data.contribution.status, "pending");
  assert.equal((await label(ana)).status, 409);
});

test("a mesma foto é recusada; fotos diferentes de duas contas validam", async () => {
  const [ana, bia] = [await joinCommunity("ana"), await joinCommunity("bia")];
  assert.equal((await label(ana, { photo: "igual" })).status, 201);
  assert.equal((await label(bia, { photo: "igual" })).status, 409);
  const confirmed = await label(bia);
  assert.deepEqual([confirmed.data.contribution.status, confirmed.data.contribution.pointsAwarded], ["verified", 15]);
  const { results } = await db.prepare("SELECT point_balance AS points FROM contributors").all();
  assert.deepEqual(results.map((row) => row.points), [15, 15]);
});

test("o limite diário de etiquetas vale mesmo com envios simultâneos", async () => {
  const ana = await joinCommunity("ana");
  const { id } = await db.prepare("SELECT id FROM contributors").first();
  await db.batch(Array.from({ length: 18 }, (_, index) => db.prepare(
    "INSERT INTO community_contributions (id, contributor_id, store_id, store_name, product_id, image_key, image_content_type, price_cents, latitude, longitude, submitted_at) VALUES (?, ?, 'muffato-portao', ?, 'cafe-melitta-500g', 'k', 'image/jpeg', 1, 0, 0, ?)",
  ).bind(`c${index}`, id, `Mercado ${index}`, fromNow(-1))));
  const products = ["cafe-melitta-500g", "arroz-parboilizado-5kg", "leite-integral-1l", "banana-caturra-kg"];
  const statuses = (await Promise.all(products.map((productId) => label(ana, { productId })))).map((result) => result.status).sort();
  assert.deepEqual(statuses, [201, 201, 429, 429]);
});

test("só o id configurado vira administrador, nunca o e-mail", async () => {
  const intruder = await api("/api/platform/me", { user: "intruso|admin@example.com" });
  assert.equal(intruder.data.account.role, "customer");
  assert.equal((await api("/api/platform/me", { user: `${ADMIN_ID}|dono@example.com` })).data.account.role, "admin");
});

async function subscribe(id, { planId = "varejista-inicial" } = {}) {
  await db.prepare("INSERT OR IGNORE INTO platform_users VALUES ('user-loja', 'loja@example.com', NULL, 'retailer', 'muffato-portao', 1, ?, ?)").bind(fromNow(0), fromNow(0)).run();
  await db.prepare("INSERT INTO retailer_subscriptions (id, retailer_user_id, plan_id, status, created_at, updated_at) VALUES (?, 'user-loja', ?, 'pending', ?, ?)").bind(id, planId, fromNow(0), fromNow(0)).run();
}
const notify = (id) => api("/api/platform/billing/webhook", { body: { type: "payment", data: { id } } });
const subscription = (id) => db.prepare("SELECT status, current_period_end AS periodEnd FROM retailer_subscriptions WHERE id = ?").bind(id).first();
const dashboard = async () => (await api("/api/platform/retailer/dashboard", { user: user("loja") })).data;

test("um pagamento libera um mês, e repetir o aviso não alonga o período", async () => {
  await subscribe("s1");
  payments.set("p1", { status: "approved", external_reference: "s1", date_approved: "2099-01-31T10:00:00.000-03:00" });
  await notify("p1");
  assert.deepEqual(await subscription("s1"), { status: "active", periodEnd: "2099-02-28T13:00:00.000Z" });
  await notify("p1");
  assert.equal((await subscription("s1")).periodEnd, "2099-02-28T13:00:00.000Z");

  // Renovação antecipada continua do fim do período pago.
  await subscribe("s2");
  payments.set("p2", { status: "approved", external_reference: "s2", date_approved: "2099-02-10T10:00:00.000Z" });
  await notify("p2");
  assert.equal((await subscription("s2")).periodEnd, "2099-03-28T13:00:00.000Z");
});

test("a assinatura vencida deixa de liberar o plano", async () => {
  await subscribe("s1");
  payments.set("p1", { status: "approved", external_reference: "s1", date_approved: fromNow(-1) });
  await notify("p1");
  const active = await dashboard();
  assert.equal(active.subscription.planId, "varejista-inicial");
  assert.equal(active.offers.length, 0, "exemplos não contam como ofertas da loja");
  await db.prepare("UPDATE retailer_subscriptions SET current_period_end = ?").bind(fromNow(-1)).run();
  assert.equal((await dashboard()).subscription, null);
});

test("recusa de outra tentativa não cancela; estorno do pagamento cancela", async () => {
  await subscribe("s1");
  payments.set("p1", { status: "approved", external_reference: "s1", date_approved: fromNow(0) });
  payments.set("p2", { status: "rejected", external_reference: "s1" });
  await notify("p1");
  await notify("p2");
  assert.equal((await subscription("s1")).status, "active");
  payments.set("p1", { status: "refunded", external_reference: "s1" });
  await notify("p1");
  assert.equal((await subscription("s1")).status, "cancelled");
});

test("falha do Mercado Pago devolve erro para que o aviso seja reenviado", async () => {
  await subscribe("s1");
  payments.set("p1", { status: "approved", external_reference: "s1", date_approved: fromNow(0) });
  mercadoPagoDown = true;
  assert.equal((await notify("p1")).status, 500);
  mercadoPagoDown = false;
  assert.equal((await notify("p1")).status, 200);
  assert.equal((await subscription("s1")).status, "active");
  assert.equal((await notify("inexistente")).status, 200);
});

test("bases do piloto antigo são atualizadas sem perder dados", async () => {
  const legacy = createWorker();
  try {
    const old = await legacy.getD1Database("DB");
    await old.batch([
      "CREATE TABLE stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, neighborhood TEXT NOT NULL, latitude INTEGER, longitude INTEGER, active INTEGER NOT NULL DEFAULT 1)",
      "CREATE TABLE products (id TEXT PRIMARY KEY, gtin TEXT, name TEXT NOT NULL, brand TEXT NOT NULL, category TEXT NOT NULL, measure TEXT NOT NULL, list_price_cents INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1)",
      "CREATE TABLE price_observations (id TEXT PRIMARY KEY, store_id TEXT NOT NULL, product_id TEXT NOT NULL, artifact_id TEXT, price_cents INTEGER NOT NULL, price_condition TEXT NOT NULL DEFAULT 'regular', observed_at TEXT NOT NULL, expires_at TEXT NOT NULL, confidence INTEGER NOT NULL)",
      "INSERT INTO price_observations VALUES ('seed-muffato-portao-cafe-melitta-500g', 'muffato-portao', 'cafe-melitta-500g', NULL, 1899, 'regular', '2026-08-01T00:00:00.000Z', '2026-08-02T00:00:00.000Z', 100)",
      "CREATE TABLE contributors (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, point_balance INTEGER NOT NULL DEFAULT 0, verified_contributions INTEGER NOT NULL DEFAULT 0, submission_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1)",
      "INSERT INTO contributors VALUES ('antigo', 'Antigo', 90, 6, 6, '2026-08-01T00:00:00.000Z', 1)",
      "CREATE TABLE retailer_subscriptions (id TEXT PRIMARY KEY, retailer_user_id TEXT NOT NULL, plan_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', provider TEXT NOT NULL DEFAULT 'mercado_pago', provider_reference TEXT, current_period_end TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
      "INSERT INTO retailer_subscriptions VALUES ('s', 'u', 'varejista-inicial', 'active', 'mercado_pago', NULL, NULL, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z')",
      "INSERT INTO retailer_subscriptions VALUES ('rede', 'u', 'varejista-rede', 'active', 'manual', NULL, NULL, '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z')",
    ].map((sql) => old.prepare(sql)));
    const response = await legacy.dispatchFetch("http://localhost/api/community/leaderboard");
    assert.deepEqual(await response.json(), { leaderboard: [] });
    assert.equal((await old.prepare("SELECT point_balance AS points FROM contributors").first()).points, 90);
    assert.equal((await old.prepare("SELECT price_condition AS origin FROM price_observations WHERE id = 'seed-muffato-portao-cafe-melitta-500g'").first()).origin, "demo");
    const { results } = await old.prepare("SELECT id, current_period_end AS periodEnd FROM retailer_subscriptions ORDER BY id").all();
    assert.deepEqual(results, [{ id: "rede", periodEnd: null }, { id: "s", periodEnd: "2026-09-01T00:00:00.000Z" }]);
  } finally {
    await legacy.dispose();
  }
});
