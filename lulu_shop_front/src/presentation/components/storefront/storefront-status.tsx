"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { StorefrontRefresh } from "@/lib/load-storefront-data";

const RETRY_DELAYS_MS = [2_000, 3_000, 5_000, 9_000, 12_000, 16_000, 20_000];
const RETRY_WINDOW_MS = 75_000;

type StorefrontStatusProps = {
  refresh: StorefrontRefresh;
  compact?: boolean;
};

export function StorefrontStatus({ refresh, compact }: StorefrontStatusProps) {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(false);
  const [pending, startTransition] = useTransition();
  const delay = refresh === "retry" && !expired ? RETRY_DELAYS_MS[attempt] : undefined;

  useEffect(() => {
    if (refresh !== "retry" || expired) return;
    const deadline = window.setTimeout(() => setExpired(true), RETRY_WINDOW_MS);
    return () => window.clearTimeout(deadline);
  }, [refresh, expired]);

  useEffect(() => {
    if (delay === undefined || pending) return;

    const timer = window.setTimeout(() => {
      startTransition(() => {
        setAttempt((count) => count + 1);
        router.refresh();
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [delay, pending, router]);

  if (refresh === "ready") return null;
  const waiting = delay !== undefined || pending;

  return (
    <div className={compact ? "storefront-notice" : "catalog-empty storefront-recovery"}>
      {!compact && (
        <h2>{waiting ? "Chargement des articles" : "Catalogue temporairement indisponible"}</h2>
      )}
      <p role="status">
        {compact
          ? waiting
            ? "Mise à jour de la boutique…"
            : "Certaines informations peuvent avoir changé."
          : waiting
            ? "Les articles s’afficheront automatiquement dès qu’ils seront prêts."
            : "Tes articles restent dans ton panier. Réessaie dans un instant."}
      </p>
      {waiting ? (
        <div className="site-loading-track" aria-hidden="true"><span /></div>
      ) : (
        <button
          type="button"
          className={compact ? "storefront-retry" : "btn btn-primary"}
          onClick={() => startTransition(() => {
            setAttempt(0);
            setExpired(false);
            router.refresh();
          })}
        >
          <RefreshCw size={15} aria-hidden="true" />
          Réessayer
        </button>
      )}
    </div>
  );
}
