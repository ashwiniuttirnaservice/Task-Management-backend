/**
 * Email service — plug-in ready.
 *
 * Set GMAIL_EMAIL + GMAIL_APP_PASSWORD in .env to activate.
 * Until then every send() call logs a warning and returns { sent: 0, skipped: 1 }.
 *
 * Uses nodemailer with Gmail. Swap getTransport() for any other provider
 * (SendGrid, Resend, SES) without touching callers.
 */

const nodemailer = require("nodemailer");

const isConfigured = () => Boolean(process.env.GMAIL_EMAIL && process.env.GMAIL_APP_PASSWORD);

let _transport;
function getTransport() {
    if (!_transport) {
        _transport = nodemailer.createTransport({
            service: "gmail",
            auth: {
                user: process.env.GMAIL_EMAIL,
                pass: process.env.GMAIL_APP_PASSWORD,
            },
        });
    }
    return _transport;
}

/** Internal send — guards, sends, returns result object. */
async function send({ to, subject, html, text }) {
    if (!isConfigured()) {
        console.warn(`[Email] Not configured — skipped send to ${to} (${subject})`);
        return { sent: 0, skipped: 1 };
    }
    try {
        await getTransport().sendMail({
            from: `"Uttirna-TaskPilot" <${process.env.GMAIL_EMAIL}>`,
            to,
            subject,
            html,
            text,
        });
        console.log(`[Email] Sent "${subject}" → ${to}`);
        return { sent: 1, skipped: 0 };
    } catch (err) {
        console.error(`[Email] Failed to send "${subject}" → ${to}:`, err.message);
        return { sent: 0, skipped: 0, error: err.message };
    }
}

/* ------------------------------------------------------------------ */
/*  Trigger functions — one per business event                         */
/* ------------------------------------------------------------------ */

/**
 * Called when a new team member is created.
 * Future use: welcome email with login link.
 */
async function sendWelcomeEmail({ name, workingEmail }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    const appUrl = process.env.APP_URL || "https://task.uttirna.in";
    return send({
        to: workingEmail,
        subject: "Welcome to Uttirna-TaskPilot!",
        html: `
      <h2>Hi ${name}, welcome to Uttirna-TaskPilot 👋</h2>
      <p>Your account has been set up. You'll receive a separate email with login credentials once auth is live.</p>
      <p>
        <a href="${appUrl}" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:4px;text-decoration:none;display:inline-block;">
          Open Uttirna-TaskPilot
        </a>
      </p>
    `,
        text: `Hi ${name}, welcome to Uttirna-TaskPilot! Visit: ${appUrl}`,
    });
}

/**
 * Called when a member is assigned to a project.
 * Future use: notify them of the new project.
 */
async function sendProjectAssignedEmail({ name, workingEmail, projectName }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    return send({
        to: workingEmail,
        subject: `You've been assigned to "${projectName}" on  Uttirna-TaskPilot`,
        html: `
      <h2>New project assignment</h2>
      <p>Hi ${name},</p>
      <p>You have been assigned to the project <strong>${projectName}</strong>.</p>
      <p>Log in to Uttirna-TaskPilot to view your tasks.</p>
    `,
        text: `Hi ${name}, you've been assigned to project "${projectName}" on Uttirna-TaskPilot.`,
    });
}

/**
 * Called when a task is assigned to a member.
 * Future use: notify them of the new task.
 */
const escapeHtml = (v) =>
    String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// "Project › Module › Submodule" (either part may be missing)
function formatLocation(projectName, modulePath = []) {
    return [projectName, ...modulePath].filter(Boolean).join(" › ");
}

async function sendTaskAssignedEmail({ employeeName, workingEmail, taskTitle, deadline, projectName, modulePath }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    const where = formatLocation(projectName, modulePath);
    return send({
        to: workingEmail,
        subject: `New task assigned: "${taskTitle}"`,
        html: `
      <h2>You have a new task</h2>
      <p>Hi ${employeeName},</p>
      <p>A new task has been assigned to you: <strong>${taskTitle}</strong></p>
      ${where ? `<p><strong>Where:</strong> ${escapeHtml(where)}</p>` : ""}
      ${deadline ? `<p><strong>Deadline:</strong> ${deadline}</p>` : ""}
      <p>Log in to Uttirna-TaskPilot to view the full details.</p>
    `,
        text: `Hi ${employeeName}, new task assigned: "${taskTitle}"${where ? ` (${where})` : ""}${deadline ? ` — deadline: ${deadline}` : ""}.`,
    });
}

/**
 * Called when an admin sets or resets a member's login password.
 */
async function sendPasswordEmail({ name, workingEmail, password, isNew }) {
    if (!workingEmail) return { sent: 0, skipped: 1 };
    const appUrl = process.env.APP_URL || "https://task.uttirna.in";
    const action = isNew ? "created" : "updated";
    return send({
        to: workingEmail,
        subject: `Your Uttirna-TaskPilot login password has been ${action}`,
        html: `
      <h2>Hi ${name},</h2>
      <p>Your Uttirna-TaskPilot login password has been <strong>${action}</strong> by an admin.</p>
      <p>
        <strong>Email:</strong> ${workingEmail}<br/>
        <strong>Password:</strong> <code style="background:#f1f5f9;padding:2px 6px;border-radius:4px;">${password}</code>
      </p>
      <p>
        <a href="${appUrl}/login" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:4px;text-decoration:none;display:inline-block;">
          Log in to Uttirna-TaskPilot
        </a>
      </p>
      <p style="color:#6b7280;font-size:12px;">If you did not expect this, please contact your admin.</p>
    `,
        text: `Hi ${name}, your Uttirna-TaskPilot password has been ${action}.\nEmail: ${workingEmail}\nPassword: ${password}\nLogin: ${appUrl}/login`,
    });
}

module.exports = {
    isConfigured,
    sendWelcomeEmail,
    sendProjectAssignedEmail,
    sendTaskAssignedEmail,
    sendPasswordEmail,
};
