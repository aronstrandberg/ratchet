import { Effect, Schema } from "effect"

/** A pull request as GitHub addresses it. */
export const PullRequestRef = Schema.Struct({
  owner: Schema.String.pipe(Schema.check(Schema.isPattern(/^[\w.-]+$/))),
  repo: Schema.String.pipe(Schema.check(Schema.isPattern(/^[\w.-]+$/))),
  number: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
})

export type PullRequestRef = typeof PullRequestRef.Type

/** One check on a pull request's head commit: a check run or a commit status. */
export const Check = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(["pending", "success", "failure"]),
  /** Whether the base branch requires this check before a merge. */
  required: Schema.Boolean,
  /** Whether the check is a code review by a bot, such as Claude Code Review or Cursor Bugbot. */
  review: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  /** What the check says of itself in one line, such as which lanes failed. Written by the CI system. */
  summary: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
})

export type Check = typeof Check.Type

/** A review thread on a pull request, without its text. */
export const Thread = Schema.Struct({
  id: Schema.String,
  resolved: Schema.Boolean,
  /** Login of who opened the thread. */
  author: Schema.String,
  /** Login of who wrote its latest comment. */
  lastAuthor: Schema.String,
})

export type Thread = typeof Thread.Type

/** A review someone submitted on a pull request, without its text. */
export const Review = Schema.Struct({
  id: Schema.String,
  author: Schema.String,
  state: Schema.Literals(["approved", "changes_requested", "commented", "dismissed", "pending"]),
})

export type Review = typeof Review.Type

/**
 * A comment on a pull request that a review tool wrote, such as a Dragonfly review, without its text. `kind` is
 * the heading that names the tool's review.
 */
export const ReviewComment = Schema.Struct({
  id: Schema.String,
  author: Schema.String,
  kind: Schema.String,
})

export type ReviewComment = typeof ReviewComment.Type

/**
 * A pull request as GitHub holds it at one moment, without any comment text.
 *
 * The gateway reads it and makes no judgement. The hub decides what changed and whom that concerns.
 */
export const PullRequestFacts = Schema.Struct({
  ref: PullRequestRef,
  title: Schema.String,
  state: Schema.Literals(["open", "merged", "closed"]),
  draft: Schema.Boolean,
  /** The head commit. */
  head: Schema.String,
  /** The commit a merged pull request became on its base branch, or null for one that is not merged. */
  mergeCommit: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  mergeable: Schema.Literals(["mergeable", "conflicting", "unknown"]),
  reviewDecision: Schema.NullOr(Schema.Literals(["approved", "changes_requested", "review_required"])),
  queued: Schema.Boolean,
  checks: Schema.Array(Check),
  threads: Schema.Array(Thread),
  reviews: Schema.Array(Review),
  reviewComments: Schema.Array(ReviewComment).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** Login the gateway's token belongs to, to tell my own activity from other people's. */
  viewer: Schema.String,
})

export type PullRequestFacts = typeof PullRequestFacts.Type
