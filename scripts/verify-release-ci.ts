/** A successful workflow can still have skipped jobs. Verify the individual gates. */
const required = new Map<string, readonly string[]>([
  ["Verify", ["Build package", "Run tests", "Run type tests", "Check query inference and decoding budgets", "Verify npm package layout"]],
  ...[22, 24, 26].map((version) =>
    [`Verify Node ${version}`, ["Typecheck production sources without Bun globals", "Smoke test packed packages"]] as const),
  ...["Integration", "Integration Node 24", "Integration Node 26"].map((name) =>
    [name, ["Run integration tests"]] as const)
] as const)

interface Check {
  readonly name: string
  readonly conclusion: string
}

interface Run {
  readonly headSha: string
  readonly conclusion: string
  readonly jobs: readonly (Check & { readonly steps: readonly Check[] })[]
}

export const verifyReleaseCi = (commit: string, run: Run) => {
  if (!/^[0-9a-f]{40}$/.test(commit) || run.headSha !== commit) throw new Error("CI ran on a different commit")
  if (run.conclusion !== "success") throw new Error("CI has not passed")
  for (const [name, steps] of required) {
    const job = run.jobs.find((job) => job.name === name)
    if (job?.conclusion !== "success") throw new Error(`Missing or unsuccessful job ${name}`)
    for (const step of steps) {
      if (job.steps.find((item) => item.name === step)?.conclusion !== "success") {
        throw new Error(`Missing or unsuccessful step ${name} / ${step}`)
      }
    }
  }
}

if (import.meta.main) {
  verifyReleaseCi(Bun.argv[2] ?? "", await Bun.stdin.json())
}
