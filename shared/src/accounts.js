import { z } from 'zod';

/**
 * Account schemas (requirements.md FR-A*, FR-M1), used by the API
 * (authoritative) and by the SPA forms (feedback).
 */

export const ROLES = Object.freeze(['ATTENDEE', 'ORGANIZER', 'ADMIN']);

export const PASSWORD_MIN_LENGTH = 10;
/** Upper bound so nobody can make the server hash megabytes. */
export const PASSWORD_MAX_LENGTH = 128;

const email = z
  .string()
  .trim()
  .max(254, 'E-mail is too long')
  .pipe(z.email('Enter a valid e-mail address'));

/** Any script is fine; control characters are not (PostgreSQL refuses NUL). */
const personName = (missing) =>
  z
    .string()
    .trim()
    .min(1, missing)
    .max(60, 'Use at most 60 characters')
    .regex(/^\P{Cc}*$/u, 'Contains an invalid character');

/** Unknown fields (for example `role`) are rejected, not silently dropped. */
export const registerSchema = z.strictObject({
  firstName: personName('Enter your first name'),
  lastName: personName('Enter your last name'),
  email,
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
    .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters`),
});

/**
 * The sign-up form: the same fields plus the repeated password. The repetition
 * only catches typing mistakes, so it stays in the browser and is not sent.
 */
export const signUpFormSchema = registerSchema
  .extend({ confirmPassword: z.string() })
  .refine((form) => form.password === form.confirmPassword, {
    path: ['confirmPassword'],
    message: 'The passwords do not match',
    // Checked even while other fields are still invalid, to show all problems at once.
    when: ({ value }) => typeof value?.password === 'string' && typeof value?.confirmPassword === 'string',
  });

/** Login does not repeat the password policy: a wrong password is just wrong. */
export const loginSchema = z.strictObject({
  email,
  password: z.string().min(1, 'Enter your password').max(PASSWORD_MAX_LENGTH, 'Password is too long'),
});

export const updateUserSchema = z
  .strictObject({
    role: z.enum(ROLES).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((changes) => changes.role !== undefined || changes.isActive !== undefined, {
    message: 'Provide role, isActive or both',
  });

/** What an admin sets for the whole site (FR-M4). */
export const updateSettingsSchema = z.strictObject({ registrationOpen: z.boolean() });
