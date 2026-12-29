import { task } from "@adamhl8/bask"

export const where = task(() => {
  console.log(process.cwd())
  console.log(process.env["PWD"])
})

export const preloaded = task(() => {
  console.log(process.env["PRELOADED_FROM"])
})

export const test = task({ args: { watch: { short: "w" } }, positionals: true }, ({ args, positionals }) => {
  console.log(`ran test watch=${args.watch} positionals=${positionals.join(",")}`)
})

export const fail = task(async ({ sh }) => {
  await sh`exit 3`
})
