import path from "node:path"

export const toKebabCase = (name: string) => name.replaceAll(/[A-Z]/gv, (match) => `-${match.toLowerCase()}`)
export const toCamelCase = (name: string) => name.replaceAll(/-[\da-z]/gv, (match) => match.slice(1).toUpperCase())

/** Lists `dir` and each of its parents, nearest first. */
export const getDirAndParents = (dir: string): string[] => {
  const parentDir = path.dirname(dir)
  return parentDir === dir ? [dir] : [dir, ...getDirAndParents(parentDir)]
}
