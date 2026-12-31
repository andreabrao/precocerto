import { curitibaProducts, curitibaStores } from "@/lib/curitiba-data";
import type { GeoPoint } from "@/lib/geo";
import { HttpError, requirePlatformIdentity } from "@/lib/platform-auth";
import { getOrCreatePlatformAccount } from "@/db/platform";

const POINTS_PER_VERIFIED_LABEL = 15;
const CONSENSUS_WINDOW_MS = 48 * 60 * 60 * 1_000;
const MAX_DAILY_CONTRIBUTIONS = 20;

type ContributorRow = {
  id: string;
  displayName: string;
  pointBalance: number;
  verifiedContributions: number;
  submissionCount: number;
  createdAt: string;
};

type ContributionInput = {
  id: string;
  contributorId: string;
  storeId: string;
  storeName: string;
  productId: string;
  imageKey: string;
  imageContentType: string;
  imageHash: string;
  priceCents: number;
  location: GeoPoint;
};

function publicProfile(row: ContributorRow, position?: number) {
  return {
    displayName: row.displayName,
    pointBalance: row.pointBalance,
    verifiedContributions: row.verifiedContributions,
    submissionCount: row.submissionCount,
    position,
  };
}

const contributorColumns = "id, display_name AS displayName, point_balance AS pointBalance, verified_contributions AS verifiedContributions, submission_count AS submissionCount, created_at AS createdAt";

async function getContributorByUser(db: D1Database, userId: string) {
  return db.prepare(
    `SELECT ${contributorColumns} FROM contributors WHERE user_id = ? AND active = 1`,
  ).bind(userId).first<ContributorRow>();
}

/** Conta autenticada; o participante sempre vem da sessão, nunca de um id enviado. */
export async function requireCommunityUser(db: D1Database, request: Request) {
  const account = await getOrCreatePlatformAccount(db, await requirePlatformIdentity(request));
  return account.id;
}

export async function requireContributor(db: D1Database, request: Request) {
  const contributor = await getContributorByUser(db, await requireCommunityUser(db, request));
  if (!contributor) throw new HttpError(404, "Crie seu perfil na comunidade para continuar.");
  return contributor;
}

export async function createContributor(db: D1Database, userId: string, displayName: string) {
  await db.prepare(
    "INSERT OR IGNORE INTO contributors (id, user_id, display_name, point_balance, verified_contributions, submission_count, created_at, active) VALUES (?, ?, ?, 0, 0, 0, ?, 1)",
  ).bind(crypto.randomUUID(), userId, displayName, new Date().toISOString()).run();
  const contributor = await getContributorByUser(db, userId);
  if (!contributor) throw new HttpError(403, "Este perfil da comunidade está desativado.");
  return publicProfile(contributor);
}

export async function getLeaderboard(db: D1Database, currentContributorId?: string) {
  const result = await db.prepare(
    `SELECT ${contributorColumns} FROM contributors WHERE active = 1 AND user_id IS NOT NULL ORDER BY point_balance DESC, verified_contributions DESC, created_at ASC LIMIT 10`,
  ).all<ContributorRow>();
  return (result.results ?? []).map((row, index) => ({
    ...publicProfile(row, index + 1),
    isCurrent: row.id === currentContributorId,
  }));
}

export async function getCommunitySummary(db: D1Database, userId: string) {
  const profile = await getContributorByUser(db, userId);
  if (!profile) return { profile: null, leaderboard: await getLeaderboard(db), notifications: [], preferences: [] };
  const contributorId = profile.id;
  const [higher, notifications, preferences] = await db.batch([
    db.prepare(
      "SELECT COUNT(*) AS count FROM contributors WHERE active = 1 AND user_id IS NOT NULL AND (point_balance > ? OR (point_balance = ? AND verified_contributions > ?))",
    ).bind(profile.pointBalance, profile.pointBalance, profile.verifiedContributions),
    db.prepare(
      "SELECT id, type, title, body, created_at AS createdAt, read_at AS readAt FROM community_notifications WHERE contributor_id = ? ORDER BY created_at DESC LIMIT 6",
    ).bind(contributorId),
    db.prepare(
      "SELECT cpa.id, cpa.product_id AS productId, p.name AS productName, cpa.target_cents AS targetCents, cpa.active AS active FROM consumer_price_alerts cpa INNER JOIN products p ON p.id = cpa.product_id WHERE cpa.contributor_id = ? ORDER BY cpa.created_at DESC",
    ).bind(contributorId),
  ]);
  const higherCount = (higher.results?.[0] as { count?: number } | undefined)?.count ?? 0;
  return {
    profile: publicProfile(profile, Number(higherCount) + 1),
    leaderboard: await getLeaderboard(db, contributorId),
    notifications: notifications.results ?? [],
    preferences: preferences.results ?? [],
  };
}

export async function createCommunityContribution(db: D1Database, input: ContributionInput) {
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1_000).toISOString();
  const windowStart = new Date(now.getTime() - CONSENSUS_WINDOW_MS).toISOString();
  // Os limites ficam no próprio INSERT para que envios simultâneos não os contornem.
  const inserted = await db.prepare(
    `INSERT INTO community_contributions (id, contributor_id, store_id, store_name, product_id, image_key, image_content_type, image_hash, price_cents, latitude, longitude, submitted_at, status, points_awarded)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0
     WHERE (SELECT COUNT(*) FROM community_contributions WHERE contributor_id = ? AND submitted_at >= ?) < ?
       AND NOT EXISTS (SELECT 1 FROM community_contributions WHERE contributor_id = ? AND store_name = ? AND product_id = ? AND submitted_at >= ?)
       AND NOT EXISTS (SELECT 1 FROM community_contributions WHERE image_hash = ?)`,
  ).bind(
    input.id,
    input.contributorId,
    input.storeId,
    input.storeName,
    input.productId,
    input.imageKey,
    input.imageContentType,
    input.imageHash,
    input.priceCents,
    Math.round(input.location.latitude * 1_000_000),
    Math.round(input.location.longitude * 1_000_000),
    now.toISOString(),
    input.contributorId, dayAgo, MAX_DAILY_CONTRIBUTIONS,
    input.contributorId, input.storeName, input.productId, windowStart,
    input.imageHash,
  ).run();
  if (!inserted.meta.changes) {
    const [daily, photo] = await db.batch<{ count: number }>([
      db.prepare("SELECT COUNT(*) AS count FROM community_contributions WHERE contributor_id = ? AND submitted_at >= ?").bind(input.contributorId, dayAgo),
      db.prepare("SELECT COUNT(*) AS count FROM community_contributions WHERE image_hash = ?").bind(input.imageHash),
    ]);
    if ((daily.results[0]?.count ?? 0) >= MAX_DAILY_CONTRIBUTIONS) throw new HttpError(429, "Você atingiu o limite de etiquetas por dia. Tente novamente amanhã.");
    if (photo.results[0]?.count) throw new HttpError(409, "Esta foto já foi enviada. Fotografe a etiqueta na loja.");
    throw new HttpError(409, "Você já enviou este produto deste mercado nas últimas 48 horas.");
  }
  await db.prepare("UPDATE contributors SET submission_count = submission_count + 1 WHERE id = ?").bind(input.contributorId).run();

  const verifiedContributionIds = await verifyMatchingContributions(db, input.storeName, input.productId, input.priceCents, now);
  const currentVerified = verifiedContributionIds.includes(input.id);
  return {
    id: input.id,
    status: currentVerified ? "verified" : "pending",
    pointsAwarded: currentVerified ? POINTS_PER_VERIFIED_LABEL : 0,
    awaiting: currentVerified ? undefined : "Uma segunda contribuição compatível confirma esta etiqueta.",
  };
}

async function verifyMatchingContributions(
  db: D1Database,
  storeName: string,
  productId: string,
  priceCents: number,
  now: Date,
) {
  const minimumSubmittedAt = new Date(now.getTime() - CONSENSUS_WINDOW_MS).toISOString();
  const result = await db.prepare(
    "SELECT cc.id, cc.contributor_id AS contributorId FROM community_contributions cc INNER JOIN contributors c ON c.id = cc.contributor_id WHERE cc.store_name = ? AND cc.product_id = ? AND cc.price_cents = ? AND cc.status = 'pending' AND cc.submitted_at >= ? AND c.active = 1 AND c.user_id IS NOT NULL ORDER BY cc.submitted_at ASC",
  ).bind(storeName, productId, priceCents, minimumSubmittedAt).all<{ id: string; contributorId: string }>();
  const pending = result.results ?? [];
  if (new Set(pending.map((contribution) => contribution.contributorId)).size < 2) return [] as string[];

  const verifiedIds: string[] = [];
  for (const contribution of pending) {
    const updated = await db.prepare(
      "UPDATE community_contributions SET status = 'verified', points_awarded = ? WHERE id = ? AND status = 'pending'",
    ).bind(POINTS_PER_VERIFIED_LABEL, contribution.id).run();
    if ((updated.meta.changes ?? 0) === 0) continue;
    const notificationId = crypto.randomUUID();
    await db.batch([
      db.prepare(
        "UPDATE contributors SET point_balance = point_balance + ?, verified_contributions = verified_contributions + 1 WHERE id = ?",
      ).bind(POINTS_PER_VERIFIED_LABEL, contribution.contributorId),
      db.prepare(
        "INSERT OR IGNORE INTO community_notifications (id, contributor_id, type, title, body, dedupe_key, created_at, read_at) VALUES (?, ?, 'verification', 'Etiqueta validada', ?, ?, ?, NULL)",
      ).bind(
        notificationId,
        contribution.contributorId,
        `Você recebeu ${POINTS_PER_VERIFIED_LABEL} pontos porque outra pessoa confirmou o mesmo preço.`,
        `verified:${contribution.id}`,
        now.toISOString(),
      ),
    ]);
    verifiedIds.push(contribution.id);
  }
  return verifiedIds;
}

export async function savePriceAlertPreference(
  db: D1Database,
  contributorId: string,
  productId: string,
  targetCents: number,
) {
  await db.prepare(
    "INSERT INTO consumer_price_alerts (id, contributor_id, product_id, target_cents, active, created_at) VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT(contributor_id, product_id) DO UPDATE SET target_cents = excluded.target_cents, active = 1",
  ).bind(crypto.randomUUID(), contributorId, productId, targetCents, new Date().toISOString()).run();
}

export async function markCommunityNotificationsRead(db: D1Database, contributorId: string) {
  await db.prepare(
    "UPDATE community_notifications SET read_at = ? WHERE contributor_id = ? AND read_at IS NULL",
  ).bind(new Date().toISOString(), contributorId).run();
}

export async function notifyPriceAlertSubscribers(
  db: D1Database,
  input: { storeId: string; productId: string; priceCents: number; expiresAt: string },
) {
  const result = await db.prepare(
    "SELECT contributor_id AS contributorId FROM consumer_price_alerts WHERE product_id = ? AND active = 1 AND target_cents >= ?",
  ).bind(input.productId, input.priceCents).all<{ contributorId: string }>();
  const product = curitibaProducts.find((item) => item.id === input.productId);
  const store = curitibaStores.find((item) => item.id === input.storeId);
  const dedupeKey = `price:${input.productId}:${input.storeId}:${input.priceCents}:${input.expiresAt.slice(0, 10)}`;
  const now = new Date().toISOString();
  const statements = (result.results ?? []).map((subscriber) => db.prepare(
    "INSERT OR IGNORE INTO community_notifications (id, contributor_id, type, title, body, dedupe_key, created_at, read_at) VALUES (?, ?, 'price_alert', ?, ?, ?, ?, NULL)",
  ).bind(
    crypto.randomUUID(),
    subscriber.contributorId,
    "Preço no alvo",
    `${product?.name ?? "Um produto monitorado"} atingiu seu preço no ${store?.name ?? "mercado monitorado"}.`,
    dedupeKey,
    now,
  ));
  if (statements.length > 0) await db.batch(statements);
  return statements.length;
}
