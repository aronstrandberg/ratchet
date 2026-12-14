/** A pull request a shell command created, as Ratchet's `pr_register` takes it. */
export interface CreatedPullRequest {
  readonly owner: string
  readonly repo: string
  readonly number: number
}

// A command that opens pull requests: `gh pr create`, a POST to the pulls API through `gh api`, or a stack tool's
// submit. Anything else that prints a pull request's address, such as `gh pr view`, opens nothing.
const creates = [
  /(?:^|[\s;&|(])gh\s+pr\s+create\b/,
  /(?:^|[\s;&|(])gh\s+api\b(?=[^;&|]*\/pulls\b)(?=[^;&|]*(?:-X|--method)\s+POST\b)/,
  /(?:^|[\s;&|(])(?:jj(?:-stack)?\s+submit|jj-submit)\b/,
]

const address = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g

/**
 * The pull requests a shell command opened, read from its output. A command that failed, or that opens none,
 * gives none.
 */
export const createdPullRequests = (command: string, exitCode: number | null, output: string): ReadonlyArray<CreatedPullRequest> => {
  if (exitCode !== 0 || !creates.some((pattern) => pattern.test(command))) return []

  const found = new Map<string, CreatedPullRequest>()

  for (const [, owner, repo, number] of output.matchAll(address)) {
    if (owner === undefined || repo === undefined || number === undefined) continue
    found.set(`${owner}/${repo}#${number}`.toLowerCase(), { owner, repo, number: Number(number) })
  }

  return [...found.values()]
}
