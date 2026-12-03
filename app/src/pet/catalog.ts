import { buildPetCatalog, DEFAULT_FALLBACK_PET_ID, type PetCharacter, type PetManifestRaw } from "./manifest";
export * from "./manifest";

// Short relative keys keep the floating window bundle small as the catalog grows.
// Vite returns an empty map if official/ is removed.
const ownMeta = import.meta.glob<PetManifestRaw>("./*/pet.json", {
  base: "../assets/pets/own", eager: true, import: "default",
});
const ownSheets = import.meta.glob<string>("./*/{spritesheet.png,spritesheet.webp,crown.png}", {
  base: "../assets/pets/own",
  eager: true,
  query: "?no-inline",
  import: "default",
});
const officialMeta = import.meta.glob<PetManifestRaw>("./*/pet.json", {
  base: "../assets/pets/official",
  eager: true,
  import: "default",
});
const officialSheets = import.meta.glob<string>("./*/{spritesheet.png,spritesheet.webp,crown.png}", {
  base: "../assets/pets/official",
  eager: true,
  query: "?no-inline",
  import: "default",
});

export const PET_CATALOG: PetCharacter[] = buildPetCatalog({
  ownMeta,
  ownSheets,
  officialMeta,
  officialSheets,
});

/** Allows E2E tests to simulate a build with `official/` removed via `?pet-own-only`. */
export function isOwnOnlyPreview(): boolean {
  if (typeof location === "undefined") return false;
  return new URLSearchParams(location.search).has("pet-own-only");
}

export function getPetCatalog(options?: { includeOfficial?: boolean }): PetCharacter[] {
  const includeOfficial = options?.includeOfficial ?? !isOwnOnlyPreview();
  return includeOfficial ? PET_CATALOG : PET_CATALOG.filter((item) => item.source === "own");
}

export function hasOfficialCharacters(catalog: PetCharacter[] = getPetCatalog()): boolean {
  return catalog.some((item) => item.source === "official");
}

/**
 * Resolves a character id against the available catalog.
 * Unknown or removed ids fall back to `lensy` (or the first available character)
 * without altering saved settings or growth.
 */
export function resolvePetCharacter(
  id: string | null | undefined,
  catalog: PetCharacter[] = getPetCatalog(),
): PetCharacter {
  if (id) {
    const exact = catalog.find((item) => item.id === id);
    if (exact) return exact;
  }
  const fallback = catalog.find((item) => item.id === DEFAULT_FALLBACK_PET_ID);
  if (fallback) return fallback;
  if (catalog.length > 0) return catalog[0]!;
  throw new Error("Pet catalog is empty: own/lensy is required.");
}
