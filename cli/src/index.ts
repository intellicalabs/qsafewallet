import { parse, usage, UsageError } from "./args"

async function main() {
  const command = parse(process.argv.slice(2))
  if (command.name === "help") {
    console.log(usage)
    return
  }
  if (command.name === "fee-wallet") {
    const { feeWallet } = await import("./feewallet")
    await feeWallet(command.wait)
    return
  }
  if (command.name === "topic") {
    const { createTopic } = await import("./topic")
    await createTopic()
    return
  }
  const { run } = await import("./run")
  await run(command)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : "Command failed")
  if (error instanceof UsageError) console.error(usage)
  process.exitCode = error instanceof UsageError ? 2 : 1
})
