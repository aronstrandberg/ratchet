import type { Wake } from "../protocol/wake.ts"

/** What one wake-up about a resource says, in the parts its text is made of. */
interface Parts {
  /** What the resource is called, such as `pull request lovablelabs/lovable#12`. */
  readonly label: string
  /** The lines that say what changed, and what the session last said about its work on the resource. */
  readonly lines: ReadonlyArray<string>
  /** Which task it belongs to, in a sentence. */
  readonly belongs: string
}

const heading = /^Ratchet: (.+) changed\.$/

/** The parts of a wake-up's text, or null for a text that is not about a resource. */
export const partsOf = (text: string): Parts | null => {
  const [first = "", ...rest] = text.split("\n")
  const label = heading.exec(first)?.[1]

  if (label === undefined) return null

  return {
    label,
    lines: rest.filter((line) => line.startsWith("- ") || line.startsWith("You last said")),
    belongs: rest.find((line) => line.startsWith("It belongs to")) ?? "",
  }
}

const footer =
  "This is an automatic notification, not a message from the user. Read each change at its source before you act on it."

/**
 * One wake-up for several about resources, so a session hears a burst of changes, such as a stack that
 * entered the merge queue and left it, once.
 *
 * It starts a turn when one of them does, and is screened only when every one that starts a turn is. Its
 * ID and time follow from the wake-ups it holds, so the same ones gathered again are the same message.
 */
export const gather = (first: Wake, ...more: ReadonlyArray<Wake>): Wake => {
  const sorted = [first, ...more].toSorted((a, b) => a.queuedAt - b.queuedAt || a.id.localeCompare(b.id))

  const parts = sorted.flatMap((wake) => {
    const found = partsOf(wake.text)

    return found === null ? [] : [found]
  })

  const sections = parts.map((part) => [`${part.label}:`, ...part.lines].join("\n"))
  const belongs = [...new Set(parts.flatMap((part) => (part.belongs === "" ? [] : [part.belongs])))]
  const turning = sorted.filter((wake) => wake.resume)

  return {
    id: `gathered:${sorted.map((wake) => wake.id).join(",")}`,
    session: first.session,
    text: [`Ratchet: ${parts.length} things you follow changed.`, "", sections.join("\n\n"), "", ...belongs, footer].join("\n"),
    queuedAt: Math.max(...sorted.map((wake) => wake.queuedAt)),
    card: null,
    resume: turning.length > 0,
    screen: turning.length > 0 && turning.every((wake) => wake.screen),
    gather: true,
  }
}
