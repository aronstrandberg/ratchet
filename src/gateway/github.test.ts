import { expect, test } from "bun:test"
import { checksOf } from "./github.ts"

const run = (name: string, conclusion: string | null, status = "COMPLETED") => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  isRequired: true,
})

test("a run that a newer push cancelled is not a failure, and a duplicate run of the same check decides it", () => {
  const checks = checksOf([], [
    run("cancel", "CANCELLED"),
    run("test-go", "CANCELLED"),
    run("test-go", "SUCCESS"),
    run("lint", "FAILURE"),
    run("stale", "STALE"),
  ])

  expect(checks.map((check) => [check.name, check.state])).toEqual([
    ["cancel", "pending"],
    ["test-go", "success"],
    ["lint", "failure"],
    ["stale", "pending"],
  ])
})
