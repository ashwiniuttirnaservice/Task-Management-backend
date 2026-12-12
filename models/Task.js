const mongoose = require("mongoose");
const { resourceSchema } = require("./resourceSchema");

const TaskSchema = new mongoose.Schema(
    {
        assignedMembers: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: "TeamMember",
            },
        ],
        projectName: {
            type: String,
            trim: true,
            default: "",
        },
        // Added alongside projectName (kept for backwards compat)
        projectId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Project",
            default: null,
        },
        moduleId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Module",
            default: null,
        },
        title: {
            type: String,
            required: [true, "Task title is required"],
            trim: true,
        },
        description: {
            type: String,
            required: [true, "Task description is required"],
            trim: true,
        },
        priority: {
            type: String,
            enum: ["High", "Medium", "Low"],
            default: "Medium",
        },
        status: {
            type: String,
            enum: ["Pending", "In Progress", "Completed"],
            default: "Pending",
        },
        // Stored as YYYY-MM-DD strings to match the <input type="date"> values
        // coming straight from the frontend — this keeps lexical sorting valid
        // and avoids timezone drift that a Date type would introduce.
        startDate: {
            type: String,
            required: [true, "Start date is required"],
        },
        deadline: {
            type: String,
            required: [true, "Deadline is required"],
        },
        // Stored as HH:mm strings to match <input type="time"> values, same
        // reasoning as startDate/deadline above
        startTime: {
            type: String,
            required: [true, "Start time is required"],
        },
        endTime: {
            type: String,
            required: [true, "End time is required"],
        },
        // Attachments: links + uploaded files (image / pdf / video / excel / docs)
        resources: { type: [resourceSchema], default: [] },
    },
    { timestamps: true }
);

// Helpful indexes for the filters/sorts the dashboard performs most often
TaskSchema.index({ assignedMembers: 1 });
TaskSchema.index({ status: 1 });
TaskSchema.index({ priority: 1 });
TaskSchema.index({ deadline: 1 });
TaskSchema.index({ moduleId: 1 });
TaskSchema.index({ projectId: 1 });

module.exports = mongoose.model("Task", TaskSchema);
