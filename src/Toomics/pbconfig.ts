/* SPDX-License-Identifier: GPL-3.0-or-later */

import { ContentRating, ExtensionInfo, SourceIntents } from "@paperback/types";

export default {
  name: "Toomics",
  description:
    "Reads free chapters from global.toomics.com. Episodes that require coins stay on the site.",
  version: "1.0.0",
  icon: "icon.png",
  language: "en",
  contentRating: ContentRating.ADULT,
  capabilities: [
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
  ],
  badges: [
    { label: "Free chapters", textColor: "#FFFFFF", backgroundColor: "#1B5E20" },
  ],
  developers: [{ name: "Vyrnexis-e16s" }],
} satisfies ExtensionInfo;
