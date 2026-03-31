import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const runCommand = (command: string, args: string[], cwd: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: "ignore",
      shell: false,
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`${command} ${args.join(" ")} failed with exit code ${code}`));
    });
  });

export class GitService {
  constructor(private readonly workspaceRoot: string) {}

  validateProjectTarget(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (!path.isAbsolute(resolved)) {
      throw new Error("targetPath must be an absolute path");
    }

    return resolved;
  }

  async initializeRepository(targetPath: string): Promise<string> {
    const repoPath = this.validateProjectTarget(targetPath);
    fs.mkdirSync(repoPath, { recursive: true });
    await runCommand("git", ["init"], repoPath);
    return repoPath;
  }
}
