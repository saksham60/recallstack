"use client";
import { usePathname } from "next/navigation";
import { useAuth } from "@/features/auth";
import { StudySpace } from "@/features/experience/Agent";
import { TopNavigation } from "./TopNavigation";
import "@/features/experience/experience.css";

export function AppShell({
  children,
  systemDesignEnabled,
  platform = false,
}: {
  children: React.ReactNode;
  systemDesignEnabled: boolean;
  platform?: boolean;
}) {
  const path = usePathname(),
    { user } = useAuth();
  const native =
    path === "/dsa" ||
    path.startsWith("/dsa/") ||
    /^\/system-design\/.+/.test(path);
  const modern = /^\/(feed|blog|learn|jobs|notifications)(\/|$)/.test(path);
  return (
    <StudySpace
      key={user?.id ?? "reader"}
      design={systemDesignEnabled}
      platform={platform}
      native={native}
    >
      <TopNavigation systemDesignEnabled={systemDesignEnabled} />
      <main
        className={
          native
            ? "min-h-0 w-full flex-1"
            : modern
              ? "rs-page"
              : "mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-8 mb-24"
        }
      >
        {children}
      </main>
    </StudySpace>
  );
}
