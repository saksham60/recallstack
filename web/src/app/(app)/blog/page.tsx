import { Suspense } from "react";
import { Blog } from "@/features/experience/Blog";
export const metadata = { title: "Blog | ReasonAI" };
export default function Page() {
  return (
    <Suspense fallback={<p role="status">Loading…</p>}>
      <Blog />
    </Suspense>
  );
}
