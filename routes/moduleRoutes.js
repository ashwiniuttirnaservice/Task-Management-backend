const express = require("express");
const router = express.Router();
const { protect, requireRole } = require("../middleware/authMiddleware");
const {
    getModuleTree,
    createModule,
    createSubmodule,
    updateModule,
    deleteModule,
    moveModule,
    archiveModule,
    getModuleTasks,
} = require("../controllers/moduleController");

const admin = requireRole("admin");

router.use(protect);

// Full paths live here (router is mounted at /api) because the resource spans
// two prefixes: /api/projects/... and /api/modules/...
router.get("/projects/:projectId/modules", getModuleTree);
router.post("/projects/:projectId/modules", admin, createModule);

router.post("/modules/:id/submodules", admin, createSubmodule);
router.put("/modules/:id", admin, updateModule);
router.delete("/modules/:id", admin, deleteModule);
router.post("/modules/:id/move", admin, moveModule);
router.post("/modules/:id/archive", admin, archiveModule);
router.post("/modules/:id/unarchive", admin, archiveModule);
router.get("/modules/:id/tasks", getModuleTasks);

module.exports = router;
