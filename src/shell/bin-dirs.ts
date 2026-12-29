import path from "node:path"

import { getDirAndParents } from "#utils.ts"

const getBinDirs = (projectDir: string) =>
  getDirAndParents(projectDir).map((dir) => path.join(dir, "node_modules", ".bin"))

/** Prepends the project's `.bin` folders to the process `PATH`, like `bun run`, so anything a task starts finds them. */
export const addBinDirsToPath = (projectDir: string) => {
  process.env["PATH"] = [...getBinDirs(projectDir), process.env["PATH"]].filter(Boolean).join(path.delimiter)
}
