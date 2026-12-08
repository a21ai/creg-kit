// Unlimited-size in-memory selection registry for Bitter-Lesson marketplace & UTXO tools.
// Extracted from Twetch web/src/aichat/selections.ts and generalized for Bitcoin (sats/BTC)
// and BSV so large item sets (5 to 5,000+ inscriptions, listings, or UTXOs) never bloat context.

export interface SelectionTrait {
  type: string;
  value: string;
  count?: number | null;
  rarity?: string | null;
}

export interface SelectionItem {
  id: string;
  collection?: string;
  collectionName?: string;
  number?: number | null;
  name?: string;
  rarity?: string | null;
  rank?: number | null;
  priceSats?: number | null;
  postageSats?: number | null;
  outpoint?: string;
  escrowId?: string;
  traits?: SelectionTrait[];
  meta?: Record<string, unknown>;
}

export interface SelectionStats {
  totalMatched: number;
  listedCount: number;
  unlistedCount: number;
  floorSats: number | null;
  p25Sats: number | null;
  medianSats: number | null;
  p75Sats: number | null;
  totalListedSats: number | null;
  floorBtc: number | null;
  totalListedBtc: number | null;
}

export interface SelectionSet<T extends SelectionItem = SelectionItem> {
  id: string;
  kind: "market" | "owned" | "utxos" | "tokens";
  collection?: string;
  description: string;
  items: T[];
  createdMs: number;
}

export interface SelectionFilter {
  excludeIds?: string[];
  onlyIds?: string[];
  listedOnly?: boolean;
  unlistedOnly?: boolean;
  minPriceSats?: number;
  maxPriceSats?: number;
  minPriceBtc?: number;
  maxPriceBtc?: number;
  rarity?: string;
  traits?: string[];
  traitQuery?: string;
  sortBy?: "price_asc" | "price_desc" | "number_asc" | "number_desc" | "rank_asc";
  limit?: number;
}

export interface SelectionSummary<T extends SelectionItem = SelectionItem> {
  selectionId: string;
  stats: SelectionStats;
  sample: T[];
  topTraits?: Array<{ trait: string; count: number }>;
}

const SATS_PER_BTC = 1e8;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function roundBtc(sats: number): number {
  return Math.round((sats / SATS_PER_BTC) * 1e8) / 1e8;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo));
}

function isListed(item: SelectionItem): item is SelectionItem & { priceSats: number } {
  return typeof item.priceSats === "number" && Number.isFinite(item.priceSats) && item.priceSats > 0;
}

export function computeSelectionStats(items: readonly SelectionItem[]): SelectionStats {
  const listedSats: number[] = [];
  let totalSats = 0;

  for (const item of items) {
    if (isListed(item)) {
      listedSats.push(item.priceSats);
      totalSats += item.priceSats;
    }
  }

  const totalMatched = items.length;
  const listedCount = listedSats.length;
  const unlistedCount = totalMatched - listedCount;

  if (listedCount === 0) {
    return {
      totalMatched,
      listedCount: 0,
      unlistedCount,
      floorSats: null,
      p25Sats: null,
      medianSats: null,
      p75Sats: null,
      totalListedSats: null,
      floorBtc: null,
      totalListedBtc: null,
    };
  }

  listedSats.sort((a, b) => a - b);

  return {
    totalMatched,
    listedCount,
    unlistedCount,
    floorSats: listedSats[0],
    p25Sats: percentile(listedSats, 0.25),
    medianSats: percentile(listedSats, 0.5),
    p75Sats: percentile(listedSats, 0.75),
    totalListedSats: totalSats,
    floorBtc: roundBtc(listedSats[0]),
    totalListedBtc: roundBtc(totalSats),
  };
}

export function matchesTraitFilter(
  traits: readonly SelectionTrait[] | undefined,
  rawFilter: string,
): boolean {
  const clean = rawFilter.trim().toLowerCase();
  if (!clean) return true;
  if (!traits || traits.length === 0) return false;
  const sep = clean.includes(":")
    ? clean.indexOf(":")
    : clean.includes("=")
      ? clean.indexOf("=")
      : -1;
  if (sep > 0) {
    const wantType = clean.slice(0, sep).trim();
    const wantVal = clean.slice(sep + 1).trim();
    return traits.some(
      (t) => t.type.trim().toLowerCase() === wantType && t.value.trim().toLowerCase() === wantVal,
    );
  }
  return traits.some(
    (t) => t.value.trim().toLowerCase().includes(clean) || t.type.trim().toLowerCase().includes(clean),
  );
}

function summarizeTopTraits(
  items: readonly SelectionItem[],
  limit = 15,
): Array<{ trait: string; count: number }> | undefined {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const tr of item.traits ?? []) {
      const key = `${tr.type}:${tr.value}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return undefined;
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([trait, count]) => ({ trait, count }));
}

export class SelectionRegistry<T extends SelectionItem = SelectionItem> {
  private readonly map = new Map<string, SelectionSet<T>>();
  private readonly maxSelections: number;
  private readonly sampleSize: number;

  constructor(maxSelections = 50, sampleSize = 8) {
    this.maxSelections = maxSelections;
    this.sampleSize = sampleSize;
  }

  private nextId(): string {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      let suffix = "";
      for (let i = 0; i < 6; i += 1) {
        suffix += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
      }
      const id = `sel_${suffix}`;
      if (!this.map.has(id)) return id;
    }
    return `sel_${Date.now().toString(36).slice(-6).padStart(6, "0")}`;
  }

  save(input: Omit<SelectionSet<T>, "id" | "createdMs">): SelectionSummary<T> {
    const id = this.nextId();
    const items = [...input.items];
    this.map.set(id, {
      id,
      kind: input.kind,
      collection: input.collection,
      description: input.description,
      items,
      createdMs: Date.now(),
    });
    while (this.map.size > this.maxSelections) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    const topTraits = summarizeTopTraits(items);
    return {
      selectionId: id,
      stats: computeSelectionStats(items),
      sample: items.slice(0, this.sampleSize),
      ...(topTraits ? { topTraits } : {}),
    };
  }

  get(id: string): SelectionSet<T> | null {
    return this.map.get(id) ?? null;
  }

  refine(id: string, filter: SelectionFilter): SelectionSummary<T> | null {
    const base = this.map.get(id);
    if (!base) return null;

    const excludeSet = filter.excludeIds?.length ? new Set(filter.excludeIds) : null;
    const onlySet = filter.onlyIds !== undefined ? new Set(filter.onlyIds) : null;
    const minSats =
      typeof filter.minPriceSats === "number" && Number.isFinite(filter.minPriceSats)
        ? filter.minPriceSats
        : typeof filter.minPriceBtc === "number" && Number.isFinite(filter.minPriceBtc)
          ? Math.round(filter.minPriceBtc * SATS_PER_BTC)
          : null;
    const maxSats =
      typeof filter.maxPriceSats === "number" && Number.isFinite(filter.maxPriceSats)
        ? filter.maxPriceSats
        : typeof filter.maxPriceBtc === "number" && Number.isFinite(filter.maxPriceBtc)
          ? Math.round(filter.maxPriceBtc * SATS_PER_BTC)
          : null;
    const targetRarity =
      typeof filter.rarity === "string" && filter.rarity.trim() !== ""
        ? filter.rarity.trim().toLowerCase()
        : null;

    let filtered = base.items.filter((item) => {
      if (excludeSet && excludeSet.has(item.id)) return false;
      if (onlySet && !onlySet.has(item.id)) return false;
      const listed = isListed(item);
      if (filter.listedOnly && !listed) return false;
      if (filter.unlistedOnly && listed) return false;
      if (minSats !== null && (!listed || item.priceSats < minSats)) return false;
      if (maxSats !== null && (!listed || item.priceSats > maxSats)) return false;
      if (targetRarity !== null && (item.rarity ?? "").trim().toLowerCase() !== targetRarity) {
        return false;
      }
      if (filter.traits?.length) {
        for (const tf of filter.traits) {
          if (!matchesTraitFilter(item.traits, tf)) return false;
        }
      }
      if (typeof filter.traitQuery === "string" && filter.traitQuery.trim() !== "") {
        if (!matchesTraitFilter(item.traits, filter.traitQuery)) return false;
      }
      return true;
    });

    if (filter.sortBy) {
      filtered = [...filtered].sort((a, b) => {
        switch (filter.sortBy) {
          case "price_asc":
            return (a.priceSats ?? Infinity) - (b.priceSats ?? Infinity);
          case "price_desc":
            return (b.priceSats ?? -1) - (a.priceSats ?? -1);
          case "number_asc":
            return (a.number ?? Infinity) - (b.number ?? Infinity);
          case "number_desc":
            return (b.number ?? -1) - (a.number ?? -1);
          case "rank_asc":
            return (a.rank ?? Infinity) - (b.rank ?? Infinity);
          default:
            return 0;
        }
      });
    }

    if (typeof filter.limit === "number" && Number.isFinite(filter.limit) && filter.limit >= 0) {
      filtered = filtered.slice(0, Math.floor(filter.limit));
    }

    return this.save({
      kind: base.kind,
      collection: base.collection,
      description: `${base.description} (refined)`,
      items: filtered,
    });
  }

  clear(): void {
    this.map.clear();
  }
}
