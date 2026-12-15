import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestManager, StorefrontReadError } from "@/core/infrastructure/http/request-manager";
import { productRepository, storeRepository } from "@/lib/container";
import { fallbackProducts, fallbackStoreContent } from "./fallback-data";
import { loadStorefrontData } from "./load-storefront-data";

// Simule un cache déjà alimenté, sans dépendre d'un serveur Next ou de MongoDB.
const entries = vi.hoisted(() => new Map<string, unknown>());
vi.mock("next/cache", () => ({
  unstable_cache: (load: () => Promise<unknown>, keys: string[]) => async () => {
    const key = keys.join(":");
    if (!entries.has(key)) entries.set(key, await load());
    return entries.get(key);
  },
}));

const store = { ...fallbackStoreContent, name: "Boutique de test" };
const products = fallbackProducts.slice(0, 1);
let now = Date.UTC(2026, 0, 1);

beforeEach(() => {
  entries.clear();
  vi.useFakeTimers({ now });
  vi.spyOn(storeRepository, "getHomepageContent").mockResolvedValue(store);
});

afterEach(() => {
  // Laisser expirer la protection anti-rafale de l'instance entre deux scénarios.
  now = Date.now() + 2_000;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("chargement de la boutique", () => {
  it("partage les lectures simultanées puis réutilise les réponses valides", async () => {
    const read = vi.spyOn(productRepository, "list").mockResolvedValue(products);
    await Promise.all([loadStorefrontData(), loadStorefrontData()]);
    expect(await loadStorefrontData()).toEqual({ store, products, refresh: "ready" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(storeRepository.getHomepageContent).toHaveBeenCalledTimes(1);
  });

  it("ne confond pas un catalogue vide avec une panne", async () => {
    vi.spyOn(productRepository, "list").mockResolvedValue([]);
    expect(await loadStorefrontData()).toEqual({ store, products: [], refresh: "ready" });
  });

  it.each([undefined, 408, 502, 503, 504])("réessaie après une erreur %s sans perdre la boutique", async (status) => {
    const read = vi.spyOn(requestManager, "get")
      .mockRejectedValueOnce({ isAxiosError: true, response: status ? { status } : undefined })
      .mockResolvedValueOnce({ data: products });
    expect(await loadStorefrontData()).toEqual({ store, products: null, refresh: "retry" });
    vi.advanceTimersByTime(2_000);
    expect((await loadStorefrontData()).products?.[0].slug).toBe(products[0].slug);
    expect(read).toHaveBeenCalledTimes(2);
    expect(storeRepository.getHomepageContent).toHaveBeenCalledTimes(1);
  });

  it("ne met pas en cache une page de réveil HTML", async () => {
    vi.spyOn(requestManager, "get").mockResolvedValue({ data: "<html>Loading...</html>" });
    expect(await loadStorefrontData()).toEqual({ store, products: null, refresh: "retry" });
    expect(entries.size).toBe(1);
  });

  it("évite les appels en rafale des liens préchargés pendant une panne", async () => {
    const read = vi.spyOn(productRepository, "list")
      .mockRejectedValueOnce(new StorefrontReadError("/api/products", 503))
      .mockResolvedValueOnce(products);
    await loadStorefrontData();
    vi.advanceTimersByTime(1_000);
    expect((await loadStorefrontData()).refresh).toBe("retry");
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect((await loadStorefrontData()).products).toEqual(products);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403, 404, 429])("ne relance pas automatiquement une réponse %i", async (status) => {
    vi.spyOn(requestManager, "get").mockRejectedValue({ isAxiosError: true, response: { status } });
    expect(await loadStorefrontData()).toEqual({ store, products: null, refresh: "manual" });
  });

  it("garde les produits pendant une panne des informations de la boutique", async () => {
    const read = vi.spyOn(productRepository, "list").mockResolvedValue(products);
    vi.mocked(storeRepository.getHomepageContent)
      .mockRejectedValueOnce(new StorefrontReadError("/api/store/homepage", 503));
    expect(await loadStorefrontData()).toEqual({ store: fallbackStoreContent, products, refresh: "retry" });
    vi.advanceTimersByTime(2_000);
    expect(await loadStorefrontData()).toEqual({ store, products, refresh: "ready" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("signale une copie à rafraîchir et ne sert plus les prix après 24 heures", async () => {
    vi.spyOn(productRepository, "list").mockResolvedValue(products);
    await loadStorefrontData();
    vi.advanceTimersByTime(61_000);
    expect(await loadStorefrontData()).toEqual({ store, products, refresh: "retry" });
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect((await loadStorefrontData()).products).toBeNull();
  });

  it("vérifie une fiche absente du cache et distingue un échec d'une absence confirmée", async () => {
    const read = vi.spyOn(productRepository, "list")
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new StorefrontReadError("/api/products", 503))
      .mockResolvedValueOnce(products)
      .mockResolvedValueOnce([]);
    const missing = () => true;
    await loadStorefrontData(missing);
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect((await loadStorefrontData(missing)).products).toBeNull();
    vi.advanceTimersByTime(2_000);
    expect((await loadStorefrontData(missing)).products).toEqual(products);
    expect((await loadStorefrontData(missing)).products).toEqual([]);
  });
});
