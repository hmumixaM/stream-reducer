// Fields are static SQL expressions. Keep the search term in bound parameters.
export function textSearch(query: string, ...fields: string[]) {
  const pattern = `%${query}%`;
  // D1 caps LIKE patterns at 50 UTF-8 bytes, including the two wildcards.
  // Keep LIKE's existing % and _ semantics for supported patterns. Longer
  // searches match the complete literal substring with SQLite's ASCII folding.
  const useLike = new TextEncoder().encode(pattern).length <= 50;
  const conditions = fields.map((field) =>
    useLike ? `${field} LIKE ?` : `instr(lower(${field}), lower(?)) > 0`,
  );
  return {
    sql: `(${conditions.join(" OR ")})`,
    binds: fields.map(() => useLike ? pattern : query),
  };
}
