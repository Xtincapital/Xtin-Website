/**
 * Look up `key` in a constant table (plans, editions, markets…) that is
 * indexed by a string from a request or the database. Typed, and only the
 * table's own keys match — `table["constructor"]` or `table["__proto__"]`
 * return undefined instead of inherited Object properties.
 */
export function lookup<T extends object>(table: T, key: unknown): T[keyof T] | undefined {
    return typeof key === "string" && Object.prototype.hasOwnProperty.call(table, key)
        ? (table as Record<string, T[keyof T]>)[key]
        : undefined;
}
