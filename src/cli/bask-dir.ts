import fs from "node:fs"
import path from "node:path"

import { getDirAndParents } from "#utils.ts"

// Check `existsSync` first, because `statSync` throws when it can't check a path, such as in a locked folder.
const isFile = (filePath: string) => fs.existsSync(filePath) && fs.statSync(filePath).isFile()

export const findBaskDir = (cwd: string) => getDirAndParents(cwd).find((dir) => isFile(path.join(dir, "bask.ts")))

/** Restarts bask in `dir` by replacing this process, so Bun loads the `.env` and `bunfig.toml` there. */
export const restartInDir = (dir: string): never => {
  if (!process.execve) throw new Error(`Can't restart in '${dir}' because this platform has no process.execve`)

  process.chdir(dir)
  // Leave out `process.execArgv`, because it can hold a `--cwd` flag that names the subfolder.
  return process.execve(process.execPath, [process.execPath, ...process.argv.slice(1)], { ...process.env, PWD: dir })
}
