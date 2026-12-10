import { expect, test } from "bun:test"
import { checksOf, reviewCommentKind } from "./github.ts"

const run = (name: string, conclusion: string | null, status = "COMPLETED") => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  isRequired: true,
})

test("a run that a newer push cancelled is not a failure, and a duplicate run of the same check decides it", () => {
  const checks = checksOf({ review: [], approval: [] }, [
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

test("the checks that wait for approvals are left out, and a check's title is its summary on one line", () => {
  const checks = checksOf({ review: [], approval: ["buildkite/merge-gates"] }, [
    run("buildkite/merge-gates", "FAILURE"),
    { ...run("ci", "FAILURE"), title: "ci failed\n(1 of 6 lanes)" },
  ])

  expect(checks).toEqual([{ name: "ci", state: "failure", required: true, review: false, summary: "ci failed (1 of 6 lanes)" }])
})

test("a comment that opens with a review tool's heading holds its review, and a reply to it holds none", () => {
  const headings = ["dragonfly review"]

  expect(reviewCommentKind(headings, "## Dragonfly review (automatic)\n\nNo human checked these findings.")).toBe("Dragonfly review")
  expect(reviewCommentKind(headings, "Dragonfly review reply 179d51e7 - 1: fixed")).toBeNull()
  expect(reviewCommentKind(headings, "LGTM, thanks")).toBeNull()
})
