import bcrypt from "bcryptjs";

const SALT_ROUNDS = 10;

export function generatePassword(len, upper, nums, special) {
  const lower = "abcdefghijklmnopqrstuvwxyz";
  const upperChars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const numChars = "0123456789";
  const specialChars = "!@#$%^&*()-_=+[]{}|;:,.<>?";
  let chars = lower;

  if (upper) chars += upperChars;
  if (nums) chars += numChars;
  if (special) chars += specialChars;

  let pass = "";
  for (let i = 0; i < len; i++) {
    const randIdx = Math.floor(Math.random() * chars.length);
    pass += chars[randIdx];
  }

  return pass;
}
export function isPasswordHash(password = "") {
  return /^\$2[aby]\$\d{2}\$/.test(String(password || ""));
}

export async function hashPassword(password) {
  return bcrypt.hash(String(password), SALT_ROUNDS);
}

export async function verifyPassword(plainPassword, storedPassword) {
  if (!storedPassword) {
    return false;
  }

  if (isPasswordHash(storedPassword)) {
    return bcrypt.compare(String(plainPassword), String(storedPassword));
  }

  return String(plainPassword) === String(storedPassword);
}
