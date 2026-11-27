import { describe, expect, it } from 'vitest';
import { loginSchema, registerSchema, signUpFormSchema, updateUserSchema } from '../src/index.js';

const credentials = { email: 'ana@example.test', password: 'long enough pass' };
const valid = { firstName: 'Ana-Maria', lastName: 'Ștefănescu', ...credentials };

describe('account schemas', () => {
  it('FR-A1: accepts a valid sign-up and trims names and e-mail', () => {
    expect(registerSchema.parse({ ...valid, lastName: ' Ștefănescu ', email: '  ana@example.test ' })).toEqual(valid);
  });

  it.each([
    ['malformed e-mail', { ...valid, email: 'not-an-email' }],
    ['e-mail over 254 characters', { ...valid, email: `${'a'.repeat(250)}@example.test` }],
    ['short password', { ...valid, password: '123456789' }],
    ['very long password', { ...valid, password: 'x'.repeat(129) }],
    ['missing password', { ...valid, password: undefined }],
    ['blank first name', { ...valid, firstName: '   ' }],
    ['missing last name', { ...valid, lastName: undefined }],
    ['name over 60 characters', { ...valid, lastName: 'x'.repeat(61) }],
    ['name with a control character', { ...valid, firstName: 'An\0a' }],
  ])('FR-A1: rejects a %s', (_name, input) => {
    expect(registerSchema.safeParse(input).success).toBe(false);
  });

  it('FR-A3: a sign-up cannot carry a role', () => {
    expect(registerSchema.safeParse({ ...valid, role: 'ADMIN' }).success).toBe(false);
  });

  it('FR-A1: the sign-up form needs the same password twice', () => {
    const issues = (form) => signUpFormSchema.safeParse(form).error?.issues.map((issue) => issue.path[0]);
    expect(issues({ ...valid, confirmPassword: valid.password })).toBeUndefined();
    expect(issues({ ...valid, confirmPassword: 'something else' })).toEqual(['confirmPassword']);
    // Every problem is reported at once.
    expect(issues({ ...valid, email: 'nope', confirmPassword: '' })).toEqual(['email', 'confirmPassword']);
  });

  it('login does not reveal the password policy', () => {
    expect(loginSchema.safeParse({ ...credentials, password: 'x' }).success).toBe(true);
  });

  it('FR-M1: a user update needs a known role, an active flag or both', () => {
    expect(updateUserSchema.safeParse({ role: 'ORGANIZER' }).success).toBe(true);
    expect(updateUserSchema.safeParse({ isActive: false }).success).toBe(true);
    expect(updateUserSchema.safeParse({}).success).toBe(false);
    expect(updateUserSchema.safeParse({ role: 'ROOT' }).success).toBe(false);
    expect(updateUserSchema.safeParse({ email: 'x@example.test' }).success).toBe(false);
  });
});
