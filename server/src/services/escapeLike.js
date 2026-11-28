/** Escapes LIKE wildcards so a search for `_` or `%` is taken literally. */
export const escapeLike = (text) => text.replace(/[\\%_]/g, '\\$&');
