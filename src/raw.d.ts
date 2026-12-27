/** A file imported with `?raw`, which the bundler and Bun inline as its UTF-8 text. */
declare module "*?raw" {
  const text: string
  export default text
}
