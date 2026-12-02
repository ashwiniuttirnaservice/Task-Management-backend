const multer = require("multer");
const os = require("os");
const path = require("path");
const AppError = require("../utils/AppError");

// Put this at: backend/middleware/upload.js
// Files are written to the OS temp dir; awsUpload.js deletes them after upload.

const ALLOWED_MIME = new Set([
    // images
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/avif",
    "image/gif",
    "image/svg+xml",
    // pdf
    "application/pdf",
    // video
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "video/x-matroska",
    "video/x-msvideo",
    // excel / csv
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "text/csv",
    // word / ppt / txt
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/plain",
]);

// AWS folder by multer field name (same idea as getFolderPath in the Exam backend).
// Each module posts its files under its own field name.
const getFolderPath = (fieldname) => {
    switch (fieldname) {
        case "projectFiles":
            return "uttirna-task/upload/project";
        case "taskFiles":
            return "uttirna-task/upload/task";
        default:
            throw new Error(`Invalid file field: ${fieldname}`);
    }
};

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, os.tmpdir()),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname || "");
        cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    },
});

const upload = multer({
    storage,
    limits: { fileSize: 200 * 1024 * 1024, files: 10 }, // 200MB per file (videos), 10 files
    fileFilter: (req, file, cb) => {
        if (!ALLOWED_MIME.has(file.mimetype)) {
            return cb(AppError.badRequest(`Unsupported file type: ${file.mimetype}`));
        }
        cb(null, true);
    },
});

module.exports = upload;
module.exports.getFolderPath = getFolderPath;
