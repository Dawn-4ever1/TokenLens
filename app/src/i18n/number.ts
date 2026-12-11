const exactFormat = new Intl.NumberFormat("en-US");

export function exact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return exactFormat.format(value);
}
