export async function observe(hook: () => void | Promise<void>): Promise<void> {
  try {
    await hook()
  } catch {
    // Hooks only observe; a failing logger must not change what was delivered.
  }
}
