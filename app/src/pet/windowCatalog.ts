import type { PetCharacter, PetManifestRaw } from "./manifest";

// Keep the gallery's full metadata out of the floating window. Usually the
// manifest ID matches the directory name, so a single manifest is sufficient.
const manifests = import.meta.glob<string>("../assets/pets/{own,official}/*/pet.json", {
  query: "?raw", import: "default",
});
const sheets = import.meta.glob<string>("../assets/pets/{own,official}/*/{spritesheet.png,spritesheet.webp,crown.png}", {
  eager: true, query: "?no-inline", import: "default",
});

const ownOnly = new URLSearchParams(location.search).has("pet-own-only");
const paths = Object.keys(manifests).filter(p => !ownOnly || p.includes("/own/"));
const loaded = new Map<string, Promise<PetCharacter>>();

function load(path: string): Promise<PetCharacter> {
  const cached = loaded.get(path);
  if (cached) return cached;
  const result = Promise.all([manifests[path]!(), import("./manifest")]).then(([text, { buildPetCatalog }]) => {
    const raw: PetManifestRaw = JSON.parse(text);
    const own = path.includes("/own/");
    return buildPetCatalog({
      ownMeta: own ? { [path]: raw } : {}, ownSheets: sheets,
      officialMeta: own ? {} : { [path]: raw }, officialSheets: sheets,
    })[0]!;
  });
  loaded.set(path, result);
  return result;
}

export async function windowCharacter(id: string): Promise<PetCharacter> {
  const fallback = paths.find(p => p.endsWith("/own/lensy/pet.json"))!;
  if (id.startsWith("custom-")) return load(fallback);
  const path = paths.find(p => p.endsWith("/" + id + "/pet.json"));
  if (path) {
    const character = await load(path);
    if (character.id === id) return character;
  }
  const all = await Promise.all(paths.map(load));
  return all.find(p => p.id === id) ?? load(fallback);
}

export async function menuCharacters() {
  return (await Promise.all(paths.map(load))).map(({id, name}) => ({id, name}));
}
