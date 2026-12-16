import { useEffect, useState } from "react";
import { refreshStatus, status, subscribe, type SyncStatus } from "../lib/sync/engine";

/** The live view of whether this till is in step with the shop. */
export function useSyncStatus(): SyncStatus {
  const [value, setValue] = useState<SyncStatus>(() => status());
  useEffect(() => {
    const unsubscribe = subscribe(() => setValue({ ...status() }));
    void refreshStatus();
    return unsubscribe;
  }, []);
  return value;
}
