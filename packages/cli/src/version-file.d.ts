// The repository's VERSION file, imported as text (Bun inlines it into the bundle).
declare module "*/VERSION" {
  const text: string;
  export default text;
}
