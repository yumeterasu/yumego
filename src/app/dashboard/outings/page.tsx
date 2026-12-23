import { Suspense } from "react";
import OutingsLog from "@/components/OutingsLog";

export default function OutingsPage() {
  return (
    <Suspense fallback={null}>
      <OutingsLog />
    </Suspense>
  );
}
