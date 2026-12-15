import { unstable_cache } from "next/cache";
import { cache } from "react";
import type { Product } from "@/core/domain/models/product";
import { getHomepageContent } from "@/core/domain/use-cases/get-homepage-content.use-case";
import { getProducts } from "@/core/domain/use-cases/get-products.use-case";
import { apiBaseUrl, StorefrontReadError } from "@/core/infrastructure/http/request-manager";
import { fallbackStoreContent } from "@/lib/fallback-data";
import { productRepository, storeRepository } from "@/lib/container";

const REVALIDATE_SECONDS = 60;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FAILURE_BACKOFF_MS = 1_500;

export type StorefrontRefresh = "ready" | "retry" | "manual";

function publicRead<T>(key: string, read: () => Promise<T>) {
  // Un seul appel en vol par ressource publique et par instance serveur.
  let inFlight: Promise<T> | undefined;
  let failure: { until: number; error: StorefrontReadError } | undefined;

  async function latest() {
    // Les liens préchargés par Next peuvent suivre de très près une réponse 503.
    if (failure && Date.now() < failure.until) throw failure.error;
    failure = undefined;
    inFlight ??= read()
      .catch((error: unknown) => {
        if (error instanceof StorefrontReadError && error.retryable) {
          failure = { until: Date.now() + FAILURE_BACKOFF_MS, error };
        }
        throw error;
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  }

  // Seules les réponses réussies entrent dans le cache partagé de Next.
  const cached = unstable_cache(
    async () => ({ value: await latest(), fetchedAt: Date.now() }),
    ["storefront-v1", apiBaseUrl, key],
    { revalidate: REVALIDATE_SECONDS },
  );

  return async (verifyMissing?: (value: T) => boolean) => {
    const startedAt = Date.now();
    try {
      const { value, fetchedAt } = await cached();
      const age = Date.now() - fetchedAt;
      // Un produit partagé juste après publication peut manquer dans le cache.
      if (fetchedAt < startedAt && verifyMissing?.(value)) {
        return { value: await latest(), refresh: "ready" } as const;
      }
      return {
        value: age < MAX_AGE_MS ? value : null,
        refresh: age >= REVALIDATE_SECONDS * 1000 ? "retry" : "ready",
      } as const;
    } catch (error) {
      const retry = error instanceof StorefrontReadError && error.retryable;
      return { value: null, refresh: retry ? "retry" : "manual" } as const;
    }
  };
}

const readStore = publicRead("store", () => getHomepageContent(storeRepository));
const readProducts = publicRead("products", () => getProducts(productRepository));

// La page et generateMetadata doivent partager exactement la même lecture.
export const loadStorefrontData = cache(async (verifyMissing?: (products: Product[]) => boolean) => {
  const [store, catalog] = await Promise.all([readStore(), readProducts(verifyMissing)]);
  return {
    store: store.value ?? fallbackStoreContent,
    products: catalog.value,
    refresh: catalog.refresh === "ready" ? store.refresh : catalog.refresh,
  };
});
