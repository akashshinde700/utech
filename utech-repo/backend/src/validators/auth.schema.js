'use strict';
const { z } = require('zod');

// emails are normalized (trim + lowercase) before validation, so
// 'Admin@Utech.local ' matches the stored 'admin@utech.local' account
const normalizedEmail = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
  z.string().email()
);

const loginSchema = z.object({
  email: normalizedEmail,
  password: z.string().min(6),
});

const registerSchema = z.object({
  name: z.string().min(2),
  email: normalizedEmail,
  password: z.string().min(8),
  phone: z.string().optional(),
  roleId: z.number().int().optional(),
});

const otpRequestSchema = z.object({
  email: normalizedEmail,
  purpose: z.enum(['login', 'reset', 'verify']).default('login'),
});

const otpVerifySchema = z.object({
  email: normalizedEmail,
  code: z.string().length(6),
  // Password reset must use the atomic completion route below; verifying a
  // reset code alone is not a successful recovery.
  purpose: z.enum(['login', 'verify']).default('login'),
});

const strongPassword = z.string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters')
  .refine((value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value), {
    message: 'Password must contain at least one letter and one number',
  })
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, {
    message: 'Password is too long for the configured password hash',
  });

const changePasswordSchema = z.object({
  currentPassword: z.string().min(6),
  newPassword: strongPassword,
});

const passwordResetSchema = z.object({
  email: normalizedEmail,
  code: z.string().length(6),
  newPassword: strongPassword,
});

module.exports = {
  loginSchema, registerSchema, otpRequestSchema, otpVerifySchema,
  changePasswordSchema, passwordResetSchema,
};
