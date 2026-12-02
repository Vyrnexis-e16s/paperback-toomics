/* SPDX-License-Identifier: GPL-3.0-or-later */

import * as cheerio from "cheerio";
import type { Cheerio, CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";

export const TOOMICS_BASE = "https://global.toomics.com";
export const TOOMICS_LANG = "en";

/**
 * Desktop Chrome. Toomics serves a different DOM to mobile user agents, and
 * the listing selectors only match the desktop layout.
 */
export const TOOMICS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export interface ToomicsTitle {
  mangaId: string;
  title: string;
  imageUrl: string;
}

export interface ToomicsSeriesInfo {
  title: string;
  synopsis: string;
  thumbnailUrl: string;
  author?: string;
  artist?: string;
  tags: string[];
  status: string;
}

export interface ToomicsChapterItem {
  chapterId: string;
  title: string;
  chapNum: number;
  dateText: string;
}

export interface ToomicsPages {
  pages: string[];
  viewerUrl: string;
  needsAgeConfirm: boolean;
}

const UNICODE_ESCAPE = /\\u([0-9A-Fa-f]{4})|\\U([0-9A-Fa-f]{8})/g;
const LITERAL_ESCAPE = /\\n|\\r|\\/g;

/** Undo the extra escapes Toomics leaves inside the search HTML string. */
export function decodeSearchHtml(raw: string): string {
  const unicode = raw.replace(UNICODE_ESCAPE, (_match, shortHex: string, longHex: string) => {
    const hex = shortHex || longHex;
    const code = Number.parseInt(hex, 16);
    if (!Number.isFinite(code)) return "";
    return String.fromCodePoint(code);
  });
  return unicode.replace(LITERAL_ESCAPE, "");
}

export function searchHtmlFromPayload(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const webtoon = (data as { webtoon?: { sHtml?: unknown } }).webtoon;
  if (!webtoon || typeof webtoon.sHtml !== "string") return "";
  return decodeSearchHtml(webtoon.sHtml);
}

export function parseListHtml(html: string): ToomicsTitle[] {
  return parseCatalogHtml(html);
}

/** Read a homepage section such as `top_ranking` or `weekly`, then any other list. */
export function parseCatalogHtml(html: string, section?: string): ToomicsTitle[] {
  const clicked = parseClickToon(html, section);
  if (section && clicked.length > 0) return clicked;
  return mergeTitles(clicked, parseList(cheerio.load(html)), parseListRaw(html));
}

export function parseSearchHtml(html: string): ToomicsTitle[] {
  const $ = cheerio.load(html);
  const items: ToomicsTitle[] = [];
  const seen = new Set<string>();

  $("#search-list-items li").each((_, element) => {
    const el = $(element);
    const title = el.find("strong").first().text().replace(/\s+/g, " ").trim();
    const anchor = el.find("a.relative").first();
    if (!title || anchor.length === 0) return;
    const mangaId = seriesPathFromSearchHref(anchor.attr("href") || "");
    if (!mangaId || seen.has(mangaId)) return;
    seen.add(mangaId);
    items.push({
      mangaId,
      title,
      imageUrl: absoluteUrl(anchor.find("img").first().attr("src") || el.find("img").first().attr("src") || ""),
    });
  });

  return items;
}

export function parseSeriesHtml(html: string): { info: ToomicsSeriesInfo; chapters: ToomicsChapterItem[] } {
  const $ = cheerio.load(html);
  const header = $("#glo_contents section.relative").filter((_, element) => {
    return $(element).find("img[src*='thumb']").length > 0;
  }).first();

  if (header.length === 0) {
    throw new Error("Could not find the Toomics series header.");
  }

  const title = header.find("h2").first().text().replace(/\s+/g, " ").trim();
  if (!title) throw new Error("Could not find the Toomics series title.");

  const creators = header
    .find("a[href*='searchtype=author']")
    .toArray()
    .map((el) => $(el).text().replace(/\s+/g, " ").trim())
    .filter((name) => name.length > 0);

  const genreText = header.find("h2").first().next("div").find("li").eq(1).text();
  const genres = genreText.split("·").map((part) => part.trim()).filter((part) => part.length > 0);
  const keywordTags = header
    .find("a[data-tag-name]")
    .toArray()
    .map((el) => ($(el).attr("data-tag-name") || "").trim())
    .filter((tag) => tag.length > 0);
  const tags = [...new Set([...genres, ...keywordTags, "Webtoon"])];

  const synopsis =
    header.find(".break-noraml.text-xs, .break-normal.text-xs").first().text().replace(/\s+/g, " ").trim();
  const thumbnailUrl = absoluteUrl($("head meta[property='og:image']").attr("content") || "");
  const headerText = header.text().toLowerCase();

  return {
    info: {
      title,
      synopsis,
      thumbnailUrl,
      artist: creators[0],
      author: creators.length > 0 ? creators[creators.length - 1] : undefined,
      tags,
      status: parseStatus(headerText),
    },
    chapters: parseFreeChapters($),
  };
}

export function parsePageHtml(html: string): ToomicsPages {
  const $ = cheerio.load(html);
  if ($("div.section_age_verif").length > 0) {
    return { pages: [], viewerUrl: "", needsAgeConfirm: true };
  }

  const viewerUrl = $("head meta[property='og:url']").attr("content") || "";
  const pages: string[] = [];
  $("div[id^='load_image_'] img").each((_, element) => {
    const src = ($(element).attr("data-src") || "").trim();
    if (!src || src.startsWith("data:")) return;
    pages.push(absoluteUrl(src));
  });
  return { pages, viewerUrl, needsAgeConfirm: false };
}

/**
 * Search anchors go through `Base.setFamilyMode('N', '<url>')`.
 * The series id is the `toon` query value. The returned path is the episode
 * list with the suffix the site expects, so the series page stays on the
 * episode list instead of jumping into a chapter.
 */
export function seriesPathFromSearchHref(href: string): string | undefined {
  const marker = "Base.setFamilyMode('N', '";
  const at = href.indexOf(marker);
  const raw = at >= 0 ? (href.slice(at + marker.length).split("'")[0] ?? "") : href;
  if (!raw) return undefined;

  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }

  const url = resolveUrl(decoded);
  if (!url) return undefined;
  const toon = url.searchParams.get("toon") ?? url.pathname.match(/\/toon\/(\d+)/)?.[1];
  if (!toon || !/^\d+$/.test(toon)) return undefined;
  return `/${TOOMICS_LANG}/webtoon/episode/toon/${toon}/search/Y`;
}

/** Append the listing suffix used by the current Toomics episode pages. */
export function listingPath(href: string): string {
  const url = resolveUrl(href);
  if (!url) return "";
  const path = `${url.pathname}${url.search}`.replace(/\/+$/, "");
  if (path.endsWith("/search/Y")) return path;
  return `${path}/search/Y`;
}

export function chapterPath(href: string): string {
  const url = resolveUrl(href);
  if (!url) return "";
  if (url.hostname === "global.toomics.com" || url.hostname.endsWith(".toomics.com")) {
    return `${url.pathname}${url.search}`;
  }
  return url.toString();
}

export function absoluteUrl(src: string): string {
  const value = (src || "").trim();
  if (!value) return "";
  if (value.startsWith("http://") || value.startsWith("https://")) return value;
  if (value.startsWith("//")) return `https:${value}`;
  if (value.startsWith("/")) return `${TOOMICS_BASE}${value}`;
  return `${TOOMICS_BASE}/${value}`;
}

export function parseEnglishDate(dateText: string | undefined): Date {
  if (!dateText) return new Date(0);
  const text = dateText.replace(/\s+/g, " ").trim();
  const match = text.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (!match) {
    const fallback = new Date(text);
    return Number.isNaN(fallback.getTime()) ? new Date(0) : fallback;
  }
  const months: Record<string, number> = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
    apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
    aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9,
    nov: 10, november: 10, dec: 11, december: 11,
  };
  const month = months[match[1].toLowerCase().replace(/\.$/, "")];
  if (month === undefined) return new Date(0);
  return new Date(Date.UTC(Number(match[3]), month, Number(match[2])));
}

function parseList($: CheerioAPI): ToomicsTitle[] {
  const items: ToomicsTitle[] = [];
  const seen = new Set<string>();

    $("li > div.visual a:has(img)").each((_, element) => {
      const el = $(element);
      const title = ownText(el.find("h4[class$='title']").first());
      if (!title) return;
      const mangaId = listingPath(el.attr("href") || "");
      if (!mangaId || seen.has(mangaId)) return;
      const img = el.find("img").first();
      seen.add(mangaId);
      items.push({
        mangaId,
        title,
        imageUrl: absoluteUrl(img.attr("data-original") || img.attr("src") || ""),
      });
    });

    if (items.length === 0) {
      $("a[href*='/webtoon/episode/toon/'], a[class*='toon']").each((_, element) => {
        const el = $(element);
        const card = el.closest("li").length > 0 ? el.closest("li") : el;
        const img = el.find("img").first().length > 0 ? el.find("img").first() : card.find("img").first();
        const title = cardTitle(el, card, img) || textOf(el.find("[class*='title'], [class*='tit']").first());
        if (!title) return;
        const mangaId = listingPath(el.attr("href") || "");
        if (!mangaId || seen.has(mangaId) || !mangaId.includes("/toon/")) return;
        seen.add(mangaId);
        items.push({
          mangaId,
          title,
          imageUrl: absoluteUrl(
            img.attr("data-original") || img.attr("data-src") || img.attr("src") || "",
          ),
        });
      });
    }

    return items;
  }

function parseFreeChapters($: CheerioAPI): ToomicsChapterItem[] {
  const chapters: ToomicsChapterItem[] = [];
  const seen = new Set<string>();

  // coin-type1 is a free chapter. coin-type6 is one this account already read.
  // Every other coin class is a locked paid episode and is left out.
  $("li.normal_ep").each((_, element) => {
    const el = $(element);
    if (el.find(".coin-type1, .coin-type6").length === 0) return;
    const onclick = el.find("a").first().attr("onclick") || "";
    const href = hrefFromOnclick(onclick);
    if (!href) return;
    const chapterId = chapterPath(href);
    if (!chapterId || seen.has(chapterId)) return;
    seen.add(chapterId);
    const num = el.find("div.cell-num").first().text().replace(/\s+/g, " ").trim();
    const name = ownText(el.find("div.cell-title strong").first());
    const time = el.find("div.cell-time time").first();
    chapters.push({
      chapterId,
      title: num ? `${num} - ${name}` : name,
      chapNum: Number.parseFloat(num),
      dateText: time.attr("datetime") || time.text(),
    });
  });

  return chapters.reverse();
}

function hrefFromOnclick(onclick: string): string {
  const single = onclick.match(/href='([^']+)'/);
  if (single) return single[1];
  const double = onclick.match(/href="([^"]+)"/);
  return double?.[1] ?? "";
}

const SKIP_TITLES = new Set(["read more", "end", "up", "new", "all", "complete", "yes", "no"]);

const CLICK_TOON =
  /SectionClick\.clickToon\(\s*'([^']*\/webtoon\/episode\/toon\/\d+[^']*)'\s*,\s*'(\d+)'\s*,\s*'([^']*)'\s*\)/g;

function parseClickToon(html: string, section?: string): ToomicsTitle[] {
  const items: ToomicsTitle[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(CLICK_TOON)) {
    if (section && match[3] !== section) continue;
    const mangaId = listingPath(match[1] ?? "");
    if (!mangaId || seen.has(mangaId) || !mangaId.includes("/toon/")) continue;
    const at = match.index ?? 0;
    const end = html.indexOf("</a>", at);
    const window = html.slice(at, end > at ? Math.min(end, at + 12000) : at + 8000);
    const titled = window.match(/line-clamp-2[^>]*>([\s\S]*?)<\/p>/i);
    const title = cleanTitle((titled?.[1] ?? "").replace(/<[^>]+>/g, " ")) || titleFromWindow(window);
    if (!title) continue;
    seen.add(mangaId);
    const image = window.match(/<img[^>]*\ssrc=["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i);
    items.push({
      mangaId,
      title,
      imageUrl: absoluteUrl(image?.[1] ?? ""),
    });
  }
  return items;
}

function mergeTitles(...groups: ToomicsTitle[][]): ToomicsTitle[] {
  const items: ToomicsTitle[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const item of group) {
      if (!item.mangaId || seen.has(item.mangaId)) continue;
      seen.add(item.mangaId);
      items.push(item);
    }
  }
  return items;
}

function parseListRaw(html: string): ToomicsTitle[] {
  const items: ToomicsTitle[] = [];
  const seen = new Set<string>();
  const pattern = /href\s*=\s*["']([^"']*\/webtoon\/episode\/toon\/\d+[^"']*)["']/gi;
  for (const match of html.matchAll(pattern)) {
    const href = match[1] ?? "";
    const mangaId = listingPath(href);
    if (!mangaId || seen.has(mangaId) || !mangaId.includes("/toon/")) continue;
    const at = match.index ?? 0;
    const window = html.slice(Math.max(0, at - 200), at + 1400);
    const title = titleFromWindow(window);
    if (!title) continue;
    seen.add(mangaId);
    const image = window.match(
      /(?:data-original|data-src|src)\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i,
    );
    items.push({
      mangaId,
      title,
      imageUrl: absoluteUrl(image?.[1] ?? ""),
    });
  }
  return items;
}

function titleFromWindow(window: string): string {
  const preferred = window.matchAll(
    /class\s*=\s*["'][^"']*(?:title|tit)[^"']*["'][^>]*>\s*([^<]{2,80})/gi,
  );
  for (const hit of preferred) {
    const text = cleanTitle(hit[1] ?? "");
    if (text) return text;
  }
  const tags = window.matchAll(/<(?:h4|h3|h2|strong|p|span)\b[^>]*>\s*([^<]{2,80})/gi);
  for (const hit of tags) {
    const text = cleanTitle(hit[1] ?? "");
    if (text) return text;
  }
  return "";
}

function cleanTitle(value: string): string {
  let text = value.replace(/&amp;/g, "&").replace(/&#039;/g, "'").replace(/\s+/g, " ").trim();
  text = text.replace(/^(?:up|new)\s+(?=\S)/i, "");
  if (text.length < 2 || SKIP_TITLES.has(text.toLowerCase())) return "";
  return text;
}

function textOf(el: Cheerio<AnyNode>): string {
  return cleanTitle(el.text());
}

function cardTitle(
  el: Cheerio<AnyNode>,
  card: Cheerio<AnyNode>,
  img: Cheerio<AnyNode>,
): string {
  const candidates = [
    ownText(el.find("h4[class$='title'], h4.title, strong.toon-dcard__title").first()),
    ownText(card.find("h4[class$='title'], h4.title, strong.toon-dcard__title, span.toon__subtitle").first()),
    ownText(el.find("h4, strong").first()),
    (img.attr("alt") || "").trim(),
  ];
  for (const candidate of candidates) {
    if (!candidate || candidate.toLowerCase() === "read more") continue;
    return candidate;
  }
  return "";
}

function ownText(el: Cheerio<AnyNode>): string {
  return el
    .contents()
    .filter((_, node) => node.type === "text")
    .text()
    .replace(/\s+/g, " ")
    .trim();
}

function parseStatus(text: string): string {
  if (text.includes("completed") || text.includes("complete")) return "Completed";
  if (text.includes("hiatus")) return "Hiatus";
  if (text.includes("ongoing")) return "Ongoing";
  return "Unknown";
}

function resolveUrl(href: string): URL | undefined {
  const value = href.trim();
  if (!value) return undefined;
  try {
    if (value.startsWith("http://") || value.startsWith("https://")) return new URL(value);
    if (value.startsWith("//")) return new URL(`https:${value}`);
    if (value.startsWith("/")) return new URL(value, TOOMICS_BASE);
    return new URL(value, `${TOOMICS_BASE}/`);
  } catch {
    return undefined;
  }
}
