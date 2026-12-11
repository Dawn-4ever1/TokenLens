const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2000, i, 1)));
export function monthName(month: number, width: "short" | "long" = "short") {
  return months[month - 1]?.toLocaleString("en-US", { month: width, timeZone: "UTC" }) ?? "";
}
