"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/components/i18n/i18n-provider";
import { PUBLIC_EDGE_AUTH_EVENT } from "@/lib/public-edge-auth";

/**
 * Global prompt shown when any browser API call reports that the public edge
 * identity check (Cloudflare Access) expired. "Sign in again" reloads the
 * current page so the edge runs its own login and returns here; no Access
 * cookie or token is read or stored by the app.
 */
export function PublicEdgeAuthBanner() {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    function handleEdgeAuthRequired() {
      setVisible(true);
    }

    window.addEventListener(PUBLIC_EDGE_AUTH_EVENT, handleEdgeAuthRequired);
    return () =>
      window.removeEventListener(PUBLIC_EDGE_AUTH_EVENT, handleEdgeAuthRequired);
  }, []);

  if (!visible) {
    return null;
  }

  return (
    <div
      className="sticky top-0 z-50 border-b border-amber-300 bg-amber-50 px-4 py-3 text-amber-950"
      role="alert"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold">{t("Identity check expired")}</p>
          <p className="mt-1 text-sm">
            {t(
              "The company identity check expired, so the last request was not sent. Sign in again to continue.",
            )}
          </p>
        </div>
        <button
          className="min-h-11 border border-amber-800 bg-amber-800 px-4 text-sm font-semibold text-white hover:bg-amber-900"
          onClick={() => window.location.reload()}
          type="button"
        >
          {t("Sign in again")}
        </button>
      </div>
    </div>
  );
}
