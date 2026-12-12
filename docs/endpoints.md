# API Endpoints

Base URL: `http://localhost:5002/api`

All routes require authentication (JWT cookie) unless noted. Admin-only routes additionally require `role: "admin"`.

---

## Auth

| Method | Path           | Auth   | Description                                              |
| ------ | -------------- | ------ | -------------------------------------------------------- |
| `POST` | `/auth/login`  | Public | Login with `workingEmail` + `password`. Sets JWT cookie. |
| `POST` | `/auth/logout` | Public | Clears the JWT cookie.                                   |
| `GET`  | `/auth/me`     | Any    | Returns the current authenticated user.                  |

**Login body**

```json
{ "email": "admin@uttirna.in", "password": "admin123" }
```

---

## Tasks

| Method   | Path                   | Auth  | Description                                                                                       |
| -------- | ---------------------- | ----- | ------------------------------------------------------------------------------------------------- |
| `GET`    | `/tasks`               | Any   | List tasks. Employees see only their own. Supports `?member=&project=&priority=&status=&search=&moduleId=`. `moduleId` includes every descendant submodule. Each task carries `moduleName` and `modulePath` (names, root → leaf). |
| `GET`    | `/tasks/:id`           | Any   | Get a single task by ID.                                                                          |
| `GET`    | `/tasks/stats/summary` | Any   | Aggregated counts (total, completed, pending, in-progress, rate).                                 |
| `GET`    | `/tasks/report/:range` | Any   | Report for `daily` or `weekly` range.                                                             |
| `POST`   | `/tasks`               | Admin | Create a task.                                                                                    |
| `PUT`    | `/tasks/:id`           | Admin | Update a task.                                                                                    |
| `PATCH`  | `/tasks/:id/status`    | Any   | Update status only (`Pending` / `In Progress` / `Completed`).                                     |
| `DELETE` | `/tasks/:id`           | Admin | Delete a task.                                                                                    |
| `DELETE` | `/tasks`               | Admin | Delete all tasks.                                                                                 |

---

## Team

| Method   | Path         | Auth  | Description                                                        |
| -------- | ------------ | ----- | ------------------------------------------------------------------ |
| `GET`    | `/team`      | Any   | Returns `{ name: [projectNames] }` map — used by task dropdowns.   |
| `GET`    | `/team/list` | Any   | Full member array with projects attached.                          |
| `GET`    | `/team/me`   | Any   | Logged-in user's own profile + assigned projects.                  |
| `POST`   | `/team`      | Admin | Create a team member. Optionally set password and assign projects. |
| `PUT`    | `/team/:id`  | Admin | Update a team member. Pass `password` to reset it; fires email.    |
| `DELETE` | `/team/:id`  | Admin | Delete a member and remove them from all projects.                 |

---

## Projects

| Method   | Path            | Auth  | Description                               |
| -------- | --------------- | ----- | ----------------------------------------- |
| `GET`    | `/projects`     | Any   | List all projects with members populated. |
| `GET`    | `/projects/:id` | Any   | Get a single project by ID.               |
| `POST`   | `/projects`     | Admin | Create a project.                         |
| `PUT`    | `/projects/:id` | Admin | Update a project.                         |
| `DELETE` | `/projects/:id` | Admin | Delete a project.                         |

---

## Modules (project → module → submodule tree)

Routes are mounted at `/api` (not under one prefix) because the resource spans `/projects/...` and `/modules/...`. All routes need a login; writes are admin-only.

| Method   | Path                              | Auth  | Description                                                                                                                                                                       |
| -------- | --------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/projects/:projectId/modules`    | Any   | Nested tree `[{ _id, name, color, parentId, archived, order, taskCount, doneCount, overdueCount, children }]`. Counts are rolled up (own + all descendants) and, for employees, only their own tasks. `overdueCount` = not Completed with a deadline before today (UTC date). Archived modules are hidden unless `?includeArchived=1`. |
| `POST`   | `/projects/:projectId/modules`    | Admin | Create a top-level module. Body `{ name (≤ 80), color? }`. Appended at the end of its siblings.                                                                                   |
| `POST`   | `/modules/:id/submodules`         | Admin | Create a submodule under `:id`. Same body.                                                                                                                                        |
| `PUT`    | `/modules/:id`                    | Admin | Rename / recolour (`name`, `color`, `order`).                                                                                                                                     |
| `POST`   | `/modules/:id/move`               | Admin | Body `{ parentId: id \| null, index? }`. Re-parent (same project only; not into itself or its own subtree) and/or reorder among the new siblings. Rewrites the subtree's `ancestors`. |
| `POST`   | `/modules/:id/archive`            | Admin | Archive the module and every descendant.                                                                                                                                          |
| `POST`   | `/modules/:id/unarchive`          | Admin | Restore the module and descendants (refused while its parent is archived).                                                                                                        |
| `DELETE` | `/modules/:id`                    | Admin | Delete the module and every descendant. Their tasks are **kept** with `moduleId` set to `null`.                                                                                   |
| `GET`    | `/modules/:id/tasks`              | Any   | Tasks of the module and its descendants (employees: own tasks only).                                                                                                              |

Task create/update accepts `moduleId`; the server keeps `projectId`, `projectName` and `moduleId` consistent (a module decides its project, an archived module cannot be newly chosen, clearing the project clears the module).

---

## Response Envelope

All responses follow a consistent shape:

```json
{
    "success": true,
    "statusCode": 200,
    "message": "Tasks fetched",
    "data": { "tasks": [] },
    "error": null,
    "metadata": { "count": 0 }
}
```
