const errorText = (error: Error) => (error.message === "" ? error.name : `${error.name}: ${error.message}`)

/**
 * A short text for what caused a failure, for a message people read, with the errors that caused it in turn:
 * a client's error often wraps the one that says what happened, such as a connection the other side closed.
 */
export const causeText = (cause: unknown): string => {
  if (!(cause instanceof Error)) return String(cause)
  const chain = [errorText(cause)]
  let inner: unknown = cause.cause

  while (inner instanceof Error && chain.length < 5) {
    chain.push(errorText(inner))
    inner = inner.cause
  }

  return chain.join(", because ")
}

/**
 * The same failure as an error that survives a service binding.
 *
 * A binding carries an error's name and its own `message` and nothing else, so a message that a class
 * computes is copied onto the error here.
 */
export const forBinding = (cause: unknown): Error => {
  const error = new Error(cause instanceof Error && cause.message !== "" ? cause.message : String(cause))

  if (cause instanceof Error) error.name = cause.name

  return error
}
