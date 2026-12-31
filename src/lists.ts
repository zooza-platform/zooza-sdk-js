/** A page of a list. `total` and the records are always there: the SDK checks them on every answer. */
export type ListPage<T, K extends string> = Omit<T, "total" | K> & {
  total: number;
} & { [P in K]: ListItem<T, K>[] };

export type ListItem<T, K extends string> = K extends keyof T ? (NonNullable<T[K]> extends readonly (infer I)[] ? I : never) : never;
