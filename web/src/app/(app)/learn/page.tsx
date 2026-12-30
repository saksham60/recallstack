import { Suspense } from "react";
import { Learn } from "@/features/experience/Learn";
export const metadata = { title: "Learn | ReasonAI" };
export default function Page() {
  return (
    <Suspense fallback={<p role="status">Loading…</p>}>
      <Learn />
    </Suspense>
  );
}
