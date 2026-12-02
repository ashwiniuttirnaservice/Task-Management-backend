const mongoose = require("mongoose");
const Task = require("../models/Task");
const AppError = require("../utils/AppError");
const asyncHandler = require("../utils/asyncHandler");
const sendResponse = require("../utils/response");
const STATUS = require("../utils/statusCodes");
const validate = require("../utils/validate");
const emailService = require("../services/zeptoemailService");
const TeamMember = require("../models/TeamMember");
const { buildResourcesFromRequest, cleanupTempFiles } = require("../utils/resourceUpload");
const {
    createTaskSchema,
    updateTaskSchema,
    updateStatusSchema,
    taskQuerySchema,
} = require("../validators/schemas");

/* ---------------------------------------------------------------------
   Helpers
   --------------------------------------------------------------------- */

function computeStats(list) {
    const total = list.length;
    const completed = list.filter((t) => t.status === "Completed").length;
    const pending = list.filter((t) => t.status === "Pending").length;
    const inProgress = list.filter((t) => t.status === "In Progress").length;
    const rate = total ? Math.round((completed / total) * 100) : 0;
    return { total, completed, pending, inProgress, rate };
}

function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
}

function getRangeBounds(range) {
    const today = startOfToday();
    let start;
    if (range === "weekly") {
        start = new Date(today);
        start.setDate(today.getDate() - today.getDay()); // Sunday of this week
    } else {
        start = new Date(today); // daily
    }
    const end = new Date(today);
    end.setHours(23, 59, 59, 999);
    return { start, end };
}

function isValidObjectId(id) {
    return mongoose.Types.ObjectId.isValid(id);
}

// user-typed search text must not be treated as a regex (invalid patterns would throw -> 500)
function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// employees only ever see / touch tasks assigned to them
function isEmployee(req) {
    return req.user?.role === "employee";
}

function isAssignedTo(task, userId) {
    return (task.assignedMembers || []).some((m) => (m._id ?? m).toString() === userId.toString());
}

// scope filter for stats / reports
function scopeFilter(req) {
    return isEmployee(req) ? { assignedMembers: req.user._id } : {};
}

/* ---------------------------------------------------------------------
   Controllers
   --------------------------------------------------------------------- */

// GET /api/tasks  — supports optional ?member=&project=&priority=&status=&search=
exports.getTasks = asyncHandler(async (req, res) => {
    const { members, projects, memberStatus, priority, status, search } = validate(
        taskQuerySchema,
        req.query
    );
    const query = {};

    if (isEmployee(req)) {
        // Employees can only see their own tasks regardless of query params
        query.assignedMembers = req.user._id;
    } else {
        let ids = members; // array of id strings, or undefined

        // Active / Inactive filter: based on the assigned member's isActive flag
        // (members without the flag count as active)
        if (memberStatus) {
            const statusFilter =
                memberStatus === "active" ? { isActive: { $ne: false } } : { isActive: false };
            const statusIds = (await TeamMember.find(statusFilter).distinct("_id")).map(String);
            // when members are also picked, keep only the picked members with that status
            ids = ids ? ids.filter((id) => statusIds.includes(id)) : statusIds;
        }

        // $in with an empty array correctly matches nothing
        if (ids) query.assignedMembers = { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) };
    }

    // multi-select projects
    if (projects?.length) query.projectName = { $in: projects };
    if (priority?.length) query.priority = { $in: priority };
    if (status?.length) query.status = { $in: status };
    if (search) {
        const regex = new RegExp(escapeRegex(search), "i");
        query.$or = [{ title: regex }, { projectName: regex }, { description: regex }];
    }

    const tasks = await Task.find(query)
        .populate("assignedMembers", "name position _id")
        .sort({ createdAt: -1 });
    sendResponse(res, STATUS.OK, "Tasks fetched", {
        data: { tasks },
        metadata: { count: tasks.length },
    });
});

// GET /api/tasks/:id
exports.getTaskById = asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw AppError.badRequest("Invalid task id");
    const task = await Task.findById(req.params.id).populate(
        "assignedMembers",
        "name position _id"
    );
    if (!task) throw AppError.notFound("Task not found");
    if (isEmployee(req) && !isAssignedTo(task, req.user._id)) {
        throw AppError.notFound("Task not found");
    }
    sendResponse(res, STATUS.OK, "Task fetched", { data: { task } });
});

// POST /api/tasks
exports.createTask = asyncHandler(async (req, res) => {
    const data = validate(createTaskSchema, req.body);
    const task = await Task.create(data);
    const populated = await task.populate("assignedMembers", "name workingEmail _id");
    sendResponse(res, STATUS.CREATED, "Task created", { data: { task: populated } });
    // fire-and-forget — notify all assigned members
    (populated.assignedMembers || []).forEach((member) => {
        if (member?.workingEmail) {
            emailService.sendTaskAssignedEmail({
                employeeName: member.name,
                workingEmail: member.workingEmail,
                taskTitle: data.title,
                deadline: data.deadline,
            });
        }
    });
});

// PUT /api/tasks/:id  — full update (used by the edit form)
exports.updateTask = asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw AppError.badRequest("Invalid task id");
    const data = validate(updateTaskSchema, req.body);
    const task = await Task.findByIdAndUpdate(req.params.id, data, {
        new: true,
        runValidators: true,
    }).populate("assignedMembers", "name position _id");
    if (!task) throw AppError.notFound("Task not found");
    sendResponse(res, STATUS.OK, "Task updated", { data: { task } });
});

// PATCH /api/tasks/:id/status  — quick status-only update
exports.updateStatus = asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw AppError.badRequest("Invalid task id");
    const { status } = validate(updateStatusSchema, req.body);

    const existing = await Task.findById(req.params.id);
    if (!existing) throw AppError.notFound("Task not found");
    // an employee may only change the status of a task assigned to them
    if (isEmployee(req) && !isAssignedTo(existing, req.user._id)) {
        throw AppError.notFound("Task not found");
    }

    existing.status = status;
    await existing.save();
    sendResponse(res, STATUS.OK, "Status updated", { data: { task: existing } });
});

// DELETE /api/tasks/:id
exports.deleteTask = asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw AppError.badRequest("Invalid task id");
    const task = await Task.findByIdAndDelete(req.params.id);
    if (!task) throw AppError.notFound("Task not found");
    sendResponse(res, STATUS.OK, "Task deleted", { data: { task } });
});

// DELETE /api/tasks  — clear all (used by the "Clear All Data" sidebar action)
exports.deleteAllTasks = asyncHandler(async (req, res) => {
    const result = await Task.deleteMany({});
    sendResponse(res, STATUS.OK, "All tasks deleted", {
        metadata: { deletedCount: result.deletedCount },
    });
});

// GET /api/tasks/stats/summary  — dashboard stat cards + completion ring
exports.getStatsSummary = asyncHandler(async (req, res) => {
    const tasks = await Task.find(scopeFilter(req));
    sendResponse(res, STATUS.OK, "Stats fetched", {
        data: { stats: computeStats(tasks) },
    });
});

// GET /api/tasks/report/:range  — range = "daily" | "weekly"
exports.getReport = asyncHandler(async (req, res) => {
    const range = req.params.range === "weekly" ? "weekly" : "daily";
    const { start, end } = getRangeBounds(range);

    // populate so the report shows member names, not raw ids
    const tasks = await Task.find(scopeFilter(req)).populate(
        "assignedMembers",
        "name position _id"
    );
    const inRange = tasks.filter((t) => {
        const s = new Date(t.startDate + "T00:00:00");
        const d = new Date(t.deadline + "T00:00:00");
        return s <= end && d >= start;
    });

    sendResponse(res, STATUS.OK, "Report fetched", {
        data: { tasks: inRange, stats: computeStats(inRange) },
        metadata: { range, rangeStart: start, rangeEnd: end },
    });
});

/* ---------------------------------------------------------------------
   Attachments (links + uploaded files)
   --------------------------------------------------------------------- */

// POST /api/tasks/:id/resources   (multipart/form-data)
// fields: files (0..10), title, type, description, url
exports.addResources = asyncHandler(async (req, res) => {
    const files = req.files || [];
    try {
        if (!isValidObjectId(req.params.id)) throw AppError.badRequest("Invalid task id");
        const task = await Task.findById(req.params.id);
        if (!task) throw AppError.notFound("Task not found");

        const newResources = await buildResourcesFromRequest({
            files,
            body: req.body,
        });

        task.resources.push(...newResources);
        await task.save();

        const added = task.resources.slice(-newResources.length);
        sendResponse(res, STATUS.CREATED, "Attachments added", {
            data: { resources: added },
            metadata: { count: added.length },
        });
    } catch (err) {
        cleanupTempFiles(files);
        throw err;
    }
});

// DELETE /api/tasks/:id/resources/:resourceId
exports.removeResource = asyncHandler(async (req, res) => {
    const { id, resourceId } = req.params;
    if (!isValidObjectId(id)) throw AppError.badRequest("Invalid task id");
    if (!isValidObjectId(resourceId)) throw AppError.badRequest("Invalid resource id");

    const task = await Task.findById(id);
    if (!task) throw AppError.notFound("Task not found");

    const resource = task.resources.id(resourceId);
    if (!resource) throw AppError.notFound("Attachment not found");

    resource.deleteOne();
    await task.save();
    sendResponse(res, STATUS.OK, "Attachment removed");
});
