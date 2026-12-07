/**
 * Faithfully extracted from Orca `src/main/macos-keychain/generic-password.ts`.
 * Provides bounded-timeout macOS Keychain generic password queries without blocking the event loop.
 */
import { execFile } from "node:child_process";

const KEYCHAIN_COMMAND_TIMEOUT_MS = 3_000;

interface SecurityCommandResult {
  stdout: string;
  stderr: string;
}

export function isKeychainNotFoundError(error: unknown): boolean {
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  const message =
    error && typeof error === "object"
      ? `${String((error as { stderr?: unknown }).stderr ?? "")} ${String(
          (error as { message?: unknown }).message ?? ""
        )}`.toLowerCase()
      : String(error).toLowerCase();
  return code === 44 || message.includes("could not be found") || message.includes("not be found");
}

export function execSecurityCommand(args: string[]): Promise<SecurityCommandResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child: ReturnType<typeof execFile> | undefined;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child?.kill();
      reject(
        Object.assign(new Error(`security timed out after ${KEYCHAIN_COMMAND_TIMEOUT_MS}ms`), {
          code: "ETIMEDOUT",
          stderr: "",
        })
      );
    }, KEYCHAIN_COMMAND_TIMEOUT_MS);

    const settle = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cb();
    };

    try {
      child = execFile(
        "security",
        args,
        { timeout: KEYCHAIN_COMMAND_TIMEOUT_MS },
        (error, stdout, stderr) => {
          if (error) {
            settle(() =>
              reject(Object.assign(error, { stdout: String(stdout), stderr: String(stderr) }))
            );
            return;
          }
          settle(() => resolve({ stdout: String(stdout), stderr: String(stderr) }));
        }
      );
    } catch (error) {
      settle(() => reject(error));
    }
  });
}

export async function readKeychainPassword(
  service: string,
  account: string
): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execSecurityCommand([
      "find-generic-password",
      "-s",
      service,
      "-a",
      account,
      "-w",
    ]);
    return stdout.trim() || null;
  } catch (error) {
    if (isKeychainNotFoundError(error)) return null;
    throw error;
  }
}
