// Text imports: esbuild (build.mjs) and Vite (vitest) both return the file as a string.
declare module "*.css?inline" {
  const text: string;
  export default text;
}
declare module "*.svg?raw" {
  const text: string;
  export default text;
}
