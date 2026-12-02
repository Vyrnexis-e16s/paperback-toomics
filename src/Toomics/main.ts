/* SPDX-License-Identifier: GPL-3.0-or-later */

import {
  BasicRateLimiter,
  Chapter,
  ChapterDetails,
  ChapterProviding,
  CloudflareBypassRequestProviding,
  CloudflareError,
  ContentRating,
  Cookie,
  CookieStorageInterceptor,
  DiscoverSection,
  DiscoverSectionItem,
  DiscoverSectionProviding,
  DiscoverSectionType,
  Extension,
  MangaProviding,
  Metadata,
  PagedResults,
  PaperbackInterceptor,
  Request,
  Response,
  SearchQuery,
  SearchResultItem,
  SearchResultsProviding,
  SourceManga,
} from "@paperback/types";
import { isCloudflareChallenge, isCloudflareHtml, parseJsonOrCloudflare } from "../common/cloudflare";
import {
  TOOMICS_BASE,
  TOOMICS_LANG,
  absoluteUrl,
  parseEnglishDate,
  parseListHtml,
  parsePageHtml,
  parseSearchHtml,
  parseSeriesHtml,
  searchHtmlFromPayload,
} from "./parsers";

const BASE_URL = TOOMICS_BASE;
const LANG = TOOMICS_LANG;
const HOME_URL = `${BASE_URL}/${LANG}`;

const DISPLAY_URL = `${HOME_URL}/index/set_display/?display=A&return=%2F${LANG}%2Fwebtoon%2Franking`;

async function browserCheck(): Promise<CloudflareError> {
  return new CloudflareError(
    {
      url: HOME_URL,
      method: "GET",
      headers: {
        referer: `${BASE_URL}/`,
        origin: BASE_URL,
        "user-agent": await Application.getDefaultUserAgent(),
      },
    },
    "Tap Yes on global.toomics.com/en if it asks, then tap Done.",
  );
}

class ToomicsInterceptor extends PaperbackInterceptor {
  imageReferer = `${BASE_URL}/${LANG}/`;

  override async interceptRequest(request: Request): Promise<Request> {
    const imageRequest = /\.(?:jpe?g|png|webp|gif|avif)(?:$|\?)/i.test(request.url);
    request.headers = {
      ...request.headers,
      referer: imageRequest ? this.imageReferer : `${BASE_URL}/${LANG}/`,
      origin: BASE_URL,
      "user-agent": await Application.getDefaultUserAgent(),
      accept: imageRequest
        ? "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
        : "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9",
    };
    return request;
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    if (isCloudflareChallenge(response, data)) throw await browserCheck();
    return data;
  }
}

type ToomicsImplementation = Extension &
  SearchResultsProviding &
  MangaProviding &
  ChapterProviding &
  CloudflareBypassRequestProviding &
  DiscoverSectionProviding;

export class ToomicsExtension implements ToomicsImplementation {
  requestManager = new ToomicsInterceptor("main");
  cookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });
  globalRateLimiter = new BasicRateLimiter("rateLimiter", {
    numberOfRequests: 2,
    bufferInterval: 1,
    ignoreImages: true,
  });

  private adultReady = false;

  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    this.globalRateLimiter.registerInterceptor();
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      {
        id: "popular",
        title: "Popular",
        type: DiscoverSectionType.featured,
      },
      {
        id: "latest",
        title: "New Comics",
        type: DiscoverSectionType.simpleCarousel,
      },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const path = section.id === "latest" ? "new_comics" : "ranking";
    const parsedItems = await this.loadCatalog(`${HOME_URL}/webtoon/${path}`);
    const itemType = section.id === "latest" ? "simpleCarouselItem" : "featuredCarouselItem";
    const items: DiscoverSectionItem[] = parsedItems.map((it) => ({
      type: itemType,
      mangaId: it.mangaId,
      imageUrl: it.imageUrl,
      title: it.title,
      metadata: undefined,
    }));
    return { items, metadata: undefined };
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const titleQuery = (query.title || "").trim();
    if (!titleQuery) return { items: [], metadata: undefined };

    const [response, data] = await Application.scheduleRequest({
      url: `${BASE_URL}/${LANG}/webtoon/ajax_search`,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "x-requested-with": "XMLHttpRequest",
        accept: "application/json, text/javascript, */*; q=0.01",
      },
      body: `toonData=${encodeURIComponent(titleQuery)}`,
    });
    const payload = parseJsonOrCloudflare<unknown>(response, data, `${BASE_URL}/${LANG}/`);
    const items: SearchResultItem[] = parseSearchHtml(searchHtmlFromPayload(payload)).map((it) => ({
      mangaId: it.mangaId,
      imageUrl: it.imageUrl,
      title: it.title,
      subtitle: undefined,
      metadata: undefined,
    }));
    return { items, metadata: undefined };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const url = this.mangaUrl(mangaId);
    const html = await this.fetchHtml(url);
    const { info } = parseSeriesHtml(html);

    return {
      mangaId,
      mangaInfo: {
        primaryTitle: info.title,
        secondaryTitles: [],
        thumbnailUrl: info.thumbnailUrl,
        author: info.author,
        artist: info.artist,
        synopsis: info.synopsis,
        contentRating: ContentRating.ADULT,
        status: info.status,
        contentType: "comic",
        tagGroups:
          info.tags.length > 0
            ? [
                {
                  id: "genres",
                  title: "Genres",
                  tags: info.tags.map((tag) => ({
                    id: tag.toLowerCase().replace(/\s+/g, "-"),
                    title: tag,
                  })),
                },
              ]
            : [],
        shareUrl: url,
      },
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const html = await this.fetchHtml(this.mangaUrl(sourceManga.mangaId));
    const { chapters } = parseSeriesHtml(html);
    return chapters.map((chapter) => ({
      chapterId: chapter.chapterId,
      sourceManga,
      title: chapter.title,
      volume: 0,
      chapNum: Number.isFinite(chapter.chapNum) ? chapter.chapNum : -1,
      publishDate: parseEnglishDate(chapter.dateText),
      langCode: "🇬🇧",
    }));
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const url = this.chapterUrl(chapter.chapterId);
    let html = await this.fetchHtml(url);
    let parsed = parsePageHtml(html);

    if (parsed.needsAgeConfirm) {
      await this.confirmAdultDisplay();
      html = await this.fetchHtml(url);
      parsed = parsePageHtml(html);
    }

    if (parsed.needsAgeConfirm) {
      throw new Error(
        "Toomics asked for a confirmation before this chapter can open. Use the cloud button in Discover, finish the check, then try again.",
      );
    }

    if (parsed.pages.length === 0) {
      throw new Error(
        "This chapter has no pages to read from the catalog.",
      );
    }

    this.requestManager.imageReferer = parsed.viewerUrl || url;
    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: parsed.pages.map((page) => absoluteUrl(page)),
    };
  }

  getMangaShareUrl(mangaId: string): string {
    return this.mangaUrl(mangaId);
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    const kept = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
    for (const cookie of cookies) {
      if (!cookie?.name) continue;
      if (cookie.expires && cookie.expires.getTime() <= Date.now()) continue;
      this.cookieStorageInterceptor.setCookie({
        name: cookie.name,
        value: cookie.value ?? "",
        domain: cookie.domain || "global.toomics.com",
        path: cookie.path || "/",
        expires: cookie.expires ?? kept,
      });
    }
    this.adultReady = false;
  }

  private async loadCatalog(url: string) {
    let html = await this.fetchHtml(url);
    let items = parseListHtml(html);

    if (items.length === 0 || this.isAgeWall(html)) {
      const confirmed = await this.fetchHtml(DISPLAY_URL);
      const confirmedItems = parseListHtml(confirmed);
      if (confirmedItems.length > 0) {
        html = confirmed;
        items = confirmedItems;
      } else if (this.isAgeWall(confirmed)) {
        html = confirmed;
        items = [];
      }
    }

    if (items.length === 0 && !this.isAgeWall(html) && url !== HOME_URL) {
      html = await this.fetchHtml(HOME_URL);
      items = parseListHtml(html);
    }

    if (items.length === 0 && this.isAgeWall(html)) {
      throw await browserCheck();
    }

    if (items.length === 0) {
      items = await this.titlesFromSearch("a");
    }

    if (items.length === 0) {
      if (isCloudflareHtml(html) || html.length < 1500) throw await browserCheck();
      throw new Error("Toomics returned no titles. Pull to refresh.");
    }
    return items;
  }

  private isAgeWall(html: string): boolean {
    return html.includes("section_age_verif") || html.includes("contents_age");
  }

  private async titlesFromSearch(term: string) {
    const [response, data] = await Application.scheduleRequest({
      url: `${BASE_URL}/${LANG}/webtoon/ajax_search`,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "x-requested-with": "XMLHttpRequest",
        accept: "application/json, text/javascript, */*; q=0.01",
      },
      body: `toonData=${encodeURIComponent(term)}`,
    });
    const payload = parseJsonOrCloudflare<unknown>(response, data, HOME_URL);
    return parseSearchHtml(searchHtmlFromPayload(payload));
  }

  private async confirmAdultDisplay(): Promise<void> {
    if (this.adultReady) return;
    await this.fetchHtml(DISPLAY_URL);
    this.adultReady = true;
  }

  private mangaUrl(mangaId: string): string {
    const path = mangaId.replace(/^\/+/, "");
    if (path.startsWith("http")) return path;
    return `${BASE_URL}/${path}`;
  }

  private chapterUrl(chapterId: string): string {
    if (chapterId.startsWith("http")) return chapterId;
    return `${BASE_URL}${chapterId.startsWith("/") ? "" : "/"}${chapterId}`;
  }

  private async fetchHtml(url: string): Promise<string> {
    const [response, data] = await Application.scheduleRequest({ url, method: "GET" });
    if (response.status === 404) throw new Error("Content not found");
    return Application.arrayBufferToUTF8String(data);
  }
}

export const Toomics = new ToomicsExtension();
