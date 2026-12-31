import {
  DEFAULT_RADIUS_KM,
  MAX_RADIUS_KM,
  MIN_RADIUS_KM,
  distanceInKm,
  getPilotCoverageForPoint,
  isWithinPilotCoverage,
  type GeoPoint,
} from "@/lib/geo";
import { curitibaProducts, curitibaStores } from "@/lib/curitiba-data";
import { comparableProductId, comparableProductMetadata, sourceProductIdsFor } from "@/lib/comparison-products";

type LatestPriceRow = {
  storeId: string;
  storeName: string;
  storeCity: string;
  neighborhood: string;
  storeLatitude: number | null;
  storeLongitude: number | null;
  productId: string;
  productName: string;
  brand: string;
  category: string;
  measure: string;
  listPriceCents: number;
  priceCents: number;
  artifactId: string | null;
  observedAt: string;
  expiresAt: string;
  confidence: number;
  isDemo: number;
};

type ActiveStoreOfferRow = {
  storeId: string;
  storeName: string;
  storeCity: string;
  neighborhood: string;
  storeLatitude: number | null;
  storeLongitude: number | null;
  activeOfferCount: number;
  latestAt: string;
  confidence: number;
  isDemo: number;
};

export type ComparisonSearch = {
  location?: GeoPoint;
  radiusKm?: number;
  sortBy?: "price" | "distance";
};

export type ImportSourceType = "official_flyer" | "authorized_feed" | "manual_review";

const distanceByStoreId: Record<string, number> = {
  "muffato-portao": 1.4,
  "condor-agua-verde": 2.1,
  "festval-batel": 2.7,
};

// Exemplos nunca se misturam a preços reais: basta uma fonte real válida na
// cidade para que eles deixem de aparecer nela. Consome dois binds de data.
const DEMO_GUARD = `(po.price_condition <> 'demo' OR NOT EXISTS (
        SELECT 1
        FROM price_observations sourced
        INNER JOIN stores sourced_store ON sourced_store.id = sourced.store_id
        WHERE sourced_store.city = s.city
          AND sourced_store.active = 1
          AND sourced.price_condition <> 'demo'
          AND sourced.expires_at > ?
          AND sourced.observed_at <= ?
      ))`;

async function getLatestRows(db: D1Database, productIds: string[]) {
  if (productIds.length === 0) return [] as LatestPriceRow[];
  const placeholders = productIds.map(() => "?").join(", ");
  const query = `
    SELECT
      s.id AS storeId, s.name AS storeName, s.city AS storeCity, s.neighborhood AS neighborhood,
      s.latitude AS storeLatitude, s.longitude AS storeLongitude,
      p.id AS productId, p.name AS productName, p.category AS category,
      p.brand AS brand,
      p.measure AS measure, p.list_price_cents AS listPriceCents,
      po.price_cents AS priceCents, po.observed_at AS observedAt,
      po.artifact_id AS artifactId,
      po.expires_at AS expiresAt, po.confidence AS confidence,
      po.price_condition = 'demo' AS isDemo
    FROM price_observations po
    INNER JOIN stores s ON s.id = po.store_id
    INNER JOIN products p ON p.id = po.product_id
    WHERE po.product_id IN (${placeholders})
      AND po.expires_at > ?
      AND po.observed_at <= ?
      AND po.observed_at = (
        SELECT MAX(latest.observed_at)
        FROM price_observations latest
        WHERE latest.store_id = po.store_id
          AND latest.product_id = po.product_id
          AND latest.expires_at > ?
          AND latest.observed_at <= ?
      )
      AND ${DEMO_GUARD}
    ORDER BY s.name, p.name
  `;
  const now = new Date().toISOString();
  const result = await db.prepare(query).bind(...productIds, now, now, now, now, now, now).all<LatestPriceRow>();
  return result.results ?? [];
}

async function getLatestCatalogRows(db: D1Database) {
  const query = `
    SELECT
      s.id AS storeId, s.name AS storeName, s.city AS storeCity, s.neighborhood AS neighborhood,
      s.latitude AS storeLatitude, s.longitude AS storeLongitude,
      p.id AS productId, p.name AS productName, p.category AS category, p.brand AS brand,
      p.measure AS measure, p.list_price_cents AS listPriceCents,
      po.price_cents AS priceCents, po.artifact_id AS artifactId, po.observed_at AS observedAt,
      po.expires_at AS expiresAt, po.confidence AS confidence,
      po.price_condition = 'demo' AS isDemo
    FROM price_observations po
    INNER JOIN stores s ON s.id = po.store_id
    INNER JOIN products p ON p.id = po.product_id
    WHERE s.active = 1
      AND p.active = 1
      AND po.expires_at > ?
      AND po.observed_at <= ?
      AND po.observed_at = (
        SELECT MAX(latest.observed_at)
        FROM price_observations latest
        WHERE latest.store_id = po.store_id
          AND latest.product_id = po.product_id
          AND latest.expires_at > ?
          AND latest.observed_at <= ?
      )
      AND ${DEMO_GUARD}
    ORDER BY p.category, p.name, s.name
  `;
  const now = new Date().toISOString();
  const result = await db.prepare(query).bind(now, now, now, now, now, now).all<LatestPriceRow>();
  return result.results ?? [];
}

async function getKnownProductIds(db: D1Database, productIds: string[]) {
  if (productIds.length === 0) return new Set<string>();
  const placeholders = productIds.map(() => "?").join(", ");
  const result = await db.prepare(`SELECT id FROM products WHERE active = 1 AND id IN (${placeholders})`).bind(...productIds).all<{ id: string }>();
  return new Set((result.results ?? []).map((row) => row.id));
}

async function getActiveStoreOffers(db: D1Database, city?: string) {
  const cityCondition = city ? "AND s.city = ?" : "";
  const query = `
    SELECT
      s.id AS storeId, s.name AS storeName, s.city AS storeCity,
      s.neighborhood AS neighborhood, s.latitude AS storeLatitude,
      s.longitude AS storeLongitude, COUNT(po.id) AS activeOfferCount,
      MAX(po.observed_at) AS latestAt, ROUND(AVG(po.confidence)) AS confidence,
      MAX(po.price_condition = 'demo') AS isDemo
    FROM stores s
    INNER JOIN price_observations po ON po.store_id = s.id
    WHERE s.active = 1
      AND po.expires_at > ?
      AND po.observed_at <= ?
      AND ${DEMO_GUARD}
      ${cityCondition}
    GROUP BY s.id, s.name, s.city, s.neighborhood, s.latitude, s.longitude
    ORDER BY s.name
  `;
  const now = new Date().toISOString();
  const result = await db.prepare(query).bind(now, now, now, now, ...(city ? [city] : [])).all<ActiveStoreOfferRow>();
  return result.results ?? [];
}

function pointFromStore(row: Pick<LatestPriceRow, "storeLatitude" | "storeLongitude">): GeoPoint | undefined {
  if (row.storeLatitude === null || row.storeLongitude === null) return undefined;
  const point = {
    latitude: row.storeLatitude / 1_000_000,
    longitude: row.storeLongitude / 1_000_000,
  };
  return isWithinPilotCoverage(point) ? point : undefined;
}

function normalizeSearch(search: ComparisonSearch) {
  const location = search.location && isWithinPilotCoverage(search.location) ? search.location : undefined;
  const requestedRadius = search.radiusKm ?? DEFAULT_RADIUS_KM;
  const radiusKm = Math.min(MAX_RADIUS_KM, Math.max(MIN_RADIUS_KM, requestedRadius));
  return {
    location,
    coverage: location ? getPilotCoverageForPoint(location) : undefined,
    radiusKm,
    sortBy: search.sortBy === "distance" ? "distance" as const : "price" as const,
  };
}

export async function getComparison(db: D1Database, requestedIds: string[], search: ComparisonSearch = {}) {
  const requestedProductIds = requestedIds.length > 0
    ? [...new Set(requestedIds)].slice(0, 20)
    : curitibaProducts.slice(0, 3).map((product) => product.id);
  const sourceProductIds = [...new Set(requestedProductIds.flatMap(sourceProductIdsFor))];
  const knownSourceProductIds = await getKnownProductIds(db, sourceProductIds);
  const productIds = requestedProductIds.filter((productId) => sourceProductIdsFor(productId).some((sourceId) => knownSourceProductIds.has(sourceId)));
  const normalizedSearch = normalizeSearch(search);
  const [rows, activeStoreOffers] = await Promise.all([
    getLatestRows(db, [...knownSourceProductIds]),
    getActiveStoreOffers(db, normalizedSearch.coverage?.city),
  ]);
  const stores = new Map<string, {
    id: string;
    name: string;
    city: string;
    neighborhood: string;
    point?: GeoPoint;
    itemCount: number;
    activeOfferCount: number;
    totalCents: number;
    latestAt: string;
    confidenceSum: number;
    activeConfidence: number;
    isDemo: boolean;
    matchedItems: Map<string, { productId: string; priceCents: number; observedAt: string }>;
  }>();

  for (const row of activeStoreOffers) {
    stores.set(row.storeId, {
      id: row.storeId,
      name: row.storeName,
      city: row.storeCity,
      neighborhood: row.neighborhood,
      point: pointFromStore(row),
      itemCount: 0,
      activeOfferCount: row.activeOfferCount,
      totalCents: 0,
      latestAt: row.latestAt,
      confidenceSum: 0,
      activeConfidence: row.confidence,
      isDemo: Boolean(row.isDemo),
      matchedItems: new Map(),
    });
  }

  for (const row of rows) {
    const current = stores.get(row.storeId) ?? {
      id: row.storeId,
      name: row.storeName,
      city: row.storeCity,
      neighborhood: row.neighborhood,
      point: pointFromStore(row),
      itemCount: 0,
      activeOfferCount: 0,
      totalCents: 0,
      latestAt: row.observedAt,
      confidenceSum: 0,
      activeConfidence: row.confidence,
      isDemo: Boolean(row.isDemo),
      matchedItems: new Map(),
    };
    const comparisonProductId = comparableProductId(row.productId);
    const existingItem = current.matchedItems.get(comparisonProductId);
    if (!existingItem) {
      current.itemCount += 1;
      current.totalCents += row.priceCents;
      current.matchedItems.set(comparisonProductId, { productId: comparisonProductId, priceCents: row.priceCents, observedAt: row.observedAt });
    } else if (row.observedAt > existingItem.observedAt) {
      current.totalCents += row.priceCents - existingItem.priceCents;
      current.matchedItems.set(comparisonProductId, { productId: comparisonProductId, priceCents: row.priceCents, observedAt: row.observedAt });
    }
    current.latestAt = current.latestAt > row.observedAt ? current.latestAt : row.observedAt;
    current.confidenceSum += row.confidence;
    stores.set(row.storeId, current);
  }

  const rankedStores = [...stores.values()]
    .filter((store) => store.activeOfferCount > 0 && (!normalizedSearch.coverage || store.city === normalizedSearch.coverage.city))
    .map((store) => {
      const calculatedDistance = normalizedSearch.location && store.point
        ? distanceInKm(normalizedSearch.location, store.point)
        : distanceByStoreId[store.id] ?? 0;
      return {
        ...store,
        distanceKm: Math.round(calculatedDistance * 10) / 10,
        coverage: productIds.length === 0 ? 0 : Math.round((store.itemCount / productIds.length) * 100),
        confidence: store.itemCount === 0 ? store.activeConfidence : Math.round(store.confidenceSum / store.itemCount),
      };
    })
    .filter((store) => !normalizedSearch.location || store.distanceKm <= normalizedSearch.radiusKm)
    .sort((left, right) => {
      const leftCompleteBasket = left.itemCount === productIds.length;
      const rightCompleteBasket = right.itemCount === productIds.length;
      if (leftCompleteBasket !== rightCompleteBasket) return leftCompleteBasket ? -1 : 1;
      if (!leftCompleteBasket && left.itemCount !== right.itemCount) return right.itemCount - left.itemCount;
      const leftHasBasketItems = left.itemCount > 0;
      const rightHasBasketItems = right.itemCount > 0;
      if (leftHasBasketItems !== rightHasBasketItems) return leftHasBasketItems ? -1 : 1;
      if (normalizedSearch.sortBy === "distance") return left.distanceKm - right.distanceKm || right.activeOfferCount - left.activeOfferCount;
      if (!leftHasBasketItems) return right.activeOfferCount - left.activeOfferCount || left.distanceKm - right.distanceKm;
      return left.totalCents - right.totalCents || left.distanceKm - right.distanceKm;
    })
    .map((store) => ({
      id: store.id,
      name: store.name,
      city: store.city,
      neighborhood: store.neighborhood,
      itemCount: store.itemCount,
      activeOfferCount: store.activeOfferCount,
      totalCents: store.totalCents,
      matchedItems: [...store.matchedItems.values()]
        .map(({ productId, priceCents }) => ({ productId, priceCents }))
        .sort((left, right) => left.productId.localeCompare(right.productId)),
      latestAt: store.latestAt,
      distanceKm: store.distanceKm,
      coverage: store.coverage,
      confidence: store.confidence,
      isDemo: store.isDemo,
    }));

  return {
    city: normalizedSearch.coverage?.city ?? "Curitiba",
    requestedProductIds: productIds,
    search: {
      radiusKm: normalizedSearch.radiusKm,
      sortBy: normalizedSearch.sortBy,
      locationProvided: Boolean(normalizedSearch.location),
      coverageCity: normalizedSearch.coverage?.city ?? "Curitiba",
    },
    stores: rankedStores,
    generatedAt: new Date().toISOString(),
  };
}

export async function getComparisonCatalog(db: D1Database, search: ComparisonSearch = {}) {
  const normalizedSearch = normalizeSearch(search);
  const rows = await getLatestCatalogRows(db);
  const catalog = new Map<string, {
    id: string;
    name: string;
    brand: string;
    category: string;
    measure: string;
    pricesByStore: Map<string, { priceCents: number; observedAt: string; storeName: string; isDemo: boolean }>;
  }>();

  for (const row of rows) {
    if (normalizedSearch.coverage && row.storeCity !== normalizedSearch.coverage.city) continue;
    const point = pointFromStore(row);
    if (normalizedSearch.location && (!point || distanceInKm(normalizedSearch.location, point) > normalizedSearch.radiusKm)) continue;
    const product = comparableProductMetadata(row.productId, {
      name: row.productName,
      brand: row.brand,
      category: row.category,
      measure: row.measure,
    });
    const current = catalog.get(product.id) ?? { ...product, pricesByStore: new Map() };
    const existing = current.pricesByStore.get(row.storeId);
    if (!existing || row.observedAt > existing.observedAt) {
      current.pricesByStore.set(row.storeId, { priceCents: row.priceCents, observedAt: row.observedAt, storeName: row.storeName, isDemo: Boolean(row.isDemo) });
    }
    catalog.set(product.id, current);
  }

  const products = [...catalog.values()]
    .map((product) => {
      const prices = [...product.pricesByStore.values()]
        .sort((left, right) => left.priceCents - right.priceCents || left.storeName.localeCompare(right.storeName, "pt-BR"));
      const bestOffer = prices[0];
      return {
        id: product.id,
        name: product.name,
        brand: product.brand,
        category: product.category,
        measure: product.measure,
        bestPriceCents: bestOffer.priceCents,
        bestStoreName: bestOffer.storeName,
        availableStoreCount: product.pricesByStore.size,
        isDemo: bestOffer.isDemo,
      };
    })
    .sort((left, right) => left.category.localeCompare(right.category, "pt-BR") || left.name.localeCompare(right.name, "pt-BR"));

  return {
    city: normalizedSearch.coverage?.city ?? "Curitiba",
    search: {
      radiusKm: normalizedSearch.radiusKm,
      locationProvided: Boolean(normalizedSearch.location),
      coverageCity: normalizedSearch.coverage?.city ?? "Curitiba",
    },
    products,
    generatedAt: new Date().toISOString(),
  };
}

export async function getOffers(db: D1Database, category?: string) {
  const products = category
    ? curitibaProducts.filter((product) => product.category === category)
    : curitibaProducts;
  const rows = await getLatestRows(db, products.map((product) => product.id));
  const bestByProduct = new Map<string, LatestPriceRow>();
  for (const row of rows) {
    const existing = bestByProduct.get(row.productId);
    if (!existing || row.priceCents < existing.priceCents) bestByProduct.set(row.productId, row);
  }

  return [...bestByProduct.values()]
    .map((row) => ({
      productId: row.productId,
      productName: row.productName,
      category: row.category,
      measure: row.measure,
      storeName: row.storeName,
      storeId: row.storeId,
      priceCents: row.priceCents,
      discountPercent: Math.max(0, Math.round((1 - row.priceCents / row.listPriceCents) * 100)),
      observedAt: row.observedAt,
      expiresAt: row.expiresAt,
      confidence: row.confidence,
      isDemo: Boolean(row.isDemo),
    }))
    .sort((a, b) => b.discountPercent - a.discountPercent);
}

export async function getStoreOffers(db: D1Database, storeId: string, limit = 60) {
  const now = new Date().toISOString();
  const safeLimit = Math.max(1, Math.min(limit, 60));
  const query = `
    SELECT
      p.id AS productId, p.name AS productName, p.brand AS brand,
      p.category AS category, p.measure AS measure,
      po.price_cents AS priceCents, po.artifact_id AS artifactId,
      po.observed_at AS observedAt, po.expires_at AS expiresAt,
      po.confidence AS confidence, po.price_condition = 'demo' AS isDemo
    FROM price_observations po
    INNER JOIN stores s ON s.id = po.store_id
    INNER JOIN products p ON p.id = po.product_id
    WHERE po.store_id = ?
      AND s.active = 1
      AND p.active = 1
      AND po.expires_at > ?
      AND po.observed_at <= ?
      AND po.observed_at = (
        SELECT MAX(latest.observed_at)
        FROM price_observations latest
        WHERE latest.store_id = po.store_id
          AND latest.product_id = po.product_id
          AND latest.expires_at > ?
          AND latest.observed_at <= ?
      )
      AND ${DEMO_GUARD}
    ORDER BY po.price_cents ASC, p.name ASC
    LIMIT ?
  `;
  const result = await db.prepare(query).bind(storeId, now, now, now, now, now, now, safeLimit).all<{
    productId: string;
    productName: string;
    brand: string;
    category: string;
    measure: string;
    priceCents: number;
    artifactId: string | null;
    observedAt: string;
    expiresAt: string;
    confidence: number;
    isDemo: number;
  }>();
  return (result.results ?? []).map((offer) => ({ ...offer, isDemo: Boolean(offer.isDemo) }));
}

export async function getPricingRadar(db: D1Database, anchorStoreId = "muffato-portao") {
  const rows = await getLatestRows(db, curitibaProducts.map((product) => product.id));
  const byProduct = new Map<string, LatestPriceRow[]>();
  for (const row of rows) byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), row]);

  const alerts = [...byProduct.values()].flatMap((prices) => {
    const own = prices.find((price) => price.storeId === anchorStoreId);
    const competitor = prices.filter((price) => price.storeId !== anchorStoreId).sort((a, b) => a.priceCents - b.priceCents)[0];
    if (!own || !competitor) return [];
    const differencePercent = Math.round(((own.priceCents - competitor.priceCents) / own.priceCents) * 1000) / 10;
    return [{
      productId: own.productId,
      productName: own.productName,
      ownPriceCents: own.priceCents,
      competitorPriceCents: competitor.priceCents,
      competitorStoreName: competitor.storeName,
      differencePercent,
      status: differencePercent >= 5 ? "review" : "competitive",
      observedAt: own.observedAt,
    }];
  }).sort((a, b) => b.differencePercent - a.differencePercent);

  return {
    city: "Curitiba",
    anchorStore: curitibaStores.find((store) => store.id === anchorStoreId)?.name ?? "Loja de referência",
    coveragePercentage: rows.length === 0 ? 0 : Math.round((rows.length / (curitibaProducts.length * curitibaStores.length)) * 100),
    alerts,
    isDemo: rows.some((row) => row.isDemo),
    generatedAt: new Date().toISOString(),
  };
}

export async function isKnownStoreAndProduct(db: D1Database, storeId: string, productId: string) {
  const [store, product] = await db.batch([
    db.prepare("SELECT id FROM stores WHERE id = ? AND active = 1").bind(storeId),
    db.prepare("SELECT id FROM products WHERE id = ? AND active = 1").bind(productId),
  ]);
  return Boolean(store.results?.[0] && product.results?.[0]);
}

export async function createFeedback(db: D1Database, storeId: string, productId: string, reason: string) {
  const id = crypto.randomUUID();
  await db.prepare(
    "INSERT INTO consumer_feedback (id, store_id, product_id, reason, created_at, status) VALUES (?, ?, ?, ?, ?, 'open')",
  ).bind(id, storeId, productId, reason, new Date().toISOString()).run();
  return { id, status: "open" };
}

export async function importObservation(
  db: D1Database,
  input: {
    storeId: string;
    productId: string;
    priceCents: number;
    sourceType: ImportSourceType;
    sourceUrl?: string;
    expiresAt?: string;
    confidence?: number;
  },
) {
  const now = new Date();
  const artifactId = crypto.randomUUID();
  const observationId = crypto.randomUUID();
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const confidence = Math.min(100, Math.max(0, Math.round(input.confidence ?? 85)));
  const artifactStatus = input.sourceType === "manual_review" ? "pending_review" : "received";
  await db.batch([
    db.prepare(
      "INSERT INTO source_artifacts (id, source_type, source_url, captured_at, checksum, status) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(artifactId, input.sourceType, input.sourceUrl ?? null, now.toISOString(), `import-${artifactId}`, artifactStatus),
    db.prepare(
      "INSERT INTO price_observations (id, store_id, product_id, artifact_id, price_cents, price_condition, observed_at, expires_at, confidence) VALUES (?, ?, ?, ?, ?, 'regular', ?, ?, ?)",
    ).bind(observationId, input.storeId, input.productId, artifactId, input.priceCents, now.toISOString(), expiresAt, confidence),
  ]);
  return { observationId, artifactId, expiresAt, confidence, sourceType: input.sourceType };
}
