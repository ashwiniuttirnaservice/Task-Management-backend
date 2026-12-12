const Module = require("../models/Module");

/**
 * Adds `moduleName` (leaf) and `modulePath` (names root -> leaf) to tasks.
 * Accepts a mongoose doc / plain object or an array of them; always returns plain objects.
 * Two queries total regardless of how many tasks: modules by id, then their ancestors' names.
 */
async function withModulePaths(input) {
    const list = Array.isArray(input) ? input : [input];
    const plain = list.map((t) => (t && typeof t.toObject === "function" ? t.toObject() : t));

    const ids = [...new Set(plain.map((t) => t?.moduleId && String(t.moduleId)).filter(Boolean))];
    const byId = new Map();
    if (ids.length) {
        const mods = await Module.find({ _id: { $in: ids } })
            .select("name ancestors")
            .lean();
        const ancestorIds = [...new Set(mods.flatMap((m) => m.ancestors.map(String)))];
        const ancestors = ancestorIds.length
            ? await Module.find({ _id: { $in: ancestorIds } })
                  .select("name")
                  .lean()
            : [];
        const nameOf = new Map(ancestors.map((a) => [String(a._id), a.name]));
        for (const m of mods) {
            byId.set(String(m._id), [...m.ancestors.map((a) => nameOf.get(String(a))).filter(Boolean), m.name]);
        }
    }

    const out = plain.map((t) => {
        const path = t?.moduleId ? byId.get(String(t.moduleId)) : null;
        return path ? { ...t, moduleName: path[path.length - 1], modulePath: path } : { ...t, moduleName: "", modulePath: [] };
    });
    return Array.isArray(input) ? out : out[0];
}

module.exports = { withModulePaths };
