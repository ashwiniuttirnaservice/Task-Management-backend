// backend/models/resourceSchema.js
// Shared sub-document used by Project.resources AND Task.resources
const mongoose = require("mongoose");

const RESOURCE_TYPES = [
    "repository",
    "document",
    "deployment",
    "design",
    "reference",
    "image",
    "pdf",
    "video",
    "excel",
    "link",
    "other",
];

const resourceSchema = new mongoose.Schema(
    {
        title: { type: String, trim: true, default: "" },
        type: { type: String, enum: RESOURCE_TYPES, default: "other" },
        category: { type: String, trim: true, default: "" },
        // "link" = plain URL added by user, "upload" = file stored on AWS
        source: { type: String, enum: ["link", "upload"], default: "link" },
        url: { type: String, trim: true, default: "" },
        description: { type: String, trim: true, default: "" },
        // file metadata (only for source === "upload")
        fileName: { type: String, trim: true, default: "" },
        mimeType: { type: String, trim: true, default: "" },
        size: { type: Number, default: 0 }, // bytes (after compression for images)
    },
    { _id: true, timestamps: true }
);

module.exports = { resourceSchema, RESOURCE_TYPES };
