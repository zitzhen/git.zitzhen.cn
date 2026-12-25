import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { SessionUser, SiteConfig, SsrInitialData } from "../../shared/types";
import { api } from "../lib/api";
import { type I18nKey, type Lang, translate } from "../lib/i18n";

export type ThemeMode = "dark" | "light";

const DEFAULT_SITE_CONFIG: SiteConfig = {
  owner: "",
  siteName: "Gitflare",
  r2PublicOrigin: "",
  configured: false,
  features: {
    oauth: false,
    uploads: false,
    repoImageCache: false,
    publicReadToken: false,
  },
};

interface ToastItem {
  id: number;
  message: string;
}

interface AppContextValue {
  user: SessionUser | null;
  site: SiteConfig;
  authLoading: boolean;
  refreshAuth: () => Promise<void>;
  signIn: (returnTo?: string) => void;
  signOut: () => Promise<void>;
  theme: ThemeMode;
  toggleTheme: () => void;
  lang: Lang;
  toggleLang: () => void;
  t: (key: I18nKey) => string;
  toast: (message: string) => void;
  origin: string;
  ssrData: SsrInitialData | null;
  clearSsrData: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function writePreferenceCookie(name: string, value: string) {
  if (typeof document === "undefined") return;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

function getInitialTheme(initial?: SsrInitialData | null): ThemeMode {
  if (initial?.theme) return initial.theme;
  if (typeof window === "undefined") return "dark";
  try {
    const saved = localStorage.getItem("forge_theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // ignore
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function getInitialLang(initial?: SsrInitialData | null): Lang {
  if (initial?.lang) return initial.lang;
  if (typeof window === "undefined") return "zh";
  try {
    const saved = localStorage.getItem("forge_lang");
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    // ignore
  }
  return "zh";
}

export function AppProvider({
  initialData = null,
  children,
}: {
  initialData?: SsrInitialData | null;
  children: React.ReactNode;
}) {
  const [ssrData, setSsrData] = useState<SsrInitialData | null>(initialData);
  const [user, setUser] = useState<SessionUser | null>(initialData?.auth.user ?? null);
  const [site, setSite] = useState<SiteConfig>(initialData?.site ?? initialData?.auth.site ?? DEFAULT_SITE_CONFIG);
  const [authLoading, setAuthLoading] = useState(!initialData);
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme(initialData));
  const [lang, setLang] = useState<Lang>(() => getInitialLang(initialData));
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const origin =
    initialData?.origin ||
    (typeof window !== "undefined" ? window.location.origin : "");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("forge_theme", theme);
    } catch {
      // ignore
    }
    writePreferenceCookie("forge_theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    try {
      localStorage.setItem("forge_lang", lang);
    } catch {
      // ignore
    }
    writePreferenceCookie("forge_lang", lang);
  }, [lang]);

  const toast = useCallback((message: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3000);
  }, []);

  const refreshAuth = useCallback(async () => {
    try {
      const res = await api.getAuthMe();
      setUser(res.user);
      if (res.site) setSite(res.site);
    } catch {
      setUser(null);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialData) return;
    void refreshAuth();
  }, [initialData, refreshAuth]);

  const signIn = useCallback(
    (returnTo?: string) => {
      if (!site.features.oauth) {
        toast(translate(lang, "oauthNotConfigured"));
        return;
      }
      const target = returnTo || `${window.location.pathname}${window.location.search}`;
      window.location.href = `/api/auth/login?returnTo=${encodeURIComponent(target)}`;
    },
    [lang, site.features.oauth, toast]
  );

  const signOut = useCallback(async () => {
    try {
      await api.logout();
      setUser(null);
      toast(lang === "zh" ? "已退出登录" : "Signed out");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Logout failed");
    }
  }, [lang, toast]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const toggleLang = useCallback(() => {
    setLang((prev) => (prev === "zh" ? "en" : "zh"));
  }, []);

  const clearSsrData = useCallback(() => {
    setSsrData(null);
  }, []);

  const t = useCallback((key: I18nKey) => translate(lang, key), [lang]);

  return (
    <AppContext.Provider
      value={{
        user,
        site,
        authLoading,
        refreshAuth,
        signIn,
        signOut,
        theme,
        toggleTheme,
        lang,
        toggleLang,
        t,
        toast,
        origin,
        ssrData,
        clearSsrData,
      }}
    >
      {children}
      <div
        className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex flex-col gap-2 pointer-events-none"
        aria-live="polite"
      >
        {toasts.map((item) => (
          <div
            key={item.id}
            className="px-3.5 py-2 rounded-md text-[13px] font-medium shadow-lg"
            style={{ background: "var(--fg-default)", color: "var(--bg-canvas)" }}
          >
            {item.message}
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}
