export interface FlatRegion {
  id: string;
  name: string;
  type: 'State' | 'District' | 'Community';
  parent: string | null;
}
export declare const REGIONS_CAP_BYTES: number;
export declare const MIN_REGIONS: number;
export declare const SYNTHETIC_PARENTS: Record<string, string>;
export declare function flattenRegions(json: unknown): FlatRegion[];
export declare function diffRegions(
  oldList: FlatRegion[],
  newList: FlatRegion[],
): { added: FlatRegion[]; removed: FlatRegion[]; renamed: FlatRegion[]; moved: FlatRegion[] };
export declare function validateRegions(
  list: readonly FlatRegion[],
  slotIds: readonly (string | null)[],
): string[];
export declare function serialize(list: readonly FlatRegion[]): string;
