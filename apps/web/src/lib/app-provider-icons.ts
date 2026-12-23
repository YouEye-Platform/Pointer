import { useEffect, useState } from "react";
import { api } from "./api";

export function useAppProviderIcons(detail: object | null): ReadonlyMap<string, string> {
  const [icons, setIcons] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (!detail) return;
    let active = true;
    api.get<{ icons: Record<string, string> }>("/api/catalog/provider-icons")
      .then(data => {
        if (active) setIcons(new Map(Object.entries(data.icons)));
      })
      .catch(() => { if (active) setIcons(new Map()); });
    return () => { active = false; };
  }, [detail]);
  return icons;
}
