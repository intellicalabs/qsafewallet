import { bytesToHex, hexToBytes, type Hex } from "viem"

export interface Store {
  get(name: string): Promise<Uint8Array | null>
  set(name: string, value: Uint8Array): Promise<void>
  delete(name: string): Promise<void>
}

function isByteString(value: unknown): value is Hex {
  return typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value)
}

export function memoryStore(): Store {
  const entries = new Map<string, Uint8Array>()
  return {
    async get(name) {
      const value = entries.get(name)
      return value === undefined ? null : new Uint8Array(value)
    },
    async set(name, value) { entries.set(name, new Uint8Array(value)) },
    async delete(name) { entries.delete(name) },
  }
}

export function browserStore(prefix: string): Store {
  const key = (name: string) => JSON.stringify([prefix, name])
  return {
    async get(name) {
      const value = localStorage.getItem(key(name))
      if (value === null) return null
      if (!isByteString(value)) throw new TypeError("Invalid bytes in localStorage")
      return hexToBytes(value)
    },
    async set(name, value) { localStorage.setItem(key(name), bytesToHex(value)) },
    async delete(name) { localStorage.removeItem(key(name)) },
  }
}

const writes = new Map<string, Promise<void>>()

export function fileStore(path: string): Store {
  async function read(file: string): Promise<Map<string, Hex>> {
    const fs = await import("node:fs/promises")
    let json: string
    try {
      json = await fs.readFile(file, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map()
      throw error
    }
    const data: unknown = JSON.parse(json)
    if (data === null || typeof data !== "object" || Array.isArray(data)) throw new TypeError("Invalid store object")
    const entries = new Map<string, Hex>()
    for (const [name, value] of Object.entries(data)) {
      if (!isByteString(value)) throw new TypeError("Invalid bytes in store file")
      entries.set(name, value)
    }
    return entries
  }

  async function change(name: string, value: Hex | null) {
    const { resolve } = await import("node:path")
    const file = resolve(path)
    const previous = writes.get(file)
    const write = async () => {
      const entries = await read(file)
      if (value === null) {
        if (!entries.delete(name)) return
      } else {
        entries.set(name, value)
      }
      const fs = await import("node:fs/promises")
      const temp = file + "." + crypto.randomUUID()
      const handle = await fs.open(temp, "wx", 0o600)
      try {
        try {
          await handle.writeFile(JSON.stringify(Object.fromEntries(entries)))
          await handle.sync()
        } finally {
          await handle.close()
        }
        await fs.rename(temp, file)
      } catch (error) {
        await fs.unlink(temp)
        throw error
      }
      // The rename is durable only once the directory entry reaches the disk.
      const { dirname } = await import("node:path")
      const directory = await fs.open(dirname(file), "r")
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
    }
    const pending = previous ? previous.then(write, write) : write()
    writes.set(file, pending)
    try {
      await pending
    } finally {
      if (writes.get(file) === pending) writes.delete(file)
    }
  }

  return {
    async get(name) {
      const value = (await read(path)).get(name)
      return value === undefined ? null : hexToBytes(value)
    },
    async set(name, value) { await change(name, bytesToHex(value)) },
    async delete(name) { await change(name, null) },
  }
}
