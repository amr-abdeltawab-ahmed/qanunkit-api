import { parse, type DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.Node;

const NON_CONTENT = new Set("script style noscript iframe object embed template nav header footer form svg".split(" "));
const BLOCKS = new Set("p div li tr h1 h2 h3 h4 h5 h6 section article blockquote pre table ul ol dd dt".split(" "));

/** Visible text of an HTML document or fragment, with block elements as line breaks. */
export function extractHtmlText(html: string): string {
  const document = parse(html);
  const root = document.childNodes.find((n) => n.nodeName === "html");
  const body = root && "childNodes" in root ? root.childNodes.find((n) => n.nodeName === "body") : undefined;

  // An explicit stack, so deeply nested markup cannot overflow the call stack.
  const stack: (Node | string)[] = [body ?? document];
  let text = "";
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (typeof node === "string") text += node;
    else if (node.nodeName === "#text") text += (node as DefaultTreeAdapterTypes.TextNode).value;
    else if (node.nodeName === "br") text += "\n";
    else if ("childNodes" in node && !NON_CONTENT.has(node.nodeName)) {
      if (node.nodeName === "td" || node.nodeName === "th") stack.push(" ");
      else if (BLOCKS.has(node.nodeName)) stack.push("\n");
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!);
    }
  }
  return text;
}
