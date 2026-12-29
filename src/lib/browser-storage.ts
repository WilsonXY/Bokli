export function tryStorage<T>(access: () => T): T | null {
  try {
    return access();
  } catch (err) {
    console.warn("Browser storage is unavailable:", err);
    return null;
  }
}
