import * as cheerio from "cheerio";

const NON_CONTENT = "script, style, noscript, iframe, object, embed, template, nav, header, footer, form, svg";
const BLOCKS = "p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, blockquote, pre, table, ul, ol, dd, dt";

/** Visible text of an HTML document or fragment, with block elements as line breaks. */
export function extractHtmlText(html: string): string {
  const $ = cheerio.load(html);
  $(NON_CONTENT).remove();
  $("br").replaceWith("\n");
  $("td, th").append(" ");
  $(BLOCKS).append("\n");
  const body = $("body");
  return body.length ? body.text() : $.root().text();
}
