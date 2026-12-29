import { describe, expect, it, setDefaultTimeout } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"

import { makeTempDir, minimalEnv } from "@adamhl8/configs/test"
import bun from "bun"

import { createProject } from "#__tests__/utils.ts"
import packageJson from "#package.json" with { type: "json" }

setDefaultTimeout(30_000)

const STACK_FRAME = /at .*bask\.ts:\d+:\d+/v
const TSC_BIN = path.resolve(import.meta.dir, "../../node_modules/.bin/tsc")

/** Runs bask in `dir` with stdout and stderr on one terminal, and returns everything it wrote there. */
const runInTerminal = async (dir: string, args: string[], env: Record<string, string> = {}) => {
  const decoder = new TextDecoder()
  let output = ""
  const closed = Promise.withResolvers<undefined>()
  const subprocess = bun.spawn([path.join(dir, "node_modules/.bin/bask"), ...args], {
    cwd: dir,
    env: minimalEnv(env),
    terminal: {
      data: (_terminal, data) => {
        output += decoder.decode(data, { stream: true })
      },
      exit: () => {
        closed.resolve(undefined)
      },
    },
  })
  // Wait for the terminal to close as well, because its last output can arrive after the process exits.
  await Promise.all([subprocess.exited, closed.promise])
  return output
}

const writeBin = async (dir: string, name: string, script: string) => {
  const binPath = path.join(dir, "node_modules/.bin", name)
  await bun.write(binPath, script)
  // Set the mode with `chmod` because `Bun.write` ignores its `mode` option.
  await fs.chmod(binPath, 0o755)
}

/**
 * Runs `binPath` in `cwd` with Bun pointed at an empty cache and a local registry that answers 404, and counts the
 * requests it gets. The empty cache makes an auto-install ask the stand-in registry.
 */
const runWithStandInRegistry = async (binPath: string, cwd: string) => {
  const emptyCacheDir = await makeTempDir()
  let registryRequests = 0
  using registry = bun.serve({
    port: 0,
    fetch: () => {
      registryRequests += 1
      return new Response(undefined, { status: 404 })
    },
  })

  const subprocess = bun.spawn([binPath], {
    cwd,
    env: minimalEnv({ BUN_CONFIG_REGISTRY: registry.url.href, BUN_INSTALL_CACHE_DIR: emptyCacheDir }),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    subprocess.exited,
    subprocess.stdout.text(),
    subprocess.stderr.text(),
  ])
  return { exitCode, stdout, stderr, registryRequests }
}

const STANDALONE_BASK_FILE = `import { task } from "@adamhl8/bask"

export default task(() => {
  console.log("ran default")
})
`

const echoScript = (output: string) => `#!/bin/sh\necho ${output}\n`
const runtimeScript = `#!/usr/bin/env node\nconsole.log(process.versions.bun ? "bun" : "node")\n`

describe("the bask command", () => {
  it("should run a task named on the command line", async () => {
    const { run } = await createProject()

    const { stdout, exitCode } = await run`bask bump-deps`

    expect(exitCode).toBe(0)
    expect(stdout).toBe("ran bump-deps")
  })

  it("should print the task list to stdout", async () => {
    const { run } = await createProject()

    const { stdout } = await run`bask -l`

    expect(stdout).toBe(`Available tasks:
    build     # Build the project [default] [alias: b]
    bump-deps # [aliases: up, update-deps]
    lint`)
  })

  it("should export the list task from the package", async () => {
    const { run } = await createProject({ baskFile: "list-hooks.ts" })

    const { stdout } = await run`bask -l`

    expect(stdout).toBe("Available tasks:\n    build\n\nRun `bask <task>` to run a task.")
  })

  it("should exit with the failed command's exit code and report it on stderr", async () => {
    const { run } = await createProject({ baskFile: "failures.ts" })

    const { stderr, exitCode } = await run`bask fail`.nothrow()

    expect(exitCode).toBe(3)
    expect(stderr).toBe("exit 3\nerror: task 'fail' failed with exit code 3")
  })

  it("should exit with the exit code a task set", async () => {
    const { run } = await createProject({ baskFile: "exit-code.ts" })

    const { stdout, stderr, exitCode } = await run`bask plan`.nothrow()

    expect(exitCode).toBe(2)
    expect(stdout).toBe("ran plan\nran after")
    expect(stderr).toBe("")
  })

  it("should exit with a failed command's exit code over one the task set", async () => {
    const { run } = await createProject({ baskFile: "exit-code.ts" })

    const { stderr, exitCode } = await run`bask plan-then-fail`.nothrow()

    expect(exitCode).toBe(3)
    expect(stderr).toBe("exit 3\nerror: task 'plan-then-fail' failed with exit code 3")
  })

  it("should exit with 2 on an unknown flag", async () => {
    const { run } = await createProject()

    const { stderr, exitCode } = await run`bask --nope`.nothrow()

    expect(exitCode).toBe(2)
    expect(stderr).toContain('Error: Unexpected option or argument: "--nope".')
  })

  it("should pass task args from the command line", async () => {
    const { run } = await createProject({ baskFile: "args.ts" })

    const { stdout, exitCode } = await run`bask test -w a.ts`

    expect(exitCode).toBe(0)
    expect(stdout).toBe("ran test watch=true positionals=a.ts")
  })

  it("should exit with 2 on an unknown task flag", async () => {
    const { run } = await createProject({ baskFile: "args.ts" })

    const { stderr, exitCode } = await run`bask test --wach`.nothrow()

    expect(exitCode).toBe(2)
    expect(stderr).toStartWith("Usage: bask test")
    expect(stderr).toContain('Error: Unexpected option or argument: "--wach".')
  })

  it("should run a wrapped task with its wrap's args", async () => {
    const { run } = await createProject({ baskFile: "wrap.ts" })

    const { stdout, exitCode } = await run`bask build -r`

    expect(exitCode).toBe(0)
    expect(stdout).toBe("ran build\nrelease=true")
  })

  it("should print a stack trace when a task throws", async () => {
    const { run } = await createProject({ baskFile: "failures.ts" })

    const { stderr, exitCode } = await run`bask crash`.nothrow()

    expect(exitCode).toBe(1)
    expect(stderr).toContain("error: task bug")
    expect(stderr).toMatch(STACK_FRAME)
  })

  it("should refuse to run when bask.ts is run directly", async () => {
    const { run } = await createProject({ baskFile: "logs-on-load.ts" })

    const { stderr, exitCode } = await run`bun bask build`.nothrow()

    expect(exitCode).toBe(1)
    expect(stderr).toBe(
      "error: bask.ts can't be run directly. Use `bunx` instead of `bun`.\nEither run `bunx bask build` or run `bask build` directly (if installed globally).",
    )
  })
})

describe("the project's own install", () => {
  it("should run the project's own bask when started from another install", async () => {
    const { dir } = await createProject()
    const { dir: otherDir, run } = await createProject()

    // Tasks only pass `isTask` in the copy of bask that made them, so this fails unless bask hands off.
    const { stdout } = await run`${path.join(otherDir, "node_modules/.bin/bask")} build`.cwd(dir)

    expect(stdout).toBe("ran build")
  })

  it("should keep the project's bask's exit code when started from another install", async () => {
    const { dir } = await createProject({ baskFile: "failures.ts" })
    const { dir: otherDir, run } = await createProject()

    const { stderr, exitCode } = await run`${path.join(otherDir, "node_modules/.bin/bask")} fail`.cwd(dir).nothrow()

    expect(exitCode).toBe(3)
    expect(stderr).toBe("exit 3\nerror: task 'fail' failed with exit code 3")
  })

  it("should keep the exit code a task set when started from another install", async () => {
    const { dir } = await createProject({ baskFile: "exit-code.ts" })
    const { dir: otherDir, run } = await createProject()

    const { stdout, stderr, exitCode } = await run`${path.join(otherDir, "node_modules/.bin/bask")} plan`
      .cwd(dir)
      .nothrow()

    expect(exitCode).toBe(2)
    expect(stdout).toBe("ran plan\nran after")
    expect(stderr).toBe("")
  })

  it("should run itself when the project doesn't install bask", async () => {
    const { dir, run } = await createProject()
    const emptyDir = await makeTempDir()
    // Add `node_modules` so this covers a project that has one but doesn't install bask.
    await fs.mkdir(path.join(emptyDir, "node_modules"))

    const { stderr, exitCode } = await run`${path.join(dir, "node_modules/.bin/bask")}`.cwd(emptyDir).nothrow()

    expect(exitCode).toBe(1)
    expect(stderr).toBe(`error: no bask.ts in ${await fs.realpath(emptyDir)}`)
  })

  it("should run itself without asking the registry when the folder has no `node_modules`", async () => {
    const { dir } = await createProject()
    const emptyDir = await makeTempDir()

    const { stderr, exitCode, registryRequests } = await runWithStandInRegistry(
      path.join(dir, "node_modules/.bin/bask"),
      emptyDir,
    )

    expect(registryRequests).toBe(0)
    expect(exitCode).toBe(1)
    expect(stderr).toBe(`error: no bask.ts in ${await fs.realpath(emptyDir)}\n`)
  })

  it.each([
    ["has no `node_modules`", []],
    ["has a `node_modules` without bask", ["node_modules"]],
  ])("should run a bask.ts with its own copy when the folder %s", async (_folder, subfolders) => {
    const { dir } = await createProject()
    const baskDir = await makeTempDir()
    await Promise.all(subfolders.map(async (subfolder) => fs.mkdir(path.join(baskDir, subfolder))))
    await bun.write(path.join(baskDir, "bask.ts"), STANDALONE_BASK_FILE)

    const { stdout, exitCode, registryRequests } = await runWithStandInRegistry(
      path.join(dir, "node_modules/.bin/bask"),
      baskDir,
    )

    expect(registryRequests).toBe(0)
    expect(exitCode).toBe(0)
    expect(stdout).toBe("ran default\n")
  })
})

describe("a bask.ts in a parent folder", () => {
  it.each(["bask", "bunx bask"])(
    "should run in the folder with bask.ts when started from a subfolder with `%s`",
    async (command) => {
      const { dir, run } = await createProject({ baskFile: "subfolder" })
      const realDir = await fs.realpath(dir)
      const packageDir = path.join(realDir, "packages/a")

      const { stdout } = await run`${{ raw: command }} where`.cwd(packageDir)

      expect(stdout).toBe(`${realDir}\n${realDir}`)
    },
  )

  it("should run in the folder with bask.ts when started from another install", async () => {
    const { dir } = await createProject({ baskFile: "subfolder" })
    const { dir: otherDir, run } = await createProject()
    const realDir = await fs.realpath(dir)
    const packageDir = path.join(realDir, "packages/a")

    const { stdout } = await run`${path.join(otherDir, "node_modules/.bin/bask")} where`.cwd(packageDir)

    expect(stdout).toBe(`${realDir}\n${realDir}`)
  })

  it("should load the bunfig.toml next to bask.ts", async () => {
    const { dir, run } = await createProject({ baskFile: "subfolder" })

    const { stdout } = await run`bask preloaded`.cwd(path.join(dir, "packages/a"))

    expect(stdout).toBe(await fs.realpath(dir))
  })

  it("should pass task args", async () => {
    const { dir, run } = await createProject({ baskFile: "subfolder" })

    const { stdout } = await run`bask test -w -- --flag "two words"`.cwd(path.join(dir, "packages/a"))

    expect(stdout).toBe("ran test watch=true positionals=--flag,two words")
  })

  it("should exit with the failed command's exit code", async () => {
    const { dir, run } = await createProject({ baskFile: "subfolder" })

    const { stderr, exitCode } = await run`bask fail`.cwd(path.join(dir, "packages/a")).nothrow()

    expect(exitCode).toBe(3)
    expect(stderr).toBe("exit 3\nerror: task 'fail' failed with exit code 3")
  })

  it("should run the nearest bask.ts with the copy of bask installed in a parent folder", async () => {
    const { dir } = await createProject()
    const { dir: otherDir, run } = await createProject()
    const packageDir = path.join(dir, "packages/a")
    await bun.write(path.join(packageDir, "bask.ts"), STANDALONE_BASK_FILE)
    // Mark the project's copy, because the other copy would print the same output from the task.
    await fs.appendFile(path.join(dir, "node_modules/@adamhl8/bask/dist/cli.js"), '\nconsole.log("project copy")\n')

    const { stdout } = await run`${path.join(otherDir, "node_modules/.bin/bask")}`.cwd(packageDir)

    expect(stdout).toBe("ran default\nproject copy")
  })

  it("should skip a folder named bask.ts", async () => {
    const { dir, run } = await createProject({ baskFile: "subfolder" })
    const packageDir = path.join(dir, "packages/a")
    await fs.mkdir(path.join(packageDir, "bask.ts"))

    const { stdout } = await run`bask test`.cwd(packageDir)

    expect(stdout).toBe("ran test watch=false positionals=")
  })

  it("should finish when Bun's own --cwd flag names the subfolder", async () => {
    const { dir } = await createProject({ baskFile: "subfolder" })

    const subprocess = bun.spawn(
      ["bun", "--cwd", "packages/a", path.join(dir, "node_modules/@adamhl8/bask/dist/cli.js"), "test"],
      // Set a timeout because a restart that goes back to the subfolder never ends.
      { cwd: dir, env: minimalEnv(), stdout: "pipe", timeout: 10_000 },
    )
    const [exitCode, stdout] = await Promise.all([subprocess.exited, subprocess.stdout.text()])

    expect(exitCode).toBe(0)
    expect(stdout).toBe("ran test watch=false positionals=\n")
  })

  it("should name the folder bask was run in when no parent has a bask.ts", async () => {
    const { dir, run } = await createProject()
    const nestedDir = path.join(await makeTempDir(), "packages/a")
    await fs.mkdir(nestedDir, { recursive: true })
    const baskBin = path.join(dir, "node_modules/.bin/bask")

    const { stderr, exitCode } = await run`${baskBin} build`.cwd(nestedDir).nothrow()
    const { stdout: version } = await run`${baskBin} --version`.cwd(nestedDir)

    expect(exitCode).toBe(1)
    expect(stderr).toBe(`error: no bask.ts in ${await fs.realpath(nestedDir)}`)
    expect(version).toBe(packageJson.version)
  })

  it("should treat a bask.ts that links to itself as missing", async () => {
    const { dir, run } = await createProject()
    const parentDir = await makeTempDir()
    const nestedDir = path.join(parentDir, "packages/a")
    await fs.mkdir(nestedDir, { recursive: true })
    await fs.symlink("bask.ts", path.join(parentDir, "bask.ts"))

    const { stderr, exitCode } = await run`${path.join(dir, "node_modules/.bin/bask")} build`.cwd(nestedDir).nothrow()

    expect(exitCode).toBe(1)
    expect(stderr).toBe(`error: no bask.ts in ${await fs.realpath(nestedDir)}`)
  })
})

describe("command output", () => {
  it("should print each command before its output", async () => {
    const { run } = await createProject({ baskFile: "shell.ts" })

    // Redirect stderr into stdout so both share one pipe and keep the order they were written in.
    const { stdout } = await run`bask echo 2>&1`

    expect(stdout).toBe("echo one\none\ntwo\nthree\necho four\nfour")
  })

  it("should hide output with quiet() at every level", async () => {
    const { run } = await createProject({ baskFile: "quiet.ts" })

    const { stdout } = await run`bask levels`

    expect(stdout).toBe("shown by sh")
  })

  it("should not print a failed command's output again when it was already shown", async () => {
    const { run } = await createProject({ baskFile: "quiet.ts" })

    const { stdout, stderr } = await run`bask shown-failure`.nothrow()

    expect(stdout).toBe("out")
    expect(stderr).toBe("err\nerror: task 'shown-failure' failed with exit code 3")
  })

  it("should give a command the terminal, and pipe only the streams bask reads", async () => {
    const { dir } = await createProject({ baskFile: "shell.ts" })

    const output = await runInTerminal(dir, ["terminal"])

    expect(output).toBe(
      "0=tty 1=tty 2=tty color=\r\ntext: 0=tty 1=pipe 2=tty color=\r\nquiet: 0=tty 1=pipe 2=pipe color=\r\n",
    )
  })

  it("should leave stderr on the terminal when a task reads stdout, unless the command is quiet", async () => {
    const { run } = await createProject({ baskFile: "shell.ts" })

    const { stdout, stderr } = await run`bask text-stderr`

    expect(stdout).toBe("got out")
    expect(stderr).toBe("warn")
  })
})

describe("argument errors", () => {
  it("should color Optique's errors in a terminal, unless NO_COLOR is set", async () => {
    const { dir } = await createProject()

    const colored = await runInTerminal(dir, ["--nope"], { TERM: "xterm-256color" })
    const plain = await runInTerminal(dir, ["--nope"], { TERM: "xterm-256color", NO_COLOR: "1" })

    expect(bun.stripANSI(colored)).not.toBe(colored)
    expect(plain).toContain('Unexpected option or argument: "--nope"')
    expect(bun.stripANSI(plain)).toBe(plain)
  })
})

describe("the package's types", () => {
  it("should let a bask.ts emit declarations for a task that takes no args", async () => {
    const { run } = await createProject()

    // Emit declarations because that's when TypeScript has to name the type of each exported task.
    const { stdout, exitCode } =
      await run`${TSC_BIN} --declaration --emitDeclarationOnly --outDir out --module nodenext --moduleResolution nodenext --target esnext --skipLibCheck bask.ts`.nothrow()

    expect(stdout).toBe("")
    expect(exitCode).toBe(0)
  })
})

describe("the command environment", () => {
  it("should resolve a relative cwd from the folder with bask.ts", async () => {
    const { dir, run } = await createProject({ baskFile: "shell.ts" })
    // Compare against the real path because macOS reports the temp dir under /private.
    const realDir = await fs.realpath(dir)

    const { stdout } = await run`bask cwd`

    expect(stdout).toBe(`${realDir}/sub\n${realDir}/sub/inner\n${realDir}`)
  })

  it("should find commands in node_modules/.bin of the folder with bask.ts and its parents, nearest first", async () => {
    const { dir, run } = await createProject({ baskFile: "bin-path" })
    const nested = path.join(dir, "nested")
    await writeBin(dir, "outer", echoScript("outer"))
    await writeBin(dir, "both", echoScript("outer both"))
    await writeBin(nested, "inner", echoScript("inner"))
    await writeBin(nested, "both", echoScript("inner both"))

    // Start bask through its `.bin` link because `localBins` and package managers put `.bin` on `PATH` themselves.
    const { stdout } = await run`${path.join(dir, "node_modules/.bin/bask")} bins`.cwd(nested).localBins(false)

    expect(stdout).toBe("inner\nouter\ninner both")
  })

  it("should run the real node with bun(false) when bask starts under Bun's own node shim", async () => {
    const { dir, run } = await createProject({ baskFile: "shell.ts" })
    await writeBin(dir, "runtime", runtimeScript)

    const { stdout } = await run`bunx --bun bask bun-off`

    expect(stdout).toBe("node")
  })

  it("should remove its node shim folder when it exits", async () => {
    const { run } = await createProject({ baskFile: "shell.ts" })

    const { stdout: nodePath } = await run`bask node-path`
    const shimDir = path.dirname(nodePath)

    expect(path.basename(shimDir)).toStartWith("bask-node-")
    expect(await fs.exists(shimDir)).toBe(false)
  })
})
