export const generateUsername = (prefix) => {
  const cleanPrefix = prefix.trim().replace(/\s+/g, "_");
  const randomNumber = Math.floor(1000 + Math.random() * 9000);
  return `${cleanPrefix}${randomNumber}`;
};
