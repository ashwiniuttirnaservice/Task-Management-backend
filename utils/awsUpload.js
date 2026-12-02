const FormData = require("form-data");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { compressImage } = require("./imageCompressor");

const mimeToExt = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/gif": "gif",
    "image/svg+xml": "svg",
    "application/pdf": "pdf",
    // video
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "video/x-matroska": "mkv",
    "video/x-msvideo": "avi",
    // excel / csv
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "text/csv": "csv",
    // word / ppt (documents)
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.ms-powerpoint": "ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "text/plain": "txt",
};

/**
 * Uploads one multer file to the AWS upload proxy.
 * Images are compressed to ~100KB first; everything else is streamed untouched.
 * The temp file is always deleted afterwards.
 *
 * @param {string} folderName  full AWS folder (see getFolderPath in middleware/upload.js)
 * @returns {Promise<{ data: any, mimeType: string, size: number, extension: string }>}
 */
async function uploadToAws({ file, fileName, folderName }) {
    try {
        if (!file?.path) throw new Error("No file path provided");

        let detectedExt =
            mimeToExt[file.mimetype] ||
            path
                .extname(file.originalname || "")
                .replace(".", "")
                .toLowerCase() ||
            "bin";

        const compressed = await compressImage(file.path, file.mimetype);

        let uploadBody;
        let contentType = file.mimetype || "application/octet-stream";
        let size = file.size || 0;

        if (compressed) {
            uploadBody = compressed.buffer;
            contentType = compressed.mimeType;
            detectedExt = compressed.extension;
            size = compressed.buffer.length;
        } else {
            uploadBody = fs.createReadStream(file.path);
        }

        const formData = new FormData();
        formData.append("fileName", fileName);
        formData.append("folderName", folderName);
        formData.append("fileExtension", detectedExt);
        formData.append("uploadFile", uploadBody, {
            filename: file.originalname || `${fileName}.${detectedExt}`,
            contentType,
        });
        formData.append("extras", JSON.stringify({ appId: 1 }));

        const response = await axios.post(
            "https://aws-upload.uttirna.in/api/aws/upload",
            formData,
            {
                headers: formData.getHeaders(),
                maxBodyLength: Infinity,
                maxContentLength: Infinity,
                timeout: 5 * 60 * 1000, // videos can be big
            }
        );

        return {
            data: response.data?.data,
            mimeType: contentType,
            size,
            extension: detectedExt,
        };
    } catch (error) {
        console.error("AWS Upload Error:", error.response?.data || error.message);
        throw new Error("Failed to upload file to AWS");
    } finally {
        if (file?.path && fs.existsSync(file.path)) {
            try {
                fs.unlinkSync(file.path);
            } catch (cleanupError) {
                console.error("Failed to delete temp file:", cleanupError.message);
            }
        }
    }
}

module.exports = uploadToAws;
