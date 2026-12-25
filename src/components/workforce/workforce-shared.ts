export async function workforce<T>(
  op: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch("/api/workforce", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, op }),
    cache: "no-store",
    signal,
  });
  if (op === "pdf" && r.ok) {
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "salary-slip.pdf";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return undefined as T;
  }
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Request failed");
  return data;
}

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Unable to continue";

export const short = (n: string) =>
  n
    .split(" ")
    .slice(0, 2)
    .map((v) => v[0])
    .join("");

export const clock = (v?: string | null, tz?: string) =>
  v
    ? new Date(v).toLocaleTimeString("en-IN", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
