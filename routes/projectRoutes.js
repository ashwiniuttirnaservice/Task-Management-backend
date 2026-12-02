const express = require("express");
const router = express.Router();
const { protect, requireRole } = require("../middleware/authMiddleware");
const upload = require("../middleware/upload");
const {
    getProjects,
    getProjectById,
    createProject,
    updateProject,
    deleteProject,
    addResources,
    removeResource,
} = require("../controllers/projectController");

const admin = requireRole("admin");

router.use(protect);

router.get("/", getProjects);
router.get("/:id", getProjectById);

router.post("/", admin, createProject);
router.put("/:id", admin, updateProject);
router.delete("/:id", admin, deleteProject);

// resources: links + files (image / pdf / video / excel / docs)
router.post("/:id/resources", admin, upload.array("projectFiles", 10), addResources);
router.delete("/:id/resources/:resourceId", admin, removeResource);

module.exports = router;
