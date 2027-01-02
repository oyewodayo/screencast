import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  loadSettings,
  SETTINGS_CHANGED_DOM_EVENT,
  updateSettings,
  type AppSettings,
} from "../utils/appSettings";
import {
  DEFAULT_BRAND_KIT,
  hasBrandKitConfigured,
  normalizeBrandKit,
  type BrandKit,
} from "../utils/brandKit";

export interface BrandLogoInfo {
  path: string;
  aspect: number;
  dataUrl: string;
}

export function loadBrandKit(): BrandKit {
  return normalizeBrandKit(loadSettings().brandKit);
}

export function saveBrandKit(next: BrandKit): BrandKit {
  const normalized = normalizeBrandKit(next);
  updateSettings({ brandKit: normalized });
  // Keep NewVideoProjectDialog's legacy localStorage brand kit synchronized too.
  try {
    localStorage.setItem(
      "briefcast.brandKit",
      JSON.stringify({
        name: normalized.name,
        tagline: normalized.tagline,
        website: normalized.website,
        logo: normalized.logoPath
          ? { path: normalized.logoPath, aspect: normalized.logoAspect }
          : null,
      })
    );
  } catch {
    // Non-fatal in private / test environments.
  }
  return normalized;
}

export async function readBrandLogoDataUrl(): Promise<string | null> {
  try {
    return await invoke<string | null>("read_brand_logo_data_url");
  } catch {
    return null;
  }
}

export function useBrandKit() {
  const [brandKit, setBrandKit] = useState<BrandKit>(() => loadBrandKit());

  useEffect(() => {
    const sync = (e: Event) => {
      const detail = (e as CustomEvent<AppSettings>).detail;
      setBrandKit(normalizeBrandKit((detail ?? loadSettings()).brandKit));
    };
    window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, sync);
    return () => window.removeEventListener(SETTINGS_CHANGED_DOM_EVENT, sync);
  }, []);

  const updateBrandKit = useCallback((patch: Partial<BrandKit>) => {
    const next = saveBrandKit({ ...loadBrandKit(), ...patch });
    setBrandKit(next);
    return next;
  }, []);

  const resetBrandKit = useCallback(() => {
    const next = saveBrandKit({ ...DEFAULT_BRAND_KIT });
    setBrandKit(next);
    return next;
  }, []);

  return {
    brandKit,
    updateBrandKit,
    resetBrandKit,
    isConfigured: hasBrandKitConfigured(brandKit),
  };
}
