import { expect, test } from "bun:test"
import { verifyReleaseCi } from "../../../scripts/verify-release-ci.ts"

const sha = "a".repeat(40)
const job = (name: string, ...steps: string[]) => ({
  name, conclusion: "success", steps: steps.map((name) => ({ name, conclusion: "success" }))
})
const green = {
  headSha: sha, conclusion: "success",
  jobs: [
    job("Verify", "Build package", "Run tests", "Run type tests", "Check query inference and decoding budgets", "Verify npm package layout"),
    ...[22, 24, 26].map((node) => job(`Verify Node ${node}`, "Typecheck production sources without Bun globals", "Smoke test packed packages")),
    ...["Integration", "Integration Node 24", "Integration Node 26"].map((name) => job(name, "Run integration tests"))
  ]
}

test("publication requires all checks on the exact release commit", () => {
  expect(() => verifyReleaseCi(sha, green)).not.toThrow()
  expect(() => verifyReleaseCi("b".repeat(40), green)).toThrow("different commit")
  expect(() => verifyReleaseCi(sha, { ...green, conclusion: "failure" })).toThrow("not passed")
  for (const item of green.jobs) {
    expect(() => verifyReleaseCi(sha, { ...green, jobs: green.jobs.filter(j => j !== item) })).toThrow(item.name)
    for (const step of item.steps) {
      const jobs = green.jobs.map(j => j === item
        ? { ...j, steps: j.steps.map(s => s === step ? { ...s, conclusion: "skipped" } : s) }
        : j)
      expect(() => verifyReleaseCi(sha, { ...green, jobs })).toThrow(step.name)
    }
  }
})
