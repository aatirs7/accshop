/** Copies a value fetched from the server. Uses a pending ClipboardItem so
 *  iOS Safari keeps the tap as the user gesture. */
export async function copyFromServer(fetchValue: () => Promise<string | null>): Promise<boolean> {
  let result: string | null = null;
  const pending = fetchValue().then((v) => {
    result = v;
    if (v == null) throw new Error("no value");
    return new Blob([v], { type: "text/plain" });
  });
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": pending })]);
      return true;
    }
  } catch {
    // fall through to writeText
  }
  try {
    await pending.catch(() => null);
    if (result == null) return false;
    await navigator.clipboard.writeText(result);
    return true;
  } catch {
    return false;
  }
}
