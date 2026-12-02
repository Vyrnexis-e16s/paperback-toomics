/* SPDX-License-Identifier: GPL-3.0-or-later */

import { ContentRating, ExtensionInfo, SourceIntents } from "@paperback/types";

export default {
  name: "Toomics",
  description: "English catalog from global.toomics.com.",
  version: "1.0.5",
  icon: "icon.png",
  language: "en",
  contentRating: ContentRating.ADULT,
  capabilities: [
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
  ],
  badges: [],
  developers: [{ name: "Vyrnexis-e16s" }],
} satisfies ExtensionInfo;
