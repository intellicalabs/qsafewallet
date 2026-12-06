import { chmod, copyFile, open, readFile, rename, stat } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { ConfigurationError } from "./args"

// The repository root .env, independent of the working directory.
export const envPath = fileURLToPath(new URL("../../.env", import.meta.url))
const examplePath = fileURLToPath(new URL("../../.env.example", import.meta.url))

const NAME = /^[A-Z][A-Z0-9_]*$/

function isMissing(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT"
}

// Creates .env from .env.example with mode 0600 when it does not exist yet.
export async function ensureEnvFile(): Promise<void> {
  try {
    await stat(envPath)
    return
  } catch (error) {
    if (!isMissing(error)) throw new ConfigurationError("Could not inspect " + envPath, { cause: error })
  }
  try {
    await copyFile(examplePath, envPath, 1 /* COPYFILE_EXCL */)
    await chmod(envPath, 0o600)
  } catch (cause) {
    throw new ConfigurationError(`Could not create ${envPath} from ${examplePath}`, { cause })
  }
}

// Value of NAME in the .env file, or undefined when the line is absent or empty.
export async function readEnvValue(name: string): Promise<string | undefined> {
  let text: string
  try {
    text = await readFile(envPath, "utf8")
  } catch (error) {
    if (isMissing(error)) return undefined
    throw new ConfigurationError("Could not read " + envPath, { cause: error })
  }
  const line = text.split("\n").find(l => l.startsWith(name + "="))
  const value = line?.slice(name.length + 1).trim()
  return value ? value : undefined
}

// Replaces only the NAME line of .env, or appends it when absent. The file keeps mode 0600.
export async function setEnvValue(name: string, value: string): Promise<void> {
  if (!NAME.test(name)) throw new ConfigurationError(`Invalid variable name ${name}`)
  if (/[\r\n]/.test(value)) throw new ConfigurationError(`Value of ${name} must be a single line`)
  await ensureEnvFile()
  let text: string
  try {
    text = await readFile(envPath, "utf8")
  } catch (cause) {
    throw new ConfigurationError("Could not read " + envPath, { cause })
  }
  const lines = text.split("\n")
  const matches = lines.flatMap((l, i) => l.startsWith(name + "=") ? [i] : [])
  if (matches.length > 1) throw new ConfigurationError(`${envPath} defines ${name} more than once`)
  if (matches.length === 1) {
    lines[matches[0]] = `${name}=${value}`
  } else {
    if (lines.length && lines[lines.length - 1] === "") lines.pop()
    lines.push(`${name}=${value}`, "")
  }
  const temp = `${envPath}.${process.pid}.tmp`
  try {
    const handle = await open(temp, "wx", 0o600)
    try {
      await handle.writeFile(lines.join("\n"))
      await handle.sync()
    } finally {
      await handle.close()
    }
    await chmod(temp, 0o600)
    await rename(temp, envPath)
  } catch (cause) {
    throw new ConfigurationError(`Could not write ${name} to ${envPath}`, { cause })
  }
  process.env[name] = value
}
