import { Suspense } from "react";
import { Notifications } from "@/features/experience/Notifications";
export const metadata = { title: "Notifications | ReasonAI" };
export default function Page() {
  return (
    <Suspense fallback={<p role="status">Loading…</p>}>
      <Notifications />
    </Suspense>
  );
}
