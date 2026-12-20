"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { portalRevokeDevice } from "@/actions/portal";
import { Button } from "@/components/ui/button";

export function RevokeDeviceButton({ sessionId }: { sessionId: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() => {
        if (!window.confirm("Sign out this device?")) return;
        start(async () => {
          const r = await portalRevokeDevice(sessionId);
          if (r.ok) {
            toast.success("Device signed out");
            router.refresh();
          } else toast.error(r.error);
        });
      }}
    >
      {pending ? "Working" : "Sign out"}
    </Button>
  );
}
