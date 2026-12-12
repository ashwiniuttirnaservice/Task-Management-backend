const { z } = require("zod");

/* ---- reusable primitives ---- */
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be a date in YYYY-MM-DD format");

const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be a time in HH:MM format");

const objectIdStr = z
    .string()
    .trim()
    .regex(/^[a-f\d]{24}$/i, "Invalid ObjectId");

// optional ObjectId that may be cleared: "" / null -> null, undefined stays undefined
const nullableId = z.preprocess((v) => (v === "" ? null : v), objectIdStr.nullable().optional());

const optStr = z.preprocess((v) => (v == null ? "" : v), z.string().trim());

/* ---- shared resource (attachment) schema: used by tasks AND projects ----
   NOTE: must be defined BEFORE the task/project schemas that use it. */
const resourceSchema = z.object({
    // present only when editing an already-saved resource
    _id: z
        .string()
        .trim()
        .optional()
        .transform((v) => v || undefined),
    title: optStr,
    type: z.preprocess(
        (v) => v ?? "other",
        z.enum([
            "repository",
            "document",
            "deployment",
            "design",
            "reference",
            "image",
            "pdf",
            "video",
            "excel",
            "link",
            "other",
        ])
    ),
    category: optStr,
    source: z.preprocess((v) => v ?? "link", z.enum(["link", "upload"])),
    url: z.preprocess(
        (v) => (v == null ? "" : v),
        z.string().trim().url("Enter a valid URL").or(z.literal(""))
    ),
    description: optStr,
    // file metadata (set by the upload endpoint, echoed back when editing)
    fileName: optStr,
    mimeType: optStr,
    size: z.preprocess(
        (v) => (typeof v === "number" && !Number.isNaN(v) ? v : 0),
        z.number().min(0)
    ),
});

/* ---- task schemas ----
   startTime / endTime are REQUIRED: the Task model marks them required, so letting
   "" through here made Mongoose reject the save after validation had passed. */
exports.createTaskSchema = z
    .object({
        assignedMembers: z.array(objectIdStr).min(1, "Assign at least one member"),
        title: z.string().trim().min(1, "Task title is required"),
        description: z.string().trim().min(1, "Description is required"),
        projectName: z.string().trim().optional().default(""),
        projectId: nullableId,
        moduleId: nullableId,
        priority: z.enum(["High", "Medium", "Low"]).optional().default("Medium"),
        status: z.enum(["Pending", "In Progress", "Completed"]).optional().default("Pending"),
        startDate: dateStr,
        deadline: dateStr,
        startTime: timeStr,
        endTime: timeStr,
        resources: z.array(resourceSchema).optional().default([]),
    })
    .refine((v) => v.deadline >= v.startDate, {
        message: "Deadline cannot be earlier than the start date",
        path: ["deadline"],
    })
    .refine((v) => !(v.startDate === v.deadline && v.endTime <= v.startTime), {
        message: "End time must be after start time",
        path: ["endTime"],
    });

exports.updateTaskSchema = z
    .object({
        assignedMembers: z.array(objectIdStr).min(1).optional(),
        title: z.string().trim().min(1).optional(),
        description: z.string().trim().min(1).optional(),
        projectName: z.string().trim().optional(),
        projectId: nullableId,
        moduleId: nullableId,
        priority: z.enum(["High", "Medium", "Low"]).optional(),
        status: z.enum(["Pending", "In Progress", "Completed"]).optional(),
        startDate: dateStr.optional(),
        deadline: dateStr.optional(),
        startTime: timeStr.optional(),
        endTime: timeStr.optional(),
        resources: z.array(resourceSchema).optional(),
    })
    .refine((v) => !v.startDate || !v.deadline || v.deadline >= v.startDate, {
        message: "Deadline cannot be earlier than the start date",
        path: ["deadline"],
    })
    .refine(
        (v) =>
            !(
                v.startDate &&
                v.deadline &&
                v.startTime &&
                v.endTime &&
                v.startDate === v.deadline &&
                v.endTime <= v.startTime
            ),
        { message: "End time must be after start time", path: ["endTime"] }
    );

exports.updateStatusSchema = z.object({
    // `message` works in both zod v3 and v4 (errorMap was removed in v4)
    status: z.enum(["Pending", "In Progress", "Completed"], {
        message: "Status must be Pending, In Progress or Completed",
    }),
});

/* ---- query param schemas ---- */
// "a,b,c" -> ["a","b","c"] (undefined when empty)
const splitCsv = (v) =>
    v
        ? String(v)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
        : undefined;

exports.taskQuerySchema = z.object({
    // multi-select team members: ?members=id1,id2
    members: z.string().optional().transform(splitCsv).pipe(z.array(objectIdStr).optional()),
    // multi-select projects: ?projects=<encodeURIComponent(name)>,<...>
    // each name is URI-encoded by the client so a comma inside a name can't split it
    projects: z
        .string()
        .optional()
        .transform((v) =>
            splitCsv(v)?.map((s) => {
                try {
                    return decodeURIComponent(s);
                } catch {
                    return s;
                }
            })
        ),
    // filter by whether the ASSIGNED member is active or inactive
    memberStatus: z.enum(["active", "inactive"]).optional(),
    // multi-select: ?priority=High,Low  (a single value still works)
    priority: z
        .string()
        .optional()
        .transform(splitCsv)
        .pipe(z.array(z.enum(["High", "Medium", "Low"])).optional()),
    status: z
        .string()
        .optional()
        .transform(splitCsv)
        .pipe(z.array(z.enum(["Pending", "In Progress", "Completed"])).optional()),
    search: z.string().trim().optional(),
    // single module; descendants are expanded by the controller
    moduleId: objectIdStr.optional(),
});

/* ---- project schemas ---- */
exports.createProjectSchema = z.object({
    name: z.string().trim().min(1, "Project name is required"),
    description: optStr,
    status: z.preprocess(
        (v) => v ?? "planning",
        z.enum(["planning", "active", "onHold", "completed"])
    ),
    startDate: z.preprocess(
        (v) => (v == null ? "" : v),
        z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .or(z.literal(""))
    ),
    endDate: z.preprocess(
        (v) => (v == null ? "" : v),
        z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .or(z.literal(""))
    ),
    resources: z.array(resourceSchema).optional().default([]),
    members: z.array(objectIdStr).optional().default([]),
});

exports.updateProjectSchema = z.object({
    name: z.string().trim().min(1).optional(),
    description: optStr.optional(),
    status: z.enum(["planning", "active", "onHold", "completed"]).optional(),
    startDate: z
        .preprocess(
            (v) => (v == null ? "" : v),
            z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2}$/)
                .or(z.literal(""))
        )
        .optional(),
    endDate: z
        .preprocess(
            (v) => (v == null ? "" : v),
            z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2}$/)
                .or(z.literal(""))
        )
        .optional(),
    resources: z.array(resourceSchema).optional(),
    members: z.array(objectIdStr).optional(),
});

/* ---- module schemas ---- */
exports.createModuleSchema = z.object({
    name: z.string().trim().min(1, "Module name is required").max(80, "Max 80 characters"),
    color: z.string().trim().optional().default(""),
});

exports.updateModuleSchema = z.object({
    name: z.string().trim().min(1, "Module name is required").max(80, "Max 80 characters").optional(),
    color: z.string().trim().optional(),
    order: z.number().optional(),
});

/* ---- team schemas ---- */
const phoneStr = z
    .string()
    .trim()
    .regex(/^\+?[\d\s\-().]{7,15}$/, "Enter a valid phone number")
    .or(z.literal(""))
    .optional()
    .default("");

exports.createMemberSchema = z.object({
    name: z.string().trim().min(1, "Employee name is required"),
    workingEmail: z.email({ message: "Enter a valid working email" }).optional(),
    personalEmail: z
        .email({ message: "Enter a valid personal email" })
        .or(z.literal(""))
        .optional()
        .default(""),
    contactNumber: phoneStr,
    alternateNumber: phoneStr,
    role: z.enum(["employee", "admin"]).optional().default("employee"),
    position: z.enum(["intern", "frontend", "backend", "fullStack"]).optional().default("intern"),
    projects: z
        .array(
            z
                .string()
                .trim()
                .regex(/^[a-f\d]{24}$/i, "Invalid project ID")
        )
        .optional()
        .default([]),
    isActive: z.boolean().optional().default(true),
    password: z.string().min(6, "Password must be at least 6 characters").optional(),
});

exports.updateMemberSchema = z.object({
    name: z.string().trim().min(1, "Employee name is required").optional(),
    workingEmail: z.email({ message: "Enter a valid working email" }).optional(),
    personalEmail: z
        .email({ message: "Enter a valid personal email" })
        .or(z.literal(""))
        .optional(),
    contactNumber: z.string().trim().optional(),
    alternateNumber: z.string().trim().optional(),
    role: z.enum(["employee", "admin"]).optional(),
    position: z.enum(["intern", "frontend", "backend", "fullStack"]).optional(),
    projects: z
        .array(
            z
                .string()
                .trim()
                .regex(/^[a-f\d]{24}$/i, "Invalid project ID")
        )
        .optional(),
    isActive: z.boolean().optional(),
    password: z.string().min(6, "Password must be at least 6 characters").optional(),
});
