const { isValidObjectId, Types } = require("mongoose");
const Module = require("../models/Module");
const Project = require("../models/Project");
const Task = require("../models/Task");
const AppError = require("../utils/AppError");
const asyncHandler = require("../utils/asyncHandler");
const sendResponse = require("../utils/response");
const STATUS = require("../utils/statusCodes");
const validate = require("../utils/validate");
const { createModuleSchema, updateModuleSchema } = require("../validators/schemas");
const { withModulePaths } = require("../utils/modulePath");

/* ---------------------------------------------------------------------
   Helpers
   --------------------------------------------------------------------- */

function assertValidId(id, label) {
    if (!isValidObjectId(id)) throw AppError.badRequest(`Invalid ${label} ID`);
}

// employees only ever see tasks assigned to them (same rule as taskController)
function taskScope(req) {
    return req.user?.role === "employee" ? { assignedMembers: req.user._id } : {};
}

// next `order` value among siblings so new nodes append to the end
async function nextOrder(projectId, parentId) {
    const last = await Module.findOne({ projectId, parentId }).sort({ order: -1 }).select("order");
    return last ? last.order + 1 : 0;
}

/**
 * Flat module list -> nested tree. taskCount on each node is rolled up
 * (own tasks + all descendants) so it matches what filtering by that module returns.
 * doneCount and overdueCount are rolled up the same way.
 */
function buildTree(modules, directCounts, directDone = new Map(), directOverdue = new Map()) {
    const nodes = new Map();
    for (const m of modules) {
        nodes.set(m._id.toString(), {
            _id: m._id,
            name: m.name,
            color: m.color,
            archived: !!m.archived,
            order: m.order,
            parentId: m.parentId,
            projectId: m.projectId,
            taskCount: directCounts.get(m._id.toString()) || 0,
            doneCount: directDone.get(m._id.toString()) || 0,
            overdueCount: directOverdue.get(m._id.toString()) || 0,
            children: [],
        });
    }

    const roots = [];
    for (const node of nodes.values()) {
        const parent = node.parentId && nodes.get(node.parentId.toString());
        if (parent) parent.children.push(node);
        else roots.push(node);
    }

    const sortAndRollUp = (list) => {
        list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
        for (const node of list) {
            sortAndRollUp(node.children);
            node.taskCount += node.children.reduce((sum, c) => sum + c.taskCount, 0);
            node.doneCount += node.children.reduce((sum, c) => sum + c.doneCount, 0);
            node.overdueCount += node.children.reduce((sum, c) => sum + c.overdueCount, 0);
        }
    };
    sortAndRollUp(roots);
    return roots;
}

/* ---------------------------------------------------------------------
   Controllers
   --------------------------------------------------------------------- */

// GET /api/projects/:projectId/modules
exports.getModuleTree = asyncHandler(async (req, res) => {
    const { projectId } = req.params;
    assertValidId(projectId, "project");
    // deadlines are stored as YYYY-MM-DD strings; "today" is the UTC date, same as the client's todayISO()
    const today = new Date().toISOString().split("T")[0];

    const [modules, counts] = await Promise.all([
        Module.find({
            projectId,
            ...(req.query.includeArchived === "1" ? {} : { archived: { $ne: true } }),
        }).lean(),
        Task.aggregate([
            {
                $match: {
                    projectId: new Types.ObjectId(projectId),
                    moduleId: { $ne: null },
                    ...taskScope(req),
                },
            },
            {
                $group: {
                    _id: "$moduleId",
                    count: { $sum: 1 },
                    done: { $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] } },
                    // overdue = not finished and the deadline has passed (same rule as the UI's isTaskOverdue)
                    overdue: {
                        $sum: {
                            $cond: [
                                { $and: [{ $ne: ["$status", "Completed"] }, { $lt: ["$deadline", today] }] },
                                1,
                                0,
                            ],
                        },
                    },
                },
            },
        ]),
    ]);

    const directCounts = new Map(counts.map((c) => [c._id.toString(), c.count]));
    const directDone = new Map(counts.map((c) => [c._id.toString(), c.done]));
    const directOverdue = new Map(counts.map((c) => [c._id.toString(), c.overdue]));
    const tree = buildTree(modules, directCounts, directDone, directOverdue);
    sendResponse(res, STATUS.OK, "Module tree fetched", {
        data: { modules: tree },
        metadata: { count: modules.length },
    });
});

// POST /api/projects/:projectId/modules
exports.createModule = asyncHandler(async (req, res) => {
    const { projectId } = req.params;
    assertValidId(projectId, "project");
    const payload = validate(createModuleSchema, req.body);

    if (!(await Project.exists({ _id: projectId }))) throw AppError.notFound("Project not found");

    const module = await Module.create({
        ...payload,
        projectId,
        parentId: null,
        ancestors: [],
        order: await nextOrder(projectId, null),
    });
    sendResponse(res, STATUS.CREATED, "Module created", { data: { module } });
});

// POST /api/modules/:id/submodules
exports.createSubmodule = asyncHandler(async (req, res) => {
    assertValidId(req.params.id, "module");
    const payload = validate(createModuleSchema, req.body);

    const parent = await Module.findById(req.params.id);
    if (!parent) throw AppError.notFound("Parent module not found");

    const module = await Module.create({
        ...payload,
        projectId: parent.projectId,
        parentId: parent._id,
        ancestors: [...parent.ancestors, parent._id],
        order: await nextOrder(parent.projectId, parent._id),
    });
    sendResponse(res, STATUS.CREATED, "Submodule created", { data: { module } });
});

// PUT /api/modules/:id
exports.updateModule = asyncHandler(async (req, res) => {
    assertValidId(req.params.id, "module");
    const payload = validate(updateModuleSchema, req.body);

    const module = await Module.findByIdAndUpdate(req.params.id, payload, {
        new: true,
        runValidators: true,
    });
    if (!module) throw AppError.notFound("Module not found");
    sendResponse(res, STATUS.OK, "Module updated", { data: { module } });
});

// DELETE /api/modules/:id  — removes the module and every descendant;
// tasks that pointed at any of them are kept but un-assigned from a module
exports.deleteModule = asyncHandler(async (req, res) => {
    assertValidId(req.params.id, "module");

    const module = await Module.findById(req.params.id);
    if (!module) throw AppError.notFound("Module not found");

    const descendants = await Module.find({ ancestors: module._id }).select("_id");
    const ids = [module._id, ...descendants.map((d) => d._id)];

    await Task.updateMany({ moduleId: { $in: ids } }, { $set: { moduleId: null } });
    await Module.deleteMany({ _id: { $in: ids } });

    sendResponse(res, STATUS.OK, "Module deleted", { metadata: { deleted: ids.length } });
});

// GET /api/modules/:id/tasks  — tasks in this module or any descendant
exports.getModuleTasks = asyncHandler(async (req, res) => {
    assertValidId(req.params.id, "module");

    const module = await Module.findById(req.params.id).select("_id");
    if (!module) throw AppError.notFound("Module not found");

    const descendants = await Module.find({ ancestors: module._id }).select("_id");
    const ids = [module._id, ...descendants.map((d) => d._id)];

    const tasks = await Task.find({ moduleId: { $in: ids }, ...taskScope(req) })
        .populate("assignedMembers", "name workingEmail")
        .sort({ deadline: 1 });

    sendResponse(res, STATUS.OK, "Module tasks fetched", {
        data: { tasks: await withModulePaths(tasks) },
        metadata: { count: tasks.length },
    });
});

// POST /api/modules/:id/move  body { parentId: id|null, index?: number }
// Re-parents (same project only) and/or reorders among the new siblings.
exports.moveModule = asyncHandler(async (req, res) => {
    assertValidId(req.params.id, "module");
    const { parentId = null, index } = req.body || {};
    if (parentId !== null) assertValidId(parentId, "parent module");
    if (index !== undefined && (!Number.isInteger(index) || index < 0)) {
        throw AppError.badRequest("index must be a non-negative integer");
    }

    const module = await Module.findById(req.params.id);
    if (!module) throw AppError.notFound("Module not found");

    let newAncestors = [];
    if (parentId) {
        const parent = await Module.findById(parentId);
        if (!parent) throw AppError.notFound("Parent module not found");
        if (String(parent.projectId) !== String(module.projectId)) {
            throw AppError.badRequest("Cannot move a module to another project");
        }
        if (parent._id.equals(module._id) || parent.ancestors.some((a) => a.equals(module._id))) {
            throw AppError.badRequest("Cannot move a module into itself or its own submodule");
        }
        newAncestors = [...parent.ancestors, parent._id];
    }

    const oldAncestors = module.ancestors;
    const reparented = String(module.parentId || "") !== String(parentId || "");
    if (reparented) {
        // rewrite the path prefix of the whole subtree
        const subtree = await Module.find({ ancestors: module._id });
        const cut = oldAncestors.length;
        await Promise.all(
            subtree.map((d) =>
                Module.updateOne({ _id: d._id }, { ancestors: [...newAncestors, ...d.ancestors.slice(cut)] })
            )
        );
        module.parentId = parentId;
        module.ancestors = newAncestors;
        await module.save();
    }

    // renumber siblings 0..n-1 with the module at `index` (default: end)
    const siblings = await Module.find({ projectId: module.projectId, parentId, _id: { $ne: module._id } })
        .sort({ order: 1, name: 1 })
        .select("_id");
    const ids = siblings.map((s) => s._id);
    ids.splice(index === undefined ? ids.length : Math.min(index, ids.length), 0, module._id);
    await Module.bulkWrite(ids.map((_id, i) => ({ updateOne: { filter: { _id }, update: { order: i } } })));

    sendResponse(res, STATUS.OK, "Module moved", { data: { module: await Module.findById(module._id) } });
});

// POST /api/modules/:id/archive | /unarchive — cascades to every descendant
exports.archiveModule = asyncHandler(async (req, res) => {
    assertValidId(req.params.id, "module");
    const archived = req.path.endsWith("/archive");

    const module = await Module.findById(req.params.id);
    if (!module) throw AppError.notFound("Module not found");

    if (!archived && module.parentId && (await Module.exists({ _id: module.parentId, archived: true }))) {
        throw AppError.badRequest("Restore the parent module first");
    }

    const descendants = await Module.find({ ancestors: module._id }).select("_id");
    const ids = [module._id, ...descendants.map((d) => d._id)];
    await Module.updateMany({ _id: { $in: ids } }, { $set: { archived } });

    sendResponse(res, STATUS.OK, archived ? "Module archived" : "Module restored", {
        metadata: { affected: ids.length },
    });
});
