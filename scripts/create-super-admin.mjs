import { pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const iterations = 100_000;

function sqlLiteral(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

async function ask(question) {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return (await prompt.question(question)).trim();
  } finally {
    prompt.close();
  }
}

async function askHidden(question) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    throw new Error("Run this command in an interactive terminal so the password can be entered privately.");
  }

  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  let value = "";

  return new Promise((resolve, reject) => {
    const finish = (error) => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(false);
      stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const character of chunk.toString()) {
        if (character === "\u0003") {
          finish(new Error("Cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          finish();
          return;
        }
        if (character === "\u0008" || character === "\u007f") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        if (character >= " ") {
          value += character;
          stdout.write("*");
        }
      }
    };

    stdin.on("data", onData);
  });
}

async function main() {
  const remote = process.argv.includes("--remote");
  const resetPassword = process.argv.includes("--reset-password");
  const roleArgument = process.argv.find((argument) => argument.startsWith("--role="));
  const role = roleArgument ? roleArgument.split("=", 2)[1] : "super_admin";
  if (role !== "admin" && role !== "super_admin") {
    throw new Error("Account role must be admin or super_admin.");
  }
  const label = role === "super_admin" ? "Super admin" : "Admin";
  let name;
  let email;
  let phone;
  if (resetPassword) {
    email = (await ask(`${label} email to reset: `)).toLowerCase();
  } else {
    name = await ask(`${label} full name: `);
    email = (await ask(`${label} email: `)).toLowerCase();
    phone = (await ask(`${label} phone: `)).replace(/[^\d+]/g, "");
    if (!name || name.length > 120) throw new Error("Enter a full name of 1–120 characters.");
    if (!/^\+?\d{7,15}$/.test(phone)) throw new Error("Enter a valid phone number.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error("Enter a valid email address.");
  }

  const passwordPrompt = resetPassword ? "New password" : "Initial password";
  const password = await askHidden(`${passwordPrompt} (minimum 8 characters): `);
  const confirmation = await askHidden(`Confirm ${passwordPrompt.toLowerCase()}: `);
  if (password.length < 8 || password.length > 256) {
    throw new Error("Password must be between 8 and 256 characters.");
  }
  if (password !== confirmation) throw new Error("The passwords do not match.");

  const salt = randomBytes(16);
  const passwordHash = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const id = randomUUID();
  const sql = resetPassword
    ? `UPDATE auth_users SET password_hash = ${sqlLiteral(passwordHash.toString("base64"))}, password_salt = ${sqlLiteral(salt.toString("base64"))}, must_change_password = 1, auth_version = auth_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE email = ${sqlLiteral(email)} AND role = ${sqlLiteral(role)};`
    : [
        "INSERT INTO auth_users (id, full_name, phone, email, password_hash, password_salt, role, must_change_password)",
        `VALUES (${sqlLiteral(id)}, ${sqlLiteral(name)}, ${sqlLiteral(phone)}, ${sqlLiteral(email)}, ${sqlLiteral(passwordHash.toString("base64"))}, ${sqlLiteral(salt.toString("base64"))}, ${sqlLiteral(role)}, 1);`,
      ].join(" ");
  const sqlFile = join(tmpdir(), `st-francis-admin-${resetPassword ? "password-reset" : "account"}-${randomUUID()}.sql`);
  writeFileSync(sqlFile, sql, { encoding: "utf8", flag: "wx" });

  try {
    const serverDirectory = fileURLToPath(new URL("..", import.meta.url));
    const wranglerCli = join(serverDirectory, "node_modules", "wrangler", "bin", "wrangler.js");
    const args = [
      "d1",
      "execute",
      "PARISH_DB",
      remote ? "--remote" : "--local",
      "--file",
      sqlFile,
    ];
    const result = resetPassword
      ? spawnSync(process.execPath, [wranglerCli, ...args, "--json"], {
          cwd: serverDirectory,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "inherit"],
        })
      : spawnSync(process.execPath, [wranglerCli, ...args], {
          cwd: serverDirectory,
          stdio: "inherit",
        });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`Wrangler could not ${resetPassword ? "reset the password for" : "create"} the ${label.toLowerCase()} account.`);
    }
    if (resetPassword) {
      let output;
      const stdoutText = typeof result.stdout === "string" ? result.stdout : "";
      const jsonStart = stdoutText.search(/(?:^|\r?\n)\s*\[/);
      try {
        if (jsonStart === -1) throw new Error("Wrangler JSON output was not found.");
        output = JSON.parse(stdoutText.slice(jsonStart));
      } catch {
        throw new Error("Wrangler returned an unexpected result while resetting the password.");
      }
      if (!Array.isArray(output) || output.length !== 1 || !output[0].success) {
        throw new Error("Wrangler returned an unsuccessful result while resetting the password.");
      }
      if (output[0].meta?.changes !== 1) {
        throw new Error(`No ${label.toLowerCase()} account with that email was found.`);
      }
    }
  } finally {
    rmSync(sqlFile, { force: true });
  }

  if (resetPassword) {
    stdout.write(`${label} password reset. Sign in with the new password and change it when prompted.\n`);
  } else {
    stdout.write(`${label} account created for ${email}. Change the initial password at first sign-in.\n`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Super admin creation failed.");
  process.exitCode = 1;
});
