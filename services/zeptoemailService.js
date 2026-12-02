const { SendMailClient } = require("zeptomail");

const SEND_TIMEOUT_MS = 10_000;

let client = null;

const isConfigured = () => Boolean(process.env.ZOHO_API_KEY && process.env.EMAIL_FROM_ADDRESS);

// Lazy init — read env at call time so dotenv load order never matters.
function getClient() {
    if (client) return client;
    if (!isConfigured()) return null;
    client = new SendMailClient({
        url: process.env.ZOHO_API_URL || "api.zeptomail.in/",
        token: process.env.ZOHO_API_KEY,
    });
    return client;
}

function appUrl() {
    if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
    const first = (process.env.CLIENT_ORIGIN || "").split(",")[0].trim().replace(/^"|"$/g, "");
    return (first || "https://task.uttirna.in").replace(/\/$/, "");
}

function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(
            () => reject(new Error(`ZeptoMail request timed out after ${ms}ms`)),
            ms
        );
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// zeptomail rejects with a parsed JSON body (not an Error) on API failures
function describeError(error) {
    if (error instanceof Error) return error.message;
    try {
        return JSON.stringify(error);
    } catch {
        return String(error);
    }
}

// names / titles are user-typed — never inject them into HTML raw
function esc(v = "") {
    return String(v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

/** Internal send — never throws. Returns { sent, skipped, error? }. */
async function send({ to, toName, subject, html }) {
    try {
        const mailClient = getClient();
        if (!mailClient) {
            console.warn(
                `[Email] Skipped (ZOHO_API_KEY / EMAIL_FROM_ADDRESS not set): "${subject}" -> ${to}`
            );
            return { sent: 0, skipped: 1 };
        }

        await withTimeout(
            mailClient.sendMail({
                from: {
                    address: process.env.EMAIL_FROM_ADDRESS,
                    name: process.env.EMAIL_FROM_NAME || "Uttirna-TaskPilot",
                },
                to: [{ email_address: { address: to, name: toName || to } }],
                subject,
                htmlbody: html,
            }),
            SEND_TIMEOUT_MS
        );

        console.log(`[Email] Sent "${subject}" -> ${to}`);
        return { sent: 1, skipped: 0 };
    } catch (error) {
        const message = describeError(error);
        console.error(`[Email] Failed "${subject}" -> ${to}: ${message}`);
        return { sent: 0, skipped: 0, error: message };
    }
}

function button(href, label) {
    return `<p style="text-align:center; margin-top:20px;"><a href="${esc(href)}" style="background:#4f46e5; color:#ffffff; padding:10px 20px; border-radius:6px; text-decoration:none; display:inline-block;">${esc(label)}</a></p>`;
}

function wrapTemplate({ title, bodyHtml }) {
    const brand = esc(process.env.EMAIL_FROM_NAME || "Uttirna-TaskPilot");
    return `
  <div style="font-family:'Segoe UI',Arial,sans-serif; max-width:560px; margin:0 auto; background:#ffffff; border-radius:12px; overflow:hidden; border:1px solid #e2e8f0;">
    <div style="padding:20px; background:#4f46e5; color:#ffffff; text-align:center;">
      <h2 style="margin:0; font-size:20px;">${esc(title)}</h2>
    </div>
    <div style="padding:25px; color:#334155; font-size:14px; line-height:1.6;">
      ${bodyHtml}
    </div>
    <div style="padding:14px 20px; background:#f8fafc; border-top:1px solid #eef2f7; text-align:center; font-size:12px; color:#94a3b8;">
      This is an automated message from ${brand} — please do not reply.
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/*  Trigger functions — one per business event                         */
/* ------------------------------------------------------------------ */

// New team member created (no password set by admin)
async function sendWelcomeEmail({ name, workingEmail }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    const body = `
    <p>Hi <strong>${esc(name)}</strong>,</p>
    <p>Your account has been set up on <strong>Uttirna-TaskPilot</strong>. You'll receive your login credentials separately once an admin sets your password.</p>
    ${button(appUrl(), "Open Uttirna-TaskPilot")}`;
    return send({
        to: workingEmail,
        toName: name,
        subject: "Welcome to Uttirna-TaskPilot!",
        html: wrapTemplate({ title: "Welcome to Uttirna-TaskPilot", bodyHtml: body }),
    });
}

// Member added to a project
async function sendProjectAssignedEmail({ name, workingEmail, projectName }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    const body = `
    <p>Hi <strong>${esc(name)}</strong>,</p>
    <p>You have been assigned to the project <strong>${esc(projectName)}</strong>.</p>
    <p>Log in to Uttirna-TaskPilot to view the project and your tasks.</p>
    ${button(appUrl(), "Open Uttirna-TaskPilot")}`;
    return send({
        to: workingEmail,
        toName: name,
        subject: `You've been assigned to "${projectName}" on Uttirna-TaskPilot`,
        html: wrapTemplate({ title: "New Project Assignment", bodyHtml: body }),
    });
}

// Task assigned to a member
async function sendTaskAssignedEmail({ employeeName, workingEmail, taskTitle, deadline }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    const body = `
    <p>Hi <strong>${esc(employeeName)}</strong>,</p>
    <p>A new task has been assigned to you:</p>
    <div style="background:#f1f5f9; border-radius:8px; padding:16px; margin:16px 0;">
      <p style="margin:4px 0;"><strong>Task:</strong> ${esc(taskTitle)}</p>
      ${deadline ? `<p style="margin:4px 0;"><strong>Deadline:</strong> ${esc(deadline)}</p>` : ""}
    </div>
    <p>Log in to Uttirna-TaskPilot to view the full details.</p>
    ${button(appUrl(), "View Task")}`;
    return send({
        to: workingEmail,
        toName: employeeName,
        subject: `New task assigned: "${taskTitle}"`,
        html: wrapTemplate({ title: "You Have a New Task", bodyHtml: body }),
    });
}

// Admin sets / resets a member's login password
async function sendPasswordEmail({ name, workingEmail, password, isNew }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    const action = isNew ? "created" : "updated";
    const body = `
    <p>Hi <strong>${esc(name)}</strong>,</p>
    <p>Your Uttirna-TaskPilot login password has been <strong>${action}</strong> by an admin. Your login details:</p>
    <div style="background:#f1f5f9; border-radius:8px; padding:16px; margin:16px 0;">
      <p style="margin:4px 0;"><strong>Email:</strong> ${esc(workingEmail)}</p>
      <p style="margin:4px 0;"><strong>Password:</strong> <code style="background:#e2e8f0; padding:2px 6px; border-radius:4px;">${esc(password)}</code></p>
    </div>
    ${button(`${appUrl()}/login`, "Log in to Uttirna-TaskPilot")}
    <p style="color:#6b7280; font-size:12px;">If you did not expect this, please contact your admin.</p>`;
    return send({
        to: workingEmail,
        toName: name,
        subject: `Your Uttirna-TaskPilot login password has been ${action}`,
        html: wrapTemplate({ title: `Password ${isNew ? "Created" : "Updated"}`, bodyHtml: body }),
    });
}

module.exports = {
    isConfigured,
    sendMail: send,
    sendWelcomeEmail,
    sendProjectAssignedEmail,
    sendTaskAssignedEmail,
    sendPasswordEmail,
};
