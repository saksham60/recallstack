import { Suspense } from "react";
import { Jobs } from "@/features/experience/Jobs";
export const metadata = { title: "Jobs | ReasonAI" };
export default function Page() {
  return (
    <Suspense fallback={<p role="status">Loading…</p>}>
      <Jobs />
    </Suspense>
  );
}
