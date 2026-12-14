/**
 * One-off: set Task.projectId from Task.projectName for tasks created before modules existed.
 * Matches by exact project name (case-sensitive). Names shared by several projects are skipped
 * and reported — fix those by hand (edit the task and re-pick the project).
 *
 *   node scripts/backfillTaskProjectIds.js          # dry run (default) — prints what would change
 *   node scripts/backfillTaskProjectIds.js --apply  # writes
 */
// Use public DNS so mongodb+srv:// SRV lookups work on networks that refuse them (querySrv ECONNREFUSED)
require("dns").setServers(["8.8.8.8", "1.1.1.1"]);
require("dotenv").config();
const mongoose = require("mongoose");
const Project = require("../models/Project");
const Task = require("../models/Task");

const apply = process.argv.includes("--apply");

(async () => {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log(`DB: ${mongoose.connection.name} — ${apply ? "APPLY" : "dry run"}`);

    const projects = await Project.find().select("name");
    const byName = new Map();
    for (const p of projects) byName.set(p.name, [...(byName.get(p.name) ?? []), p._id]);

    let updated = 0;
    for (const [name, ids] of byName) {
        if (ids.length > 1) {
            console.log(`SKIP  "${name}" matches ${ids.length} projects`);
            continue;
        }
        const filter = { projectName: name, projectId: null };
        const n = await Task.countDocuments(filter);
        if (!n) continue;
        console.log(`${apply ? "SET " : "WOULD SET"}  ${n} task(s) "${name}" -> ${ids[0]}`);
        if (apply) await Task.updateMany(filter, { $set: { projectId: ids[0] } });
        updated += n;
    }
    console.log(`${apply ? "Updated" : "Would update"} ${updated} task(s).`);
    await mongoose.disconnect();
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
