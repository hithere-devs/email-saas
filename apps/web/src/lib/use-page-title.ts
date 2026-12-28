import { useEffect } from "react";

export function usePageTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} · Hithere Mail` : "Hithere Mail";
  }, [title]);
}
