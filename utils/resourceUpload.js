// backend/utils/resourceUpload.js
// Shared by projectController AND taskController.
const fs = require("fs");
const AppError = require("./AppError");
const uploadToAws = require("./awsUpload");
const { getFolderPath } = require("../middleware/upload");
const { RESOURCE_TYPES } = require("../models/resourceSchema");

const isHttpUrl = (v) => typeof v === "string" && /^https?:\/\//i.test(v.trim());

// The upload proxy response shape isn't fixed — find the first http(s) URL in it
function extractUrl(data) {
    if (!data) return "";
    if (typeof data === "string") return isHttpUrl(data) ? data.trim() : "";
    if (Array.isArray(data)) {
        for (const item of data) {
            const u = extractUrl(item);
            if (u) return u;
        }
        return "";
    }
    if (typeof data === "object") {
        for (const key of [
            "url",
            "fileUrl",
            "file_url",
            "location",
            "Location",
            "link",
            "publicUrl",
            "cdnUrl",
            "s3Url",
            "path",
        ]) {
            if (isHttpUrl(data[key])) return data[key].trim();
        }
        for (const v of Object.values(data)) {
            const u = extractUrl(v);
            if (u) return u;
        }
    }
    return "";
}

// Derive resource type from mimetype so the client doesn't have to send it
function detectResourceType(mimetype = "", originalName = "") {
    const name = originalName.toLowerCase();
    if (mimetype.startsWith("image/")) return "image";
    if (mimetype.startsWith("video/")) return "video";
    if (mimetype === "application/pdf") return "pdf";
    if (
        mimetype.includes("spreadsheetml") ||
        mimetype === "application/vnd.ms-excel" ||
        mimetype === "text/csv" ||
        /\.(xlsx|xls|csv)$/.test(name)
    )
        return "excel";
    return "document";
}

function cleanupTempFiles(files = []) {
    for (const f of files) {
        if (f?.path && fs.existsSync(f.path)) {
            try {
                fs.unlinkSync(f.path);
            } catch (_) {
                /* ignore */
            }
        }
    }
}

/**
 * Turns a multipart request (files + optional link url) into resource sub-documents.
 * Files are uploaded to AWS (images compressed). Throws AppError on bad input.
 */
async function buildResourcesFromRequest({ files = [], body = {} }) {
    const { title = "", type, category = "", description = "" } = body;
    const url = (body.url || "").trim();

    if (!files.length && !url) {
        throw AppError.badRequest("Provide at least one file or a link URL");
    }
    if (url) {
        try {
            new URL(url);
        } catch {
            throw AppError.badRequest("Enter a valid URL");
        }
    }
    const safeType = RESOURCE_TYPES.includes(type) ? type : undefined;

    const resources = [];

    if (url) {
        resources.push({
            title: title || url,
            type: safeType || "link",
            category,
            description,
            source: "link",
            url,
        });
    }

    const uploaded = await Promise.all(
        files.map((file) =>
            uploadToAws({
                file,
                fileName: `resource_${Date.now()}_${Math.round(Math.random() * 1e6)}`,
                folderName: getFolderPath(file.fieldname),
            })
        )
    );

    uploaded.forEach((result, i) => {
        const file = files[i];
        const fileUrl = extractUrl(result.data);
        if (!fileUrl) {
            console.error("AWS upload response had no URL:", JSON.stringify(result.data));
            throw AppError.badRequest("Upload succeeded but no file URL was returned");
        }
        resources.push({
            title: files.length === 1 && title ? title : file.originalname,
            type:
                files.length === 1 && safeType
                    ? safeType
                    : detectResourceType(file.mimetype, file.originalname),
            category,
            description,
            source: "upload",
            url: fileUrl,
            fileName: file.originalname,
            mimeType: result.mimeType,
            size: result.size,
        });
    });

    return resources;
}

module.exports = { buildResourcesFromRequest, cleanupTempFiles, detectResourceType, extractUrl };
