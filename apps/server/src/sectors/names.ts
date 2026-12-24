// "Is this name taken?" for the sector products with names that are unique per organization (stops, routes). The
// names are compared as TEXT, lowercased, in the code and never with a pattern: a `%` or `_` in a name must not
// match other names, and the rule is the one the Excel import uses (`toLowerCase`).
export async function nameTaken<K extends 'name' | 'title'>(
  model: {
    findMany(a: {
      select: Record<K | 'id', true>;
      take: number;
    }): Promise<({ id: string } & Record<K, string>)[]>;
  },
  key: K,
  value: string,
  limit: number,
  exceptId?: string,
): Promise<boolean> {
  const rows = await model.findMany({
    select: { id: true, [key]: true } as Record<K | 'id', true>,
    take: limit + 1,
  });
  const want = value.toLowerCase();
  return rows.some((r) => r.id !== exceptId && r[key].toLowerCase() === want);
}
