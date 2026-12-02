// markdown-it-footnote 4.0.0 ships no types (T-INV-66).
declare module "markdown-it-footnote" {
  import type MarkdownIt from "markdown-it";
  const footnotePlugin: (md: MarkdownIt) => void;
  export default footnotePlugin;
}
