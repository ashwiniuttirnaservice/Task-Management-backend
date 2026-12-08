/**
 * Seeds the admin TeamMember (the login account).
 * Prompts for name, working email, and password interactively.
 * Safe to re-run — skips if that email already exists.
 * Run with: node scripts/seedAdmin.js
 */

require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const mongoose = require("mongoose");
const readline = require("readline");
const TeamMember = require("../models/TeamMember");

function prompt(rl, question) {
    return new Promise((resolve) => rl.question(question, resolve));
}

function promptPassword(question) {
    return new Promise((resolve) => {
        process.stdout.write(question);
        process.stdin.setRawMode(true);
        process.stdin.resume();
        process.stdin.setEncoding("utf8");

        let password = "";
        function handler(ch) {
            ch = ch.toString();
            if (ch === "\n" || ch === "\r" || ch === "\u0003") {
                process.stdin.setRawMode(false);
                process.stdin.pause();
                process.stdin.removeListener("data", handler);
                process.stdout.write("\n");
                resolve(password);
            } else if (ch === "\u007f") {
                if (password.length > 0) {
                    password = password.slice(0, -1);
                    process.stdout.clearLine(0);
                    process.stdout.cursorTo(0);
                    process.stdout.write(question + "*".repeat(password.length));
                }
            } else {
                password += ch;
                process.stdout.write("*");
            }
        }
        process.stdin.on("data", handler);
    });
}

async function run() {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

    console.log("\n[Seed] Admin Account Setup\n");

    const name = (await prompt(rl, "  Name          : ")).trim();
    const workingEmail = (await prompt(rl, "  Working Email : ")).trim();
    rl.close();

    if (!name || !workingEmail) {
        console.error("[Seed] Name and email are required.");
        process.exit(1);
    }

    const password = await promptPassword("  Password      : ");
    const confirm  = await promptPassword("  Confirm       : ");

    if (password !== confirm) {
        console.error("[Seed] Passwords do not match.");
        process.exit(1);
    }
    if (password.length < 4) {
        console.error("[Seed] Password must be at least 6 characters.");
        process.exit(1);
    }

    await mongoose.connect(process.env.MONGODB_URI);
    console.log("\n[Seed] Connected to MongoDB");

    const existing = await TeamMember.findOne({ workingEmail });
    if (existing) {
        console.log(`[Seed] Admin with email "${workingEmail}" already exists — skipping.`);
        return;
    }

    await TeamMember.create({
        name,
        workingEmail,
        password, // hashed by pre-save hook
        role: "admin",
        position: "fullStack",
        projects: [],
        isActive: true,
    });

    console.log(`[Seed] Admin created → ${workingEmail}`);
}

run()
    .catch((err) => {
        console.error("[Seed] Failed:", err.message);
        process.exit(1);
    })
    .finally(() => mongoose.disconnect());
