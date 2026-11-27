/**
 * Turns `[{ field: 'body.email', issue }]` into `{ email: issue }`, keeping the
 * first problem of each field.
 */
export function fieldErrors(details) {
  const errors = {};
  for (const { field, issue } of details) errors[field.replace(/^body\./, '')] ??= issue;
  return errors;
}

/** The same for the issues of a failed Zod check. */
export const zodErrors = (error) =>
  fieldErrors(error.issues.map((issue) => ({ field: issue.path.join('.'), issue: issue.message })));
