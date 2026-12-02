const mongoose = require("mongoose");
const { resourceSchema, RESOURCE_TYPES } = require("./resourceSchema");

const projectSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        key: { type: String, trim: true, uppercase: true, default: "" },
        description: { type: String, trim: true, default: "" },
        status: {
            type: String,
            enum: ["planning", "active", "onHold", "completed"],
            default: "planning",
        },
        startDate: { type: Date },
        endDate: { type: Date },
        resources: { type: [resourceSchema], default: [] },
        members: {
            type: [{ type: mongoose.Schema.Types.ObjectId, ref: "TeamMember" }],
            default: [],
        },
    },
    { timestamps: true }
);

module.exports = mongoose.model("Project", projectSchema);
module.exports.RESOURCE_TYPES = RESOURCE_TYPES;
