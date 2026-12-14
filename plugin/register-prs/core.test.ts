import { expect, test } from "bun:test"
import { createdPullRequests } from "./core.ts"

test("gh pr create opens the pull request whose address it prints", () => {
  expect(createdPullRequests("gh pr create --head a/b --base main --title t", 0, "https://github.com/lovablelabs/lovable/pull/12\n")).toEqual([
    { owner: "lovablelabs", repo: "lovable", number: 12 },
  ])
})

test("a POST to the pulls API and a stack submit open pull requests, each address once", () => {
  const out = '{"html_url":"https://github.com/o/r/pull/3"} https://github.com/o/r/pull/3 https://github.com/o/r/pull/4'

  expect(createdPullRequests("gh api repos/o/r/pulls -X POST -f head=x", 0, out)).toHaveLength(2)
  expect(createdPullRequests("jj submit @-", 0, out)).toHaveLength(2)
})

test("a command that only reads a pull request, or a failed create, opens none", () => {
  const out = "https://github.com/o/r/pull/3"

  expect(createdPullRequests("gh pr view 3 --json url", 0, out)).toEqual([])
  expect(createdPullRequests("gh api repos/o/r/pulls/3", 0, out)).toEqual([])
  expect(createdPullRequests("gh pr create --fill", 1, out)).toEqual([])
})
