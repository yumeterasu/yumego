import { Suspense } from "react";
import OutingsLog from "@/components/OutingsLog";

// Thai staff's only page (see proxy.ts for what the staff code can reach).
export default function StaffPage() {
  return (
    <Suspense fallback={null}>
      <OutingsLog staff />
    </Suspense>
  );
}
