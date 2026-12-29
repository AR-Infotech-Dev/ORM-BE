import multer from "multer";

export const uploadImages = (name, maxFiles = 1) => {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: (req, file, callback) => {
      if (["image/png", "image/jpeg", "image/webp"].includes(String(file.mimetype || "").toLowerCase())) {
        callback(null, true);
        return;
      }
      callback(new Error(`Only PNG, JPG and WebP ${name} images are allowed`));
    }
  });
  const receive = maxFiles === 1 ? upload.single(name) : upload.array(name, maxFiles);
  return (req, res, next) =>
    receive(req, res, (error) => {
      if (error) error.status = 400;
      next(error);
    });
};
export const getImageExtension = (file = {}) => {
  const mime = String(file.mimetype || "").toLowerCase();
  if (mime === "image/png") return ".png";
  if (mime === "image/webp") return ".webp";
  if (mime === "image/svg+xml") return ".svg";
  return ".jpg";
};
export const parseStoredFiles = (value) => {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};
