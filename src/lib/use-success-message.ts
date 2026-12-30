import { useEffect, useState } from "react";

export function useSuccessMessage(hideAfterMs: number) {
  const [successMessage, setSuccessMessage] = useState<{ text: string; autoHides: boolean } | null>(null);

  useEffect(() => {
    if (!successMessage?.autoHides) return;
    const timer = setTimeout(() => setSuccessMessage(null), hideAfterMs);
    return () => clearTimeout(timer);
  }, [successMessage, hideAfterMs]);

  return {
    successMessage,
    showSuccessMessage: (text: string) => setSuccessMessage({ text, autoHides: true }),
    keepSuccessMessage: (text: string) => setSuccessMessage({ text, autoHides: false }),
    dismissSuccessMessage: () => setSuccessMessage(null),
  };
}
