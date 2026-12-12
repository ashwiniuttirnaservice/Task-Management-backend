const mongoose = require("mongoose");
const Task = require("../models/Task");
const Module = require("../models/Module");
const Project = require("../models/Project");
const { withModulePaths } = require("../utils/modulePath");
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

/**
 * Keeps projectId / moduleId / projectName consistent on create + update (mutates `data`).
 *  - a module always belongs to exactly one project, so it decides projectId
 *  - choosing a different project (or clearing it) drops the old module
 *  - projectName stays in sync with the project's name (legacy field)
 * `existing` is the current task on update, undefined on create.
 */
async function resolveProjectAndModule(data, existing) {
    const touched = data.projectId !== undefined || data.moduleId !== undefined;
    if (!touched) return;

    if (data.projectId === null) {
        // clearing the project clears the module; asking for both at once is contradictory
        if (data.moduleId) throw AppError.badRequest("A module requires a project");
        data.moduleId = null;
    }

    if (data.moduleId) {
        const mod = await Module.findById(data.moduleId).select("projectId archived");
        if (!mod) throw AppError.badRequest("Module not found");
        if (mod.archived && String(existing?.moduleId) !== String(mod._id)) {
            throw AppError.badRequest("Module is archived");
        }
        if (data.projectId && String(data.projectId) !== String(mod.projectId)) {
            throw AppError.badRequest("Module does not belong to the selected project");
        }
        data.projectId = mod.projectId;
    } else if (
        data.moduleId === undefined &&
        data.projectId &&
        existing?.moduleId &&
        String(data.projectId) !== String(existing.projectId)
    ) {
        data.moduleId = null; // moved to another project: old module no longer applies
    }

    if (data.projectId) {
        const project = await Project.findById(data.projectId).select("name");
        if (!project) throw AppError.badRequest("Project not found");
        data.projectName = project.name;
    }
}

/* ---------------------------------------------------------------------
   Controllers
   --------------------------------------------------------------------- */

// GET /api/tasks  — supports optional ?member=&project=&priority=&status=&search=
exports.getTasks = asyncHandler(async (req, res) => {
    const { members, projects, memberStatus, priority, status, search, moduleId } = validate(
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
    // module filter includes every descendant submodule (materialized path)
    if (moduleId) {
        const descendants = await Module.find({ ancestors: moduleId }).select("_id");
        query.moduleId = { $in: [moduleId, ...descendants.map((d) => d._id)] };
    }
    if (priority?.length) query.priority = { $in: priority };
    if (status?.length) query.status = { $in: status };
    if (search) {
        const regex = new RegExp(escapeRegex(search), "i");
        // also match tasks whose module's name matches
        const matchingModules = await Module.find({ name: regex }).distinct("_id");
        query.$or = [
            { title: regex },
            { projectName: regex },
            { description: regex },
            ...(matchingModules.length ? [{ moduleId: { $in: matchingModules } }] : []),
        ];
    }

    const tasks = await Task.find(query)
        .populate("assignedMembers", "name position _id")
        .sort({ createdAt: -1 });
    sendResponse(res, STATUS.OK, "Tasks fetched", {
        data: { tasks: await withModulePaths(tasks) },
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
    sendResponse(res, STATUS.OK, "Task fetched", { data: { task: await withModulePaths(task) } });
});

// POST /api/tasks
exports.createTask = asyncHandler(async (req, res) => {
    const data = validate(createTaskSchema, req.body);
    await resolveProjectAndModule(data);
    const task = await Task.create(data);
    const populated = await task.populate("assignedMembers", "name workingEmail _id");
    sendResponse(res, STATUS.CREATED, "Task created", { data: { task: populated } });
    // fire-and-forget — notify all assigned members
    let modulePath = [];
    try {
        modulePath = (await withModulePaths(populated)).modulePath ?? [];
    } catch (err) {
        console.error("[Email] could not resolve module path:", err.message);
    }
    (populated.assignedMembers || []).forEach((member) => {
        if (member?.workingEmail) {
            emailService.sendTaskAssignedEmail({
                employeeName: member.name,
                workingEmail: member.workingEmail,
                taskTitle: data.title,
                deadline: data.deadline,
                projectName: data.projectName,
                modulePath,
            });
        }
    });
});

// PUT /api/tasks/:id  — full update (used by the edit form)
exports.updateTask = asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw AppError.badRequest("Invalid task id");
    const data = validate(updateTaskSchema, req.body);
    if (data.projectId !== undefined || data.moduleId !== undefined) {
        const existing = await Task.findById(req.params.id).select("projectId moduleId");
        if (!existing) throw AppError.notFound("Task not found");
        await resolveProjectAndModule(data, existing);
    }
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

// GET /api/tasks/report/modules[?projectId=]
// All-time rollup per module (a module's numbers include its submodules). Employees only count
// their own tasks. Modules with no tasks are omitted.
exports.getModuleReport = asyncHandler(async (req, res) => {
    const { projectId } = req.query;
    if (projectId && !isValidObjectId(projectId)) throw AppError.badRequest("Invalid project ID");

    const d = new Date();
    const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

    const taskFilter = { moduleId: { $ne: null }, ...scopeFilter(req) };
    if (projectId) taskFilter.projectId = new mongoose.Types.ObjectId(projectId);

    const [direct, modules] = await Promise.all([
        Task.aggregate([
            { $match: taskFilter },
            {
                $group: {
                    _id: "$moduleId",
                    total: { $sum: 1 },
                    completed: { $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] } },
                    inProgress: { $sum: { $cond: [{ $eq: ["$status", "In Progress"] }, 1, 0] } },
                    pending: { $sum: { $cond: [{ $eq: ["$status", "Pending"] }, 1, 0] } },
                    overdue: {
                        $sum: {
                            $cond: [
                                { $and: [{ $ne: ["$status", "Completed"] }, { $lt: ["$deadline", todayStr] }] },
                                1,
                                0,
                            ],
                        },
                    },
                },
            },
        ]),
        Module.find(projectId ? { projectId } : {})
            .select("name projectId ancestors")
            .lean(),
    ]);

    const projects = await Project.find().select("name").lean();
    const projectName = new Map(projects.map((p) => [String(p._id), p.name]));
    const mods = new Map(modules.map((m) => [String(m._id), m]));
    const blank = () => ({ total: 0, completed: 0, inProgress: 0, pending: 0, overdue: 0 });
    const rolled = new Map();
    const add = (id, c) => {
        const r = rolled.get(id) ?? blank();
        for (const k of Object.keys(r)) r[k] += c[k];
        rolled.set(id, r);
    };
    for (const c of direct) {
        const m = mods.get(String(c._id));
        if (!m) continue; // module filtered out (other project) or since deleted
        add(String(m._id), c);
        m.ancestors.forEach((a) => add(String(a), c)); // roll up into every ancestor
    }

    const rows = [...rolled.entries()]
        .map(([id, c]) => {
            const m = mods.get(id);
            const path = [...m.ancestors.map((a) => mods.get(String(a))?.name).filter(Boolean), m.name];
            return {
                moduleId: id,
                name: m.name,
                path,
                depth: m.ancestors.length,
                projectId: String(m.projectId),
                projectName: projectName.get(String(m.projectId)) ?? "",
                ...c,
                rate: c.total ? Math.round((c.completed / c.total) * 100) : 0,
            };
        })
        .sort((a, b) => a.projectName.localeCompare(b.projectName) || a.path.join("/").localeCompare(b.path.join("/")));

    sendResponse(res, STATUS.OK, "Module report fetched", {
        data: { modules: rows },
        metadata: { count: rows.length },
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
