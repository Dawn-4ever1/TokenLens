export const en = {
  sliceTooltip: ({ label, tokens, share }: { label: string; tokens: string; share: string }) => `${label}: ${tokens} (${share} of total)`,
  cacheShare: "Cache reads as a share of total",
  zoomedParts: "Other four categories (enlarged)",
  combinedShare: ({ share }: { share: string }) => <>{share}{" combined"}</>,
};
