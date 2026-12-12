const mongoose = require("mongoose");

const moduleSchema = new mongoose.Schema(
    {
        name: { type: String, required: [true, "Module name is required"], trim: true },
        projectId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            required: [true, "Project is required"],
        },
        parentId: { type: mongoose.Schema.Types.ObjectId, ref: "Module", default: null },
        // Materialized path: every ancestor id from root down to the immediate parent.
        // Lets us fetch all descendants of X with a single `{ ancestors: X }` query.
        ancestors: {
            type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Module" }],
            default: [],
        },
        order: { type: Number, default: 0 },
        color: { type: String, trim: true, default: "" },
        archived: { type: Boolean, default: false },
    },
    { timestamps: true }
);

moduleSchema.index({ projectId: 1 });
moduleSchema.index({ parentId: 1 });
moduleSchema.index({ projectId: 1, parentId: 1 });
// ancestors is queried to find descendants (delete, task filter)
moduleSchema.index({ ancestors: 1 });

module.exports = mongoose.model("Module", moduleSchema);
